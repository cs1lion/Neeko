# qa_g3_composite — BEFORE vs AFTER comparisons

Side-by-side evidence for the G3 composite candidate: masked bilateral de-facet on Upper/Lower Desktop + Shade textures (cool-light fabric mask, feather 10, sigmaSpace 36, sigmaColor 22, detail 0.45, passes 2) + KTX2 slimming + profile `hairSpecScale: 0`.

## Layout

- **Left = BEFORE**: baseline `docs/rendering/evidence/qa_g3/<id>.png` (original PNG VRM, manifest `state.hairSpecScale = 1`).
- **Right = AFTER**: candidate `docs/rendering/evidence/qa_g3_composite/<id>.png` (slimmed KTX2 composite VRM, manifest `hairSpecDefault = 0`, `state.hairSpecScale = 0`).
- Both halves are the unmodified full frames at native resolution (1080x852 each), separated by a 12 px dark gap (`rgb(18, 18, 20)`), saved as optimized RGB PNG (2172x852).
- Left/right were verified pixel-exact against the source frames; the gap columns equal `rgb(18, 18, 20)`.

## Files

| File | Frame | Output size | Bytes |
| --- | --- | --- | --- |
| `left_45__before_vs_composite.png` | `left_45.png` | 2172x852 | 758561 |
| `front_full__before_vs_composite.png` | `front_full.png` | 2172x852 | 621554 |
| `face_closeup__before_vs_composite.png` | `face_closeup.png` | 2172x852 | 1242860 |
| `hair_closeup__before_vs_composite.png` | `hair_closeup.png` | 2172x852 | 959301 |
| `eye_closeup__before_vs_composite.png` | `eye_closeup.png` | 2172x852 | 1526164 |
| `right_45__before_vs_composite.png` | `right_45.png` | 2172x852 | 764292 |
| `relaxed_hair_closeup__before_vs_composite.png` | `relaxed_hair_closeup.png` | 2172x852 | 837881 |
| `night_lamp_rim__before_vs_composite.png` | `night_lamp_rim.png` | 2172x852 | 759349 |
| `left_45_jacket_crop__before_vs_composite.png` | `left_45.png` crop | 1916x800 | 1339598 |

All eight full-frame pairs are 1080x852 per side (none of these cases is the 386x840 mobile silhouette frame).

## Jacket 2x zoom

`left_45_jacket_crop__before_vs_composite.png` uses the same left/right convention:

- Crop box: x 0.28–0.72, y 0.25–0.72 of the 1080x852 `left_45` frame = pixels x 302–778, y 213–613 (476x400).
- Each side is upscaled 2x with Lanczos (952x800), joined by the same 12 px dark gap (`rgb(18, 18, 20)`) -> 1916x800.

## Provenance

- Baseline manifest: `docs/rendering/evidence/qa_g3/manifest.json` (`capturedAt` 2026-12-14T14:26:12.220Z, 27 cases, consoleErrors `[]`, exceptions `[]`).
- Candidate manifest: `docs/rendering/evidence/qa_g3_composite/manifest.json` (`capturedAt` 2026-12-14T15:03:04.385Z, 27 cases, `hairSpecDefault = 0`, consoleErrors `[]`, exceptions `[]`).
- Built with Python Pillow (PIL) only; source frames in `qa_g3/` and `qa_g3_composite/` were not modified.
