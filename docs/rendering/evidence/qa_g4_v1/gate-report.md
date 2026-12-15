# Rendering Lab QA Gate Report

- Generated: 2026-12-15T02:48:30.797Z
- Result: **FAIL**
- Baseline: `D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/qa_g3_matid`
- Candidate: `D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/qa_g4_v1`
- Summary: 27 case(s) compared, 1 failure(s), 0 warning(s)

## Thresholds

| Threshold | Value |
| --- | ---: |
| maxDc | 90 |
| dcRelativeMax | 0.1 |
| trisRelativeMax | 0.015 |
| clippedMaxPct | 0 |
| meanRgbMaxAbsDelta | 12 |
| foregroundPctMaxAbsDelta | 3 |
| hairBrightMaxAbsDelta | 1.5 |
| faceRgbMaxAbsDelta | 8 |
| pairDiffRelativeMax | 0.25 |

## Checks

| Status | Kind | Case | Check | Baseline | Candidate | Delta | Message |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| PASS | runtimeErrors | - | runtimeErrors | {"consoleErrors":0,"exceptions":0} | {"consoleErrors":0,"exceptions":0} | - | no console errors or exceptions |
| PASS | caseCoverage | - | caseCoverage | ["front_full","face_closeup","left_45","right_45","left_side","right_side","back","hair_closeup","eye_closeup","expr_happy","expr_blink","expr_mouth_aa","face_light_sweep_neg60","face_light_sweep_pos60","night_lamp_rim","mobile_390x844_silhouette","relaxed_front_full","relaxed_left_45","relaxed_back","relaxed_hair_closeup","relaxed_head_yaw_pos35","relaxed_head_yaw_neg35","relaxed_head_pitch_down12","g3_face_closeup_hair_spec0","g3_hair_closeup_hair_spec0","g3_eye_closeup_hair_spec0","g3_relaxed_hair_closeup_hair_spec0"] | ["front_full","face_closeup","left_45","right_45","left_side","right_side","back","hair_closeup","eye_closeup","expr_happy","expr_blink","expr_mouth_aa","face_light_sweep_neg60","face_light_sweep_pos60","night_lamp_rim","mobile_390x844_silhouette","relaxed_front_full","relaxed_left_45","relaxed_back","relaxed_hair_closeup","relaxed_head_yaw_pos35","relaxed_head_yaw_neg35","relaxed_head_pitch_down12","g3_face_closeup_hair_spec0","g3_hair_closeup_hair_spec0","g3_eye_closeup_hair_spec0","g3_relaxed_hair_closeup_hair_spec0"] | - | all 27 baseline case(s) present in candidate |
| PASS | dimensions | front_full | front_full:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | front_full | front_full:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | front_full | front_full:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | front_full | front_full:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | front_full | front_full:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | front_full | front_full:image:foregroundMeanRgb | [73.41, 75.77, 100.26] | [73.7, 76.18, 100.64] | 0.41 | foreground mean RGB max channel drift 0.41 <= 12 |
| PASS | imageMetrics | front_full | front_full:image:foregroundPct | 44.07 | 43.32 | -0.75 | foregroundPct delta -0.75 (abs 0.75) <= 3 |
| PASS | dimensions | face_closeup | face_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_closeup | face_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_closeup | face_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | face_closeup | face_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_closeup | face_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_closeup | face_closeup:image:foregroundMeanRgb | [87.73, 89.74, 111.32] | [87.42, 89.43, 111.1] | 0.31 | foreground mean RGB max channel drift 0.31 <= 12 |
| PASS | imageMetrics | face_closeup | face_closeup:image:foregroundPct | 46.35 | 46.45 | 0.1 | foregroundPct delta 0.1 (abs 0.1) <= 3 |
| PASS | imageMetrics | face_closeup | face_closeup:image:hairCrownNeutralBrightPct | 8.707 | 8.632 | -0.075 | hairCrown.neutralBrightPct delta -0.075 (abs 0.075) <= 1.5 |
| PASS | imageMetrics | face_closeup | face_closeup:image:faceSkinMeanRgb | [126.98, 113.48, 112.98] | [129.34, 115.38, 115.86] | 2.88 | faceSkin mean RGB max channel drift 2.88 <= 8 |
| PASS | dimensions | left_45 | left_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | left_45 | left_45:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | left_45 | left_45:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | left_45 | left_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | left_45 | left_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | left_45 | left_45:image:foregroundMeanRgb | [74.72, 76.48, 99.27] | [74.74, 76.62, 99.43] | 0.16 | foreground mean RGB max channel drift 0.16 <= 12 |
| PASS | imageMetrics | left_45 | left_45:image:foregroundPct | 44.03 | 43.3 | -0.73 | foregroundPct delta -0.73 (abs 0.73) <= 3 |
| PASS | dimensions | right_45 | right_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | right_45 | right_45:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | right_45 | right_45:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | right_45 | right_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | right_45 | right_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | right_45 | right_45:image:foregroundMeanRgb | [76.61, 77.77, 100.42] | [76.41, 78.18, 101.24] | 0.82 | foreground mean RGB max channel drift 0.82 <= 12 |
| PASS | imageMetrics | right_45 | right_45:image:foregroundPct | 44.91 | 43.42 | -1.49 | foregroundPct delta -1.49 (abs 1.49) <= 3 |
| PASS | dimensions | left_side | left_side:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | left_side | left_side:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | left_side | left_side:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | left_side | left_side:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | left_side | left_side:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | left_side | left_side:image:foregroundMeanRgb | [69.6, 72.83, 94.93] | [68.86, 72.06, 94.27] | 0.77 | foreground mean RGB max channel drift 0.77 <= 12 |
| PASS | imageMetrics | left_side | left_side:image:foregroundPct | 38.43 | 39.33 | 0.9 | foregroundPct delta 0.9 (abs 0.9) <= 3 |
| PASS | dimensions | right_side | right_side:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | right_side | right_side:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | right_side | right_side:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | right_side | right_side:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | right_side | right_side:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | right_side | right_side:image:foregroundMeanRgb | [66.97, 70.48, 92.87] | [66.22, 70.12, 93.38] | 0.75 | foreground mean RGB max channel drift 0.75 <= 12 |
| PASS | imageMetrics | right_side | right_side:image:foregroundPct | 38.24 | 39.13 | 0.89 | foregroundPct delta 0.89 (abs 0.89) <= 3 |
| PASS | dimensions | back | back:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | back | back:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | back | back:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | back | back:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | back | back:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | back | back:image:foregroundMeanRgb | [74.83, 77.98, 99.45] | [73.58, 76.91, 98.62] | 1.25 | foreground mean RGB max channel drift 1.25 <= 12 |
| PASS | imageMetrics | back | back:image:foregroundPct | 44.08 | 43.14 | -0.94 | foregroundPct delta -0.94 (abs 0.94) <= 3 |
| PASS | dimensions | hair_closeup | hair_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:foregroundMeanRgb | [75.6, 79.47, 104.23] | [75.78, 79.62, 104.35] | 0.18 | foreground mean RGB max channel drift 0.18 <= 12 |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:foregroundPct | 38.25 | 38.11 | -0.14 | foregroundPct delta -0.14 (abs 0.14) <= 3 |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:hairCrownNeutralBrightPct | 6.531 | 6.515 | -0.016 | hairCrown.neutralBrightPct delta -0.016 (abs 0.016) <= 1.5 |
| PASS | dimensions | eye_closeup | eye_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:foregroundMeanRgb | [80.02, 82.22, 105.14] | [79.71, 81.91, 105.09] | 0.31 | foreground mean RGB max channel drift 0.31 <= 12 |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:foregroundPct | 71.68 | 71.85 | 0.17 | foregroundPct delta 0.17 (abs 0.17) <= 3 |
| PASS | dimensions | expr_happy | expr_happy:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_happy | expr_happy:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_happy | expr_happy:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | expr_happy | expr_happy:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_happy | expr_happy:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_happy | expr_happy:image:foregroundMeanRgb | [87.64, 89.52, 111.16] | [87.31, 89.2, 110.93] | 0.33 | foreground mean RGB max channel drift 0.33 <= 12 |
| PASS | imageMetrics | expr_happy | expr_happy:image:foregroundPct | 46.34 | 46.45 | 0.11 | foregroundPct delta 0.11 (abs 0.11) <= 3 |
| PASS | imageMetrics | expr_happy | expr_happy:image:hairCrownNeutralBrightPct | 8.707 | 8.632 | -0.075 | hairCrown.neutralBrightPct delta -0.075 (abs 0.075) <= 1.5 |
| PASS | imageMetrics | expr_happy | expr_happy:image:faceSkinMeanRgb | [127.8, 113.4, 113] | [130.12, 115.36, 115.84] | 2.84 | faceSkin mean RGB max channel drift 2.84 <= 8 |
| PASS | dimensions | expr_blink | expr_blink:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_blink | expr_blink:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_blink | expr_blink:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | expr_blink | expr_blink:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_blink | expr_blink:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_blink | expr_blink:image:foregroundMeanRgb | [88.64, 90.24, 111.75] | [88.17, 89.8, 111.32] | 0.47 | foreground mean RGB max channel drift 0.47 <= 12 |
| PASS | imageMetrics | expr_blink | expr_blink:image:foregroundPct | 46.36 | 46.45 | 0.09 | foregroundPct delta 0.09 (abs 0.09) <= 3 |
| PASS | imageMetrics | expr_blink | expr_blink:image:hairCrownNeutralBrightPct | 8.707 | 8.632 | -0.075 | hairCrown.neutralBrightPct delta -0.075 (abs 0.075) <= 1.5 |
| PASS | imageMetrics | expr_blink | expr_blink:image:faceSkinMeanRgb | [139.78, 121.05, 119.19] | [139.72, 120.91, 119.08] | 0.14 | faceSkin mean RGB max channel drift 0.14 <= 8 |
| PASS | dimensions | expr_mouth_aa | expr_mouth_aa:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:foregroundMeanRgb | [87.63, 89.6, 111.21] | [87.32, 89.29, 110.98] | 0.31 | foreground mean RGB max channel drift 0.31 <= 12 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:foregroundPct | 46.35 | 46.45 | 0.1 | foregroundPct delta 0.1 (abs 0.1) <= 3 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:hairCrownNeutralBrightPct | 8.707 | 8.632 | -0.075 | hairCrown.neutralBrightPct delta -0.075 (abs 0.075) <= 1.5 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:faceSkinMeanRgb | [126.98, 113.48, 112.98] | [129.34, 115.38, 115.86] | 2.88 | faceSkin mean RGB max channel drift 2.88 <= 8 |
| PASS | dimensions | face_light_sweep_neg60 | face_light_sweep_neg60:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:foregroundMeanRgb | [87.02, 88.91, 111.77] | [86.72, 88.63, 111.6] | 0.3 | foreground mean RGB max channel drift 0.3 <= 12 |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:foregroundPct | 46.38 | 46.48 | 0.1 | foregroundPct delta 0.1 (abs 0.1) <= 3 |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:hairCrownNeutralBrightPct | 8.332 | 8.272 | -0.06 | hairCrown.neutralBrightPct delta -0.06 (abs 0.06) <= 1.5 |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:faceSkinMeanRgb | [126.78, 112.22, 112.87] | [129.08, 114.06, 115.79] | 2.92 | faceSkin mean RGB max channel drift 2.92 <= 8 |
| PASS | dimensions | face_light_sweep_pos60 | face_light_sweep_pos60:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:foregroundMeanRgb | [87.07, 88.85, 110.63] | [86.85, 88.64, 110.5] | 0.22 | foreground mean RGB max channel drift 0.22 <= 12 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:foregroundPct | 46.15 | 46.21 | 0.06 | foregroundPct delta 0.06 (abs 0.06) <= 3 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:hairCrownNeutralBrightPct | 8.297 | 8.228 | -0.069 | hairCrown.neutralBrightPct delta -0.069 (abs 0.069) <= 1.5 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:faceSkinMeanRgb | [126.35, 111.83, 111.74] | [128.67, 113.72, 114.61] | 2.87 | faceSkin mean RGB max channel drift 2.87 <= 8 |
| PASS | dimensions | night_lamp_rim | night_lamp_rim:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:foregroundMeanRgb | [110.69, 103.6, 123.26] | [110.87, 103.91, 123.61] | 0.35 | foreground mean RGB max channel drift 0.35 <= 12 |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:foregroundPct | 42.56 | 41.81 | -0.75 | foregroundPct delta -0.75 (abs 0.75) <= 3 |
| PASS | dimensions | mobile_390x844_silhouette | mobile_390x844_silhouette:dimensions | {"width":386,"height":840} | {"width":386,"height":840} | - | dimensions 386x840 match baseline |
| FAIL | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:dcRelative | 43 | 48 | 5 | DC 48 > baseline 43 x 1.1 (47.3) |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:dcMax | 43 | 48 | 5 | DC 48 <= maxDc 90 |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:trisRelative | 167275 | 167559 | 284 | tris 167559 <= baseline 167275 x 1.015 (169784.125) |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:foregroundMeanRgb | [24.74, 26.24, 37.11] | [24.35, 25.83, 36.55] | 0.56 | foreground mean RGB max channel drift 0.56 <= 12 |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:foregroundPct | 63.72 | 63.27 | -0.45 | foregroundPct delta -0.45 (abs 0.45) <= 3 |
| PASS | dimensions | relaxed_front_full | relaxed_front_full:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:foregroundMeanRgb | [71.88, 74.3, 98.89] | [72.2, 74.72, 99.27] | 0.42 | foreground mean RGB max channel drift 0.42 <= 12 |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:foregroundPct | 41.74 | 40.92 | -0.82 | foregroundPct delta -0.82 (abs 0.82) <= 3 |
| PASS | dimensions | relaxed_left_45 | relaxed_left_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:foregroundMeanRgb | [74.23, 75.81, 97.89] | [74.24, 75.94, 98.06] | 0.17 | foreground mean RGB max channel drift 0.17 <= 12 |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:foregroundPct | 40.51 | 39.88 | -0.63 | foregroundPct delta -0.63 (abs 0.63) <= 3 |
| PASS | dimensions | relaxed_back | relaxed_back:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:foregroundMeanRgb | [73.91, 76.92, 97.72] | [72.78, 76.09, 97.27] | 1.13 | foreground mean RGB max channel drift 1.13 <= 12 |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:foregroundPct | 42 | 40.99 | -1.01 | foregroundPct delta -1.01 (abs 1.01) <= 3 |
| PASS | dimensions | relaxed_hair_closeup | relaxed_hair_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:foregroundMeanRgb | [63.61, 68.82, 95.25] | [63.9, 69.16, 95.72] | 0.47 | foreground mean RGB max channel drift 0.47 <= 12 |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:foregroundPct | 37.82 | 37.8 | -0.02 | foregroundPct delta -0.02 (abs 0.02) <= 3 |
| PASS | dimensions | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:foregroundMeanRgb | [75.14, 78.99, 102.96] | [75.22, 78.99, 102.98] | 0.08 | foreground mean RGB max channel drift 0.08 <= 12 |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:foregroundPct | 37.03 | 36.98 | -0.05 | foregroundPct delta -0.05 (abs 0.05) <= 3 |
| PASS | dimensions | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:foregroundMeanRgb | [74.28, 78.14, 102.17] | [74.23, 78.06, 102.22] | 0.08 | foreground mean RGB max channel drift 0.08 <= 12 |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:foregroundPct | 36.22 | 36.15 | -0.07 | foregroundPct delta -0.07 (abs 0.07) <= 3 |
| PASS | dimensions | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:foregroundMeanRgb | [73.72, 77.34, 101.87] | [73.62, 77.23, 101.89] | 0.11 | foreground mean RGB max channel drift 0.11 <= 12 |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:foregroundPct | 37.95 | 37.93 | -0.02 | foregroundPct delta -0.02 (abs 0.02) <= 3 |
| PASS | dimensions | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:foregroundMeanRgb | [87.73, 89.74, 111.32] | [87.42, 89.43, 111.1] | 0.31 | foreground mean RGB max channel drift 0.31 <= 12 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:foregroundPct | 46.35 | 46.45 | 0.1 | foregroundPct delta 0.1 (abs 0.1) <= 3 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 8.707 | 8.632 | -0.075 | hairCrown.neutralBrightPct delta -0.075 (abs 0.075) <= 1.5 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:faceSkinMeanRgb | [126.98, 113.48, 112.98] | [129.34, 115.38, 115.86] | 2.88 | faceSkin mean RGB max channel drift 2.88 <= 8 |
| PASS | dimensions | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:foregroundMeanRgb | [75.6, 79.47, 104.23] | [75.78, 79.62, 104.35] | 0.18 | foreground mean RGB max channel drift 0.18 <= 12 |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:foregroundPct | 38.25 | 38.11 | -0.14 | foregroundPct delta -0.14 (abs 0.14) <= 3 |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 6.531 | 6.515 | -0.016 | hairCrown.neutralBrightPct delta -0.016 (abs 0.016) <= 1.5 |
| PASS | dimensions | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:foregroundMeanRgb | [80.02, 82.22, 105.14] | [79.7, 81.91, 105.09] | 0.32 | foreground mean RGB max channel drift 0.32 <= 12 |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:foregroundPct | 71.68 | 71.85 | 0.17 | foregroundPct delta 0.17 (abs 0.17) <= 3 |
| PASS | dimensions | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:foregroundMeanRgb | [63.61, 68.82, 95.25] | [63.9, 69.15, 95.72] | 0.47 | foreground mean RGB max channel drift 0.47 <= 12 |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:foregroundPct | 37.82 | 37.8 | -0.02 | foregroundPct delta -0.02 (abs 0.02) <= 3 |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 5.972 | 5.957 | -0.015 | hairCrown.neutralBrightPct delta -0.015 (abs 0.015) <= 1.5 |
| PASS | pairs | - | pairs:face_closeup__vs__expr_happy | 0.306 | 0.303 | -0.003 | pairs.face_closeup__vs__expr_happy meanAbsDiff relative change 0.98% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__expr_blink | 0.662 | 0.594 | -0.068 | pairs.face_closeup__vs__expr_blink meanAbsDiff relative change 10.27% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__expr_mouth_aa | 0.059 | 0.067 | 0.008 | pairs.face_closeup__vs__expr_mouth_aa meanAbsDiff relative change 13.56% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__face_light_sweep_neg60 | 1.549 | 1.554 | 0.005 | pairs.face_closeup__vs__face_light_sweep_neg60 meanAbsDiff relative change 0.32% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__face_light_sweep_pos60 | 0.622 | 0.628 | 0.006 | pairs.face_closeup__vs__face_light_sweep_pos60 meanAbsDiff relative change 0.96% <= 25% |
| PASS | pairs | - | pairs:face_light_sweep_neg60__vs__pos60 | 1.912 | 1.907 | -0.005 | pairs.face_light_sweep_neg60__vs__pos60 meanAbsDiff relative change 0.26% <= 25% |
