import type http from 'node:http';
import { z } from 'zod';
import type { BrainTransport } from './brain-transport.js';
import { sendJson } from './http-utils.js';
import type { OwnerAuthManager } from './owner-auth.js';

export const SELF_AWARENESS_ROOM_ROUTE = '/api/room/self-awareness' as const;

export const SelfProfileAxisSchema = z.enum([
  'identity',
  'preference',
  'stance',
  'capability_boundary',
  'relationship',
]);

export const SelfProfileEntrySchema = z.object({
  axis: SelfProfileAxisSchema,
  summary: z.string(),
  provenanceEpisodeIds: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  source: z.enum(['seed', 'live_delta', 'dreaming']),
  observedAt: z.string(),
  superseded: z.boolean(),
  lowConfidence: z.boolean(),
  slotKey: z.string().optional(),
  supersededBy: z.string().optional(),
  updatedAt: z.string().optional(),
});

export const MoodResidueSchema = z.object({
  dValence: z.number(),
  dArousal: z.number(),
  dAffection: z.number(),
});

export const ProfileHistoryEntrySchema = z.object({
  revision: z.number().int().positive(),
  capturedAt: z.string(),
  source: z.enum(['mindmem_snapshot', 'dreaming', 'rollback']),
  entryCount: z.number().int().nonnegative(),
});

export const ProactiveGateReasonSchema = z.enum([
  'quiet_hours',
  'cooldown',
  'daily_cap',
  'allowed',
]);

export const ProactiveGateResultSchema = z.object({
  allowed: z.boolean(),
  reason: ProactiveGateReasonSchema,
  nextAllowedAtIso: z.string().optional(),
});

export const ProactiveGateStatusSchema = ProactiveGateResultSchema.extend({
  usedToday: z.number().int().nonnegative(),
  dailyCap: z.number().int().nonnegative(),
  remainingToday: z.number().int().nonnegative(),
  cooldownMs: z.number().int().nonnegative(),
  quietHours: z.object({
    startHour: z.number().int().min(0).max(23),
    endHour: z.number().int().min(0).max(23),
    active: z.boolean(),
    timezone: z.string(),
  }),
  lastProactiveAtIso: z.string().nullable(),
});

export const SelfProactiveApprovalSchema = z.object({
  id: z.string().min(1),
  status: z.enum([
    'pending',
    'executing',
    'executed',
    'rejected',
    'expired',
    'failed',
  ]),
  summary: z.string(),
  target: z.string(),
  requestedAt: z.string(),
  provenanceEpisodeIds: z.array(z.string()),
});

export const IdeaNoteSchema = z.object({
  id: z.string().min(1),
  origin: z.enum(['curiosity', 'reflection']),
  text: z.string(),
  status: z.enum(['drafted', 'acted', 'skipped']),
  moodHint: z.string().optional(),
  provenanceEpisodeIds: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SelfAwarenessViewResponseSchema = z.object({
  generatedAt: z.string(),
  profile: z.object({
    characterId: z.string(),
    generatedAt: z.string(),
    revision: z.number().int().positive(),
    entries: z.array(SelfProfileEntrySchema),
  }),
  entriesByAxis: z
    .object({
      identity: z.array(SelfProfileEntrySchema),
      preference: z.array(SelfProfileEntrySchema),
      stance: z.array(SelfProfileEntrySchema),
      capability_boundary: z.array(SelfProfileEntrySchema),
      relationship: z.array(SelfProfileEntrySchema),
    })
    .optional(),
  introspection: z.object({
    characterId: z.string(),
    generatedAt: z.string(),
    mood: z.object({
      valence: z.number(),
      arousal: z.number(),
      affection: z.number(),
      baseline: z
        .object({
          valence: z.number(),
          arousal: z.number(),
          affection: z.number(),
        })
        .optional(),
      residue: MoodResidueSchema.optional(),
      activeMoment: z
        .object({
          type: z.string(),
          reason: z.string(),
        })
        .nullable(),
    }),
    openLoops: z.array(
      z.object({
        slotKey: z.string(),
        text: z.string(),
      }),
    ),
    profileEntries: z.array(SelfProfileEntrySchema),
    relevantEpisodes: z.array(
      z.object({
        episodeId: z.string(),
        slotKey: z.string(),
        excerpt: z.string(),
      }),
    ),
  }),
  residue: MoodResidueSchema.nullable().optional(),
  ideas: z.array(IdeaNoteSchema),
  gate: ProactiveGateResultSchema,
  gateStatus: ProactiveGateStatusSchema.optional(),
  profileHistory: z.array(ProfileHistoryEntrySchema).optional(),
  proactiveApprovals: z.array(SelfProactiveApprovalSchema).optional(),
});

export type SelfAwarenessViewResponse = z.infer<typeof SelfAwarenessViewResponseSchema>;

export interface SelfAwarenessRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly url: URL;
  readonly ownerAuth: OwnerAuthManager;
  readonly brainTransport: BrainTransport;
}

/**
 * Thin owner-authenticated, CSRF/origin-safe, strictly read-only proxy for
 * `GET /api/room/self-awareness`.
 *
 * Mount in `GatewayServer` (either via `onExtraRoute` or directly in
 * `handleHttpRequest` beside `/api/room/desk-brief`) with a 3-line hook:
 * ```ts
 * if (await tryHandleSelfAwarenessRoute({ req, res, url, ownerAuth: this.ownerAuth, brainTransport: this.brainTransport })) {
 *   return;
 * }
 * ```
 */
export async function tryHandleSelfAwarenessRoute(
  ctx: SelfAwarenessRouteContext,
): Promise<boolean> {
  if (ctx.url.pathname !== SELF_AWARENESS_ROOM_ROUTE) {
    return false;
  }

  const method = (ctx.req.method ?? 'GET').toUpperCase();

  if (!ctx.ownerAuth.isRequestAuthenticated(ctx.req)) {
    sendJson(ctx.res, 401, { error: 'Authentication required' });
    return true;
  }

  if (method !== 'GET') {
    if (!ctx.ownerAuth.verifyCsrfForCookieWrite(ctx.req)) {
      sendJson(ctx.res, 403, { error: 'CSRF validation failed' });
      return true;
    }
    const payload = JSON.stringify({ error: 'Method Not Allowed (read-only endpoint)' });
    ctx.res.writeHead(405, {
      allow: 'GET',
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-length': Buffer.byteLength(payload, 'utf8'),
    });
    ctx.res.end(payload);
    return true;
  }

  const originHeader =
    typeof ctx.req.headers.origin === 'string' ? ctx.req.headers.origin.trim() : '';
  if (originHeader && !ctx.ownerAuth.isOriginAllowed(ctx.req)) {
    sendJson(ctx.res, 403, { error: 'Cross-origin request rejected' });
    return true;
  }

  if (!ctx.brainTransport.getSelfAwareness) {
    sendJson(ctx.res, 501, { error: 'Self-awareness endpoint is not supported by transport' });
    return true;
  }

  const rawView = await ctx.brainTransport.getSelfAwareness();
  const validated = SelfAwarenessViewResponseSchema.parse(rawView);
  const payload = JSON.stringify(validated);
  ctx.res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(payload, 'utf8'),
  });
  ctx.res.end(payload);
  return true;
}
