# Neeko VRM Models Directory

The default G7 production 3D avatar is:

```
apps/client/public/models/neeko_g4_v2.vrm
```

`.vrm` binaries are kept out of Git (`.gitignore`) to keep repository clones fast. Fetch the official G7 model automatically via:

```bash
pnpm assets:vrm
# or run the full onboarding script:
pnpm setup
```

On startup, `@neeko/client` checks `/models/neeko_g4_v2.vrm` (falling back to `/models/neeko.vrm` if you supply a custom model, verifying its binary `glTF` header):
- If present, it loads the model automatically, grounds feet to `y = 0`, scales camera framing to the real `head` bone height, and resets `SpringBone` physics cleanly.
- If absent, Neeko renders with the built-in stylized cel-shaded 3D fallback character (`FallbackNeeko`), and you can hot-swap any local `.vrm` file at runtime from the Creator Drawer (`口型与模型` tab) or by dragging it onto the desktop viewport.
