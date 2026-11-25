import type {
  RoomBlueprint,
  RoomObstacleBox,
  RoomWaypoint,
  RoomZoneId,
} from '@neeko/protocol';
import { clamp, clampDt, damp } from './math.js';
import type { LocomotionFrameOutput } from './types.js';

const BASE_WALK_SPEED_MPS = 0.85;
const YAW_TURN_RATE_RAD_S = 7.2;
const STANDING_HIPS_HEIGHT_M = 0.64;
const ARRIVAL_EPSILON_M = 0.025;
const OBSTACLE_CLEARANCE_M = 0.02;

interface AdjacencyLink {
  toIndex: number;
  cost: number;
  speedScale: number;
}

/**
 * Wraps an angle in radians to the shortest signed range `[-PI, PI]`.
 */
export function wrapAngleRad(angleRad: number): number {
  let a = angleRad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function isPointInsideBox(x: number, z: number, box: RoomObstacleBox, margin = 0): boolean {
  return (
    x >= box.minX - margin &&
    x <= box.maxX + margin &&
    z >= box.minZ - margin &&
    z <= box.maxZ + margin
  );
}

/**
 * Liang-Barsky 2D line-segment vs AABB intersection test.
 */
export function segmentIntersectsObstacle(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  box: RoomObstacleBox,
  margin = OBSTACLE_CLEARANCE_M,
): boolean {
  const minX = box.minX - margin;
  const maxX = box.maxX + margin;
  const minZ = box.minZ - margin;
  const maxZ = box.maxZ + margin;

  const dx = x1 - x0;
  const dz = z1 - z0;
  let tMin = 0;
  let tMax = 1;

  const p = [-dx, dx, -dz, dz];
  const q = [x0 - minX, maxX - x0, z0 - minZ, maxZ - z0];

  for (let i = 0; i < 4; i++) {
    const pi = p[i]!;
    const qi = q[i]!;
    if (Math.abs(pi) < 1e-8) {
      if (qi < 0) return false;
    } else {
      const ratio = qi / pi;
      if (pi < 0) {
        if (ratio > tMax) return false;
        if (ratio > tMin) tMin = ratio;
      } else {
        if (ratio < tMin) return false;
        if (ratio < tMax) tMax = ratio;
      }
    }
  }

  return tMin <= tMax;
}

function isEdgeObstacleSafe(
  a: RoomWaypoint,
  b: RoomWaypoint,
  obstacles: readonly RoomObstacleBox[],
): boolean {
  const ax = a.position[0];
  const az = a.position[2];
  const bx = b.position[0];
  const bz = b.position[2];

  for (let i = 0; i < obstacles.length; i++) {
    const box = obstacles[i]!;
    // Allow direct final seat entry/exit edge when a 'sit' anchor is recessed inside that furniture box (e.g. sofa cushion)
    const isLocalSeatAccess =
      (a.posture === 'sit' && isPointInsideBox(ax, az, box, OBSTACLE_CLEARANCE_M)) ||
      (b.posture === 'sit' && isPointInsideBox(bx, bz, box, OBSTACLE_CLEARANCE_M));

    if (isLocalSeatAccess) {
      continue;
    }

    if (segmentIntersectsObstacle(ax, az, bx, bz, box, OBSTACLE_CLEARANCE_M)) {
      return false;
    }
  }

  return true;
}

/**
 * Pure TypeScript deterministic waypoint navigator for the Cyber-Cream Loft.
 * Guarantees obstacle-free segment routing, smooth yaw turn + deceleration stop,
 * exact seatHeightY alignment, and zero per-frame heap allocations inside `step()`.
 */
export class WaypointNavigator {
  private readonly blueprint: RoomBlueprint;
  private readonly waypoints: readonly RoomWaypoint[];
  private readonly waypointIndexById = new Map<string, number>();
  private readonly adjacency: AdjacencyLink[][];

  // Pre-allocated Dijkstra scratch buffers (zero allocations on re-route or step)
  private readonly distScratch: Float64Array;
  private readonly prevScratch: Int32Array;
  private readonly visitedScratch: Uint8Array;
  private readonly pathQueue: number[] = [];
  private pathCursor = 0;

  private currentIndex = 0;
  private destinationIndex = 0;
  private x = 0;
  private y = 0;
  private z = 0;
  private yaw = 0;
  private speedMps = 0;
  private seatOffsetY = 0;
  private isMoving = false;
  private activeSegmentSpeedScale = 1;

  constructor(blueprint: RoomBlueprint, initialWaypointId = 'wp_stage_center') {
    this.blueprint = blueprint;
    this.waypoints = blueprint.waypoints;
    const count = this.waypoints.length;

    for (let i = 0; i < count; i++) {
      this.waypointIndexById.set(this.waypoints[i]!.id, i);
    }

    this.adjacency = Array.from({ length: count }, () => []);
    for (let i = 0; i < blueprint.edges.length; i++) {
      const edge = blueprint.edges[i]!;
      const fromIdx = this.waypointIndexById.get(edge.from);
      const toIdx = this.waypointIndexById.get(edge.to);
      if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue;

      const wpA = this.waypoints[fromIdx]!;
      const wpB = this.waypoints[toIdx]!;
      if (!isEdgeObstacleSafe(wpA, wpB, blueprint.obstacles)) {
        continue;
      }

      const distance = Math.hypot(
        wpB.position[0] - wpA.position[0],
        wpB.position[2] - wpA.position[2],
      );
      const scale = clamp(edge.speedScale, 0.25, 2);
      const cost = distance / scale;
      this.adjacency[fromIdx]!.push({ toIndex: toIdx, cost, speedScale: scale });
      this.adjacency[toIdx]!.push({ toIndex: fromIdx, cost, speedScale: scale });
    }

    this.distScratch = new Float64Array(count);
    this.prevScratch = new Int32Array(count);
    this.visitedScratch = new Uint8Array(count);

    this.teleportToWaypoint(initialWaypointId);
  }

  public getCurrentWaypoint(): RoomWaypoint {
    return this.waypoints[this.currentIndex]!;
  }

  public getCurrentZone(): RoomZoneId {
    return this.waypoints[this.currentIndex]!.zone;
  }

  public teleportToWaypoint(waypointId: string): void {
    const idx = this.waypointIndexById.get(waypointId) ?? 0;
    const wp = this.waypoints[idx]!;
    this.currentIndex = idx;
    this.destinationIndex = idx;
    this.pathQueue.length = 0;
    this.pathCursor = 0;
    this.x = wp.position[0];
    this.y = wp.position[1];
    this.z = wp.position[2];
    this.yaw = wp.facingYawRad;
    this.speedMps = 0;
    this.isMoving = false;
    this.seatOffsetY = this.computeSeatOffsetForWaypoint(wp);
  }

  public setDestination(waypointId: string): void {
    const targetIdx = this.waypointIndexById.get(waypointId);
    if (targetIdx === undefined) return;

    if (targetIdx === this.destinationIndex && (this.isMoving || targetIdx === this.currentIndex)) {
      return;
    }

    if (!this.isMoving && targetIdx === this.currentIndex) {
      this.destinationIndex = targetIdx;
      return;
    }

    // Plan Dijkstra shortest safe path starting from the closest safe waypoint anchor
    const startIdx = this.findNearestStandingAnchorOrCurrent();
    const count = this.waypoints.length;
    this.distScratch.fill(Number.POSITIVE_INFINITY);
    this.prevScratch.fill(-1);
    this.visitedScratch.fill(0);
    this.distScratch[startIdx] = 0;

    for (let iter = 0; iter < count; iter++) {
      let u = -1;
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < count; i++) {
        if (this.visitedScratch[i] === 0 && this.distScratch[i]! < best) {
          best = this.distScratch[i]!;
          u = i;
        }
      }
      if (u === -1 || u === targetIdx) break;
      this.visitedScratch[u] = 1;

      const links = this.adjacency[u]!;
      for (let k = 0; k < links.length; k++) {
        const link = links[k]!;
        const alt = best + link.cost;
        if (alt < this.distScratch[link.toIndex]!) {
          this.distScratch[link.toIndex] = alt;
          this.prevScratch[link.toIndex] = u;
        }
      }
    }

    if (!Number.isFinite(this.distScratch[targetIdx]!)) {
      return;
    }

    this.pathQueue.length = 0;
    let crawl = targetIdx;
    while (crawl !== -1) {
      this.pathQueue.push(crawl);
      if (crawl === startIdx) break;
      crawl = this.prevScratch[crawl]!;
    }
    this.pathQueue.reverse();

    // If we are already past startIdx moving along current segment, keep startIdx first only when away from it
    const startWp = this.waypoints[startIdx]!;
    const distToStart = Math.hypot(startWp.position[0] - this.x, startWp.position[2] - this.z);
    this.pathCursor = distToStart < ARRIVAL_EPSILON_M && this.pathQueue.length > 1 ? 1 : 0;
    this.destinationIndex = targetIdx;
    this.isMoving = true;
    this.updateActiveSegmentSpeedScale(startIdx, this.pathQueue[this.pathCursor]!);
  }

  private findNearestStandingAnchorOrCurrent(): number {
    if (!this.isMoving) {
      return this.currentIndex;
    }
    // Anchor at the waypoint we are currently heading to or standing nearest to, preferring non-sit if equidistant
    let bestIdx = this.currentIndex;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.waypoints.length; i++) {
      const wp = this.waypoints[i]!;
      const d = Math.hypot(wp.position[0] - this.x, wp.position[2] - this.z);
      const bias = wp.posture === 'sit' && i !== this.currentIndex ? 0.5 : 0;
      if (d + bias < bestDist) {
        bestDist = d + bias;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private updateActiveSegmentSpeedScale(fromIdx: number, toIdx: number): void {
    const links = this.adjacency[fromIdx];
    if (links) {
      for (let i = 0; i < links.length; i++) {
        if (links[i]!.toIndex === toIdx) {
          this.activeSegmentSpeedScale = links[i]!.speedScale;
          return;
        }
      }
    }
    this.activeSegmentSpeedScale = 1;
  }

  private computeSeatOffsetForWaypoint(wp: RoomWaypoint): number {
    if (wp.posture !== 'sit' || wp.seatHeightY === undefined) {
      return 0;
    }
    return clamp(wp.seatHeightY - STANDING_HIPS_HEIGHT_M, -0.35, 0);
  }

  public step(rawDtSeconds: number, out: LocomotionFrameOutput): void {
    const dt = clampDt(rawDtSeconds);
    const activeWp = this.waypoints[this.currentIndex]!;

    if (this.isMoving && this.pathCursor < this.pathQueue.length) {
      const hopIdx = this.pathQueue[this.pathCursor]!;
      const hopWp = this.waypoints[hopIdx]!;
      const dx = hopWp.position[0] - this.x;
      const dz = hopWp.position[2] - this.z;
      const dist = Math.hypot(dx, dz);

      if (dist <= ARRIVAL_EPSILON_M) {
        this.x = hopWp.position[0];
        this.z = hopWp.position[2];
        this.currentIndex = hopIdx;

        if (this.pathCursor + 1 < this.pathQueue.length) {
          this.pathCursor += 1;
          const nextIdx = this.pathQueue[this.pathCursor]!;
          this.updateActiveSegmentSpeedScale(hopIdx, nextIdx);
        } else {
          this.isMoving = false;
          this.speedMps = 0;
        }
      } else if (dt > 0) {
        // Stand up smoothly before leaving a seat
        this.seatOffsetY = damp(this.seatOffsetY, 0, 12, dt);

        const travelYaw = Math.atan2(dx, dz);
        const yawDelta = wrapAngleRad(travelYaw - this.yaw);
        const maxTurn = YAW_TURN_RATE_RAD_S * dt;
        this.yaw = wrapAngleRad(this.yaw + clamp(yawDelta, -maxTurn, maxTurn));

        // Ease-in/out deceleration on final approach to destination
        const isFinalHop = this.pathCursor === this.pathQueue.length - 1;
        const turnSlowdown = Math.abs(yawDelta) > 0.65 ? 0.35 : 1;
        const approachFactor = isFinalHop ? clamp(dist / 0.28, 0.25, 1) : 1;
        const targetSpeed = BASE_WALK_SPEED_MPS * this.activeSegmentSpeedScale * turnSlowdown * approachFactor;
        this.speedMps = damp(this.speedMps, targetSpeed, 10, dt);

        const stepDist = Math.min(dist, this.speedMps * dt);
        const inv = stepDist / dist;
        this.x = clamp(this.x + dx * inv, this.blueprint.bounds.minX + 0.15, this.blueprint.bounds.maxX - 0.15);
        this.z = clamp(this.z + dz * inv, this.blueprint.bounds.minZ + 0.15, this.blueprint.bounds.maxZ - 0.15);
      }
    }

    if (!this.isMoving && dt > 0) {
      this.speedMps = damp(this.speedMps, 0, 14, dt);
      const settledWp = this.waypoints[this.currentIndex]!;
      const yawDelta = wrapAngleRad(settledWp.facingYawRad - this.yaw);
      const maxTurn = YAW_TURN_RATE_RAD_S * 0.85 * dt;
      this.yaw = wrapAngleRad(this.yaw + clamp(yawDelta, -maxTurn, maxTurn));
      const targetSeatOffset = this.computeSeatOffsetForWaypoint(settledWp);
      this.seatOffsetY = damp(this.seatOffsetY, targetSeatOffset, 10, dt);
      if (Math.abs(this.seatOffsetY - targetSeatOffset) < 0.002) {
        this.seatOffsetY = targetSeatOffset;
      }
    }

    const finalWp = this.waypoints[this.currentIndex]!;
    out.x = this.x;
    out.y = this.y;
    out.z = this.z;
    out.yaw = this.yaw;
    out.zone = finalWp.zone;
    out.waypointId = finalWp.id;
    out.posture = !this.isMoving ? finalWp.posture : 'stand';
    out.isMoving = this.isMoving;
    out.speedMps = this.speedMps;
    out.seatOffsetY = this.seatOffsetY;
  }
}
