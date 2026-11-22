# Neeko VRM Models Directory

Place your VRM 1.0 or VRM 0.x avatar file here as:

```
apps/client/public/models/neeko.vrm
```

On startup, `@neeko/client` automatically checks `/models/neeko.vrm` (verifying its binary `glTF` header):
- If present, it loads the model automatically, grounds feet to `y = 0`, scales camera framing to the real `head` bone height, and resets `SpringBone` physics cleanly.
- If absent, Neeko renders with the built-in stylized cel-shaded 3D fallback character, and you can hot-swap any local `.vrm` file at runtime from the Creator Drawer (`口型与模型` tab) or by dragging it onto the desktop viewport.
