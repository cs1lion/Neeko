# Neeko VRM Models Directory

The default Neeko v3 3D avatar is:

```
apps/client/public/models/neeko_v3.vrm
```

The classic G7 model (`apps/client/public/models/neeko_g4_v2.vrm`) is kept as the switchable classic set.

`.vrm` binaries are kept out of Git (`.gitignore`) to keep repository clones fast. Fetch the default v3 model (or both sets) automatically via:

```bash
pnpm assets:vrm                 # default: v3 -> neeko_v3.vrm (Release assets-vrm-v3-20261218)
pnpm assets:vrm --set g7        # classic: neeko_g4_v2.vrm (Release assets-vrm-g7-20261218)
pnpm assets:vrm --set all --check
# or run the full onboarding script:
pnpm setup
```

On startup, `@neeko/client` checks `/models/neeko_v3.vrm` first (`?model=v3` default), then falls back through `neeko_g4_v2.vrm` (G7) → `neeko_g4_v1.vrm` → `neeko.vrm` (verifying the binary `glTF` header). You can also switch between **Neeko v3** and **G7 经典** in the Creator Drawer (`外观 → 内置 Neeko 3D 模型`) or via `?model=g7`:
- If present, it loads the model automatically, grounds feet to `y = 0`, scales camera framing to the real `head` bone height, and resets `SpringBone` physics cleanly.
- If absent, Neeko renders with the built-in stylized cel-shaded 3D fallback character (`FallbackNeeko`), and you can hot-swap any local `.vrm` file at runtime from the Creator Drawer or by dragging it onto the desktop viewport.