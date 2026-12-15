# Rendering Lab QA Gate Report

- Generated: 2026-12-15T02:15:07.370Z
- Result: **PASS**
- Baseline: `D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/qa_g3_matcap`
- Candidate: `D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/qa_g3_matid`
- Summary: 27 case(s) compared, 0 failure(s), 0 warning(s)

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
| PASS | telemetry | front_full | front_full:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | front_full | front_full:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | front_full | front_full:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | front_full | front_full:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | front_full | front_full:image:foregroundMeanRgb | [73.27, 75.65, 100.15] | [73.41, 75.77, 100.26] | 0.14 | foreground mean RGB max channel drift 0.14 <= 12 |
| PASS | imageMetrics | front_full | front_full:image:foregroundPct | 44.06 | 44.07 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | dimensions | face_closeup | face_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_closeup | face_closeup:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_closeup | face_closeup:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | face_closeup | face_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_closeup | face_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_closeup | face_closeup:image:foregroundMeanRgb | [87.73, 89.75, 111.34] | [87.73, 89.74, 111.32] | 0.02 | foreground mean RGB max channel drift 0.02 <= 12 |
| PASS | imageMetrics | face_closeup | face_closeup:image:foregroundPct | 46.34 | 46.35 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | imageMetrics | face_closeup | face_closeup:image:hairCrownNeutralBrightPct | 8.707 | 8.707 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | face_closeup | face_closeup:image:faceSkinMeanRgb | [127.26, 113.83, 113.4] | [126.98, 113.48, 112.98] | 0.42 | faceSkin mean RGB max channel drift 0.42 <= 8 |
| PASS | dimensions | left_45 | left_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | left_45 | left_45:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | left_45 | left_45:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | left_45 | left_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | left_45 | left_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | left_45 | left_45:image:foregroundMeanRgb | [74.59, 76.37, 99.17] | [74.72, 76.48, 99.27] | 0.13 | foreground mean RGB max channel drift 0.13 <= 12 |
| PASS | imageMetrics | left_45 | left_45:image:foregroundPct | 44.02 | 44.03 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | dimensions | right_45 | right_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | right_45 | right_45:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | right_45 | right_45:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | right_45 | right_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | right_45 | right_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | right_45 | right_45:image:foregroundMeanRgb | [76.44, 77.63, 100.29] | [76.61, 77.77, 100.42] | 0.17 | foreground mean RGB max channel drift 0.17 <= 12 |
| PASS | imageMetrics | right_45 | right_45:image:foregroundPct | 44.91 | 44.91 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | left_side | left_side:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | left_side | left_side:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | left_side | left_side:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | left_side | left_side:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | left_side | left_side:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | left_side | left_side:image:foregroundMeanRgb | [69.58, 72.8, 94.9] | [69.6, 72.83, 94.93] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | left_side | left_side:image:foregroundPct | 38.43 | 38.43 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | right_side | right_side:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | right_side | right_side:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | right_side | right_side:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | right_side | right_side:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | right_side | right_side:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | right_side | right_side:image:foregroundMeanRgb | [66.94, 70.44, 92.82] | [66.97, 70.48, 92.87] | 0.05 | foreground mean RGB max channel drift 0.05 <= 12 |
| PASS | imageMetrics | right_side | right_side:image:foregroundPct | 38.23 | 38.24 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | dimensions | back | back:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | back | back:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | back | back:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | back | back:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | back | back:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | back | back:image:foregroundMeanRgb | [74.77, 77.92, 99.39] | [74.83, 77.98, 99.45] | 0.06 | foreground mean RGB max channel drift 0.06 <= 12 |
| PASS | imageMetrics | back | back:image:foregroundPct | 44.05 | 44.08 | 0.03 | foregroundPct delta 0.03 (abs 0.03) <= 3 |
| PASS | dimensions | hair_closeup | hair_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:foregroundMeanRgb | [75.61, 79.49, 104.26] | [75.6, 79.47, 104.23] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:foregroundPct | 38.25 | 38.25 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:hairCrownNeutralBrightPct | 6.531 | 6.531 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | dimensions | eye_closeup | eye_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:foregroundMeanRgb | [80.05, 82.26, 105.2] | [80.02, 82.22, 105.14] | 0.06 | foreground mean RGB max channel drift 0.06 <= 12 |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:foregroundPct | 71.68 | 71.68 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | expr_happy | expr_happy:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_happy | expr_happy:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_happy | expr_happy:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | expr_happy | expr_happy:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_happy | expr_happy:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_happy | expr_happy:image:foregroundMeanRgb | [87.62, 89.52, 111.17] | [87.64, 89.52, 111.16] | 0.02 | foreground mean RGB max channel drift 0.02 <= 12 |
| PASS | imageMetrics | expr_happy | expr_happy:image:foregroundPct | 46.33 | 46.34 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | imageMetrics | expr_happy | expr_happy:image:hairCrownNeutralBrightPct | 8.707 | 8.707 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | expr_happy | expr_happy:image:faceSkinMeanRgb | [128.44, 114.14, 113.79] | [127.8, 113.4, 113] | 0.79 | faceSkin mean RGB max channel drift 0.79 <= 8 |
| PASS | dimensions | expr_blink | expr_blink:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_blink | expr_blink:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_blink | expr_blink:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | expr_blink | expr_blink:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_blink | expr_blink:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_blink | expr_blink:image:foregroundMeanRgb | [88.61, 90.23, 111.74] | [88.64, 90.24, 111.75] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | expr_blink | expr_blink:image:foregroundPct | 46.35 | 46.36 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | imageMetrics | expr_blink | expr_blink:image:hairCrownNeutralBrightPct | 8.707 | 8.707 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | expr_blink | expr_blink:image:faceSkinMeanRgb | [139.78, 121.05, 119.19] | [139.78, 121.05, 119.19] | 0 | faceSkin mean RGB max channel drift 0 <= 8 |
| PASS | dimensions | expr_mouth_aa | expr_mouth_aa:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:foregroundMeanRgb | [87.6, 89.59, 111.2] | [87.63, 89.6, 111.21] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:foregroundPct | 46.34 | 46.35 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:hairCrownNeutralBrightPct | 8.707 | 8.707 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:faceSkinMeanRgb | [127.26, 113.83, 113.4] | [126.98, 113.48, 112.98] | 0.42 | faceSkin mean RGB max channel drift 0.42 <= 8 |
| PASS | dimensions | face_light_sweep_neg60 | face_light_sweep_neg60:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:foregroundMeanRgb | [87.03, 88.92, 111.8] | [87.02, 88.91, 111.77] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:foregroundPct | 46.38 | 46.38 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:hairCrownNeutralBrightPct | 8.332 | 8.332 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:faceSkinMeanRgb | [127.06, 112.57, 113.22] | [126.78, 112.22, 112.87] | 0.35 | faceSkin mean RGB max channel drift 0.35 <= 8 |
| PASS | dimensions | face_light_sweep_pos60 | face_light_sweep_pos60:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:foregroundMeanRgb | [87.07, 88.87, 110.66] | [87.07, 88.85, 110.63] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:foregroundPct | 46.15 | 46.15 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:hairCrownNeutralBrightPct | 8.297 | 8.297 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:faceSkinMeanRgb | [126.65, 112.19, 112.16] | [126.35, 111.83, 111.74] | 0.42 | faceSkin mean RGB max channel drift 0.42 <= 8 |
| PASS | dimensions | night_lamp_rim | night_lamp_rim:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:foregroundMeanRgb | [110.58, 103.53, 123.22] | [110.69, 103.6, 123.26] | 0.11 | foreground mean RGB max channel drift 0.11 <= 12 |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:foregroundPct | 42.54 | 42.56 | 0.02 | foregroundPct delta 0.02 (abs 0.02) <= 3 |
| PASS | dimensions | mobile_390x844_silhouette | mobile_390x844_silhouette:dimensions | {"width":386,"height":840} | {"width":386,"height":840} | - | dimensions 386x840 match baseline |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:dcRelative | 43 | 43 | 0 | DC 43 <= baseline 43 x 1.1 (47.3) |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:dcMax | 43 | 43 | 0 | DC 43 <= maxDc 90 |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:trisRelative | 167275 | 167275 | 0 | tris 167275 <= baseline 167275 x 1.015 (169784.125) |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:foregroundMeanRgb | [24.74, 26.24, 37.11] | [24.74, 26.24, 37.11] | 0 | foreground mean RGB max channel drift 0 <= 12 |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:foregroundPct | 63.72 | 63.72 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | relaxed_front_full | relaxed_front_full:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:foregroundMeanRgb | [71.74, 74.18, 98.79] | [71.88, 74.3, 98.89] | 0.14 | foreground mean RGB max channel drift 0.14 <= 12 |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:foregroundPct | 41.72 | 41.74 | 0.02 | foregroundPct delta 0.02 (abs 0.02) <= 3 |
| PASS | dimensions | relaxed_left_45 | relaxed_left_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:foregroundMeanRgb | [74.07, 75.67, 97.76] | [74.23, 75.81, 97.89] | 0.16 | foreground mean RGB max channel drift 0.16 <= 12 |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:foregroundPct | 40.51 | 40.51 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | relaxed_back | relaxed_back:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:foregroundMeanRgb | [73.84, 76.86, 97.66] | [73.91, 76.92, 97.72] | 0.07 | foreground mean RGB max channel drift 0.07 <= 12 |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:foregroundPct | 41.97 | 42 | 0.03 | foregroundPct delta 0.03 (abs 0.03) <= 3 |
| PASS | dimensions | relaxed_hair_closeup | relaxed_hair_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:foregroundMeanRgb | [63.61, 68.82, 95.25] | [63.61, 68.82, 95.25] | 0 | foreground mean RGB max channel drift 0 <= 12 |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:foregroundPct | 37.83 | 37.82 | -0.01 | foregroundPct delta -0.01 (abs 0.01) <= 3 |
| PASS | dimensions | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:foregroundMeanRgb | [75.18, 79.03, 103] | [75.14, 78.99, 102.96] | 0.04 | foreground mean RGB max channel drift 0.04 <= 12 |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:foregroundPct | 37.03 | 37.03 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:foregroundMeanRgb | [74.31, 78.2, 102.22] | [74.28, 78.14, 102.17] | 0.06 | foreground mean RGB max channel drift 0.06 <= 12 |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:foregroundPct | 36.22 | 36.22 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:foregroundMeanRgb | [73.76, 77.38, 101.91] | [73.72, 77.34, 101.87] | 0.04 | foreground mean RGB max channel drift 0.04 <= 12 |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:foregroundPct | 37.94 | 37.95 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | dimensions | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:foregroundMeanRgb | [87.73, 89.75, 111.34] | [87.73, 89.74, 111.32] | 0.02 | foreground mean RGB max channel drift 0.02 <= 12 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:foregroundPct | 46.34 | 46.35 | 0.01 | foregroundPct delta 0.01 (abs 0.01) <= 3 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 8.707 | 8.707 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:faceSkinMeanRgb | [127.26, 113.83, 113.4] | [126.98, 113.48, 112.98] | 0.42 | faceSkin mean RGB max channel drift 0.42 <= 8 |
| PASS | dimensions | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:foregroundMeanRgb | [75.61, 79.49, 104.26] | [75.6, 79.47, 104.23] | 0.03 | foreground mean RGB max channel drift 0.03 <= 12 |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:foregroundPct | 38.25 | 38.25 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 6.531 | 6.531 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | dimensions | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:foregroundMeanRgb | [80.05, 82.26, 105.2] | [80.02, 82.22, 105.14] | 0.06 | foreground mean RGB max channel drift 0.06 <= 12 |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:foregroundPct | 71.68 | 71.68 | 0 | foregroundPct delta 0 (abs 0) <= 3 |
| PASS | dimensions | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:dcRelative | 61 | 61 | 0 | DC 61 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:dcMax | 61 | 61 | 0 | DC 61 <= maxDc 90 |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:foregroundMeanRgb | [63.61, 68.82, 95.25] | [63.61, 68.82, 95.25] | 0 | foreground mean RGB max channel drift 0 <= 12 |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:foregroundPct | 37.83 | 37.82 | -0.01 | foregroundPct delta -0.01 (abs 0.01) <= 3 |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 5.972 | 5.972 | 0 | hairCrown.neutralBrightPct delta 0 (abs 0) <= 1.5 |
| PASS | pairs | - | pairs:face_closeup__vs__expr_happy | 0.328 | 0.306 | -0.022 | pairs.face_closeup__vs__expr_happy meanAbsDiff relative change 6.71% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__expr_blink | 0.654 | 0.662 | 0.008 | pairs.face_closeup__vs__expr_blink meanAbsDiff relative change 1.22% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__expr_mouth_aa | 0.072 | 0.059 | -0.013 | pairs.face_closeup__vs__expr_mouth_aa meanAbsDiff relative change 18.06% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__face_light_sweep_neg60 | 1.547 | 1.549 | 0.002 | pairs.face_closeup__vs__face_light_sweep_neg60 meanAbsDiff relative change 0.13% <= 25% |
| PASS | pairs | - | pairs:face_closeup__vs__face_light_sweep_pos60 | 0.619 | 0.622 | 0.003 | pairs.face_closeup__vs__face_light_sweep_pos60 meanAbsDiff relative change 0.48% <= 25% |
| PASS | pairs | - | pairs:face_light_sweep_neg60__vs__pos60 | 1.909 | 1.912 | 0.003 | pairs.face_light_sweep_neg60__vs__pos60 meanAbsDiff relative change 0.16% <= 25% |
