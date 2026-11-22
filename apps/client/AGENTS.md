# apps/client/AGENTS.md — 3D Room & iOS Client Lessons

Scope: Reusable gotchas for `apps/client` (Three.js/R3F, VRM, iOS portrait PWA). For global monorepo rules and green gates, see root `AGENTS.md`.

## Reusable Engineering Lessons

1. **Zero-Draw-Call Raycast Proxies**: Attach clickable 3D hit targets (avatar head/chest pokes, future Desktop Peek monitor, room props) to lightweight proxy meshes synced to bone/prop world positions using `<meshBasicMaterial visible={false} />` while keeping the `Mesh` itself `visible={true}`. This guarantees 0 draw calls with reliable world-matrix raycasting, avoiding both `Object3D.visible = false` raycast/matrix misses and costly raycasts against high-poly VRM `SkinnedMesh`es.

2. **Single-rAF Hot Path & 120Hz Accumulator Safety**: Run all per-frame 3D simulation (expressions, Normalized Bones, gaze, lip-sync, lighting, camera) inside `useFrame` via pre-allocated mutable refs (`SceneBridge`) with `dt <= 50ms` clamping; keep React `setState` strictly for discrete UI transitions and throttled telemetry (`<= 3Hz`). When pacing `frameloop="demand"` with a VSync-tolerant accumulator, advance via subtraction (`Math.max(0, acc - targetIntervalMs)`) rather than `%` (modulo wraps on 120Hz ProMotion float precision and leaks ~89fps), and never let static open-UI flags pin `continuousActivity = true` or they silently block the 6s idle step-down to 30fps.

3. **Verify Narrow Portrait (`390×844`) Visually & Validate Binary Fetches**: Visually inspect 3D geometry, camera framing (`setViewOffset`), and Safe Area overlays in a live `390×844` portrait viewport whenever touching scene or HUD code — `tsc`/`vitest` will not catch default primitive axis quirks (e.g., `capsuleGeometry` standing vertical on Y) or narrow-aspect (`~0.46`) cropping under top caption pills when the Bottom Sheet opens. When probing optional static binaries under `public/` (such as `/models/neeko.vrm`), check binary magic bytes (`0x46546c67` / `glTF`) rather than trusting `response.ok`, since Vite dev server returns `200 OK` HTML fallbacks for missing paths.
