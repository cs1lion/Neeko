# Rendering Lab QA Gate Report

- Generated: 2026-12-15T02:46:46.834Z
- Result: **FAIL**
- Baseline: `D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/qa_g3_matid`
- Candidate: `D:/Neeko-project/.claude/worktrees/rendering-lab-g0-e7989f/docs/rendering/evidence/qa_g4_anime`
- Summary: 27 case(s) compared, 26 failure(s), 0 warning(s)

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
| PASS | imageMetrics | front_full | front_full:image:foregroundMeanRgb | [73.41, 75.77, 100.26] | [61.73, 64.28, 88.74] | 11.68 | foreground mean RGB max channel drift 11.68 <= 12 |
| PASS | imageMetrics | front_full | front_full:image:foregroundPct | 44.07 | 42.89 | -1.18 | foregroundPct delta -1.18 (abs 1.18) <= 3 |
| PASS | dimensions | face_closeup | face_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_closeup | face_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_closeup | face_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | face_closeup | face_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_closeup | face_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_closeup | face_closeup:image:foregroundMeanRgb | [87.73, 89.74, 111.32] | [97.53, 92.91, 116.54] | 9.8 | foreground mean RGB max channel drift 9.8 <= 12 |
| PASS | imageMetrics | face_closeup | face_closeup:image:foregroundPct | 46.35 | 47.93 | 1.58 | foregroundPct delta 1.58 (abs 1.58) <= 3 |
| PASS | imageMetrics | face_closeup | face_closeup:image:hairCrownNeutralBrightPct | 8.707 | 9.911 | 1.204 | hairCrown.neutralBrightPct delta 1.204 (abs 1.204) <= 1.5 |
| FAIL | imageMetrics | face_closeup | face_closeup:image:faceSkinMeanRgb | [126.98, 113.48, 112.98] | [140.79, 119.68, 114.96] | 13.81 | faceSkin mean RGB max channel drift 13.81 > 8 (channel deltas: 13.81, 6.2, 1.98) |
| PASS | dimensions | left_45 | left_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | left_45 | left_45:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | left_45 | left_45:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | left_45 | left_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | left_45 | left_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | left_45 | left_45:image:foregroundMeanRgb | [74.72, 76.48, 99.27] | [67.02, 66.63, 91.15] | 9.85 | foreground mean RGB max channel drift 9.85 <= 12 |
| PASS | imageMetrics | left_45 | left_45:image:foregroundPct | 44.03 | 42.44 | -1.59 | foregroundPct delta -1.59 (abs 1.59) <= 3 |
| PASS | dimensions | right_45 | right_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | right_45 | right_45:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | right_45 | right_45:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | right_45 | right_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | right_45 | right_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | right_45 | right_45:image:foregroundMeanRgb | [76.61, 77.77, 100.42] | [69.53, 68.66, 92.25] | 9.11 | foreground mean RGB max channel drift 9.11 <= 12 |
| PASS | imageMetrics | right_45 | right_45:image:foregroundPct | 44.91 | 42.98 | -1.93 | foregroundPct delta -1.93 (abs 1.93) <= 3 |
| PASS | dimensions | left_side | left_side:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | left_side | left_side:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | left_side | left_side:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | left_side | left_side:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | left_side | left_side:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | left_side | left_side:image:foregroundMeanRgb | [69.6, 72.83, 94.93] | [52.19, 54.1, 78.4] | 18.73 | foreground mean RGB max channel drift 18.73 > 12 (channel deltas: -17.41, -18.73, -16.53) |
| PASS | imageMetrics | left_side | left_side:image:foregroundPct | 38.43 | 38.14 | -0.29 | foregroundPct delta -0.29 (abs 0.29) <= 3 |
| PASS | dimensions | right_side | right_side:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | right_side | right_side:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | right_side | right_side:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | right_side | right_side:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | right_side | right_side:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | right_side | right_side:image:foregroundMeanRgb | [66.97, 70.48, 92.87] | [51.28, 54.04, 78.73] | 16.44 | foreground mean RGB max channel drift 16.44 > 12 (channel deltas: -15.69, -16.44, -14.14) |
| PASS | imageMetrics | right_side | right_side:image:foregroundPct | 38.24 | 38.4 | 0.16 | foregroundPct delta 0.16 (abs 0.16) <= 3 |
| PASS | dimensions | back | back:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | back | back:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | back | back:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | back | back:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | back | back:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | back | back:image:foregroundMeanRgb | [74.83, 77.98, 99.45] | [58.5, 60.49, 84.87] | 17.49 | foreground mean RGB max channel drift 17.49 > 12 (channel deltas: -16.33, -17.49, -14.58) |
| PASS | imageMetrics | back | back:image:foregroundPct | 44.08 | 41.96 | -2.12 | foregroundPct delta -2.12 (abs 2.12) <= 3 |
| PASS | dimensions | hair_closeup | hair_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | hair_closeup | hair_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:foregroundMeanRgb | [75.6, 79.47, 104.23] | [78.97, 77.61, 104.04] | 3.37 | foreground mean RGB max channel drift 3.37 <= 12 |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:foregroundPct | 38.25 | 40.32 | 2.07 | foregroundPct delta 2.07 (abs 2.07) <= 3 |
| PASS | imageMetrics | hair_closeup | hair_closeup:image:hairCrownNeutralBrightPct | 6.531 | 6.28 | -0.251 | hairCrown.neutralBrightPct delta -0.251 (abs 0.251) <= 1.5 |
| PASS | dimensions | eye_closeup | eye_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | eye_closeup | eye_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | eye_closeup | eye_closeup:image:foregroundMeanRgb | [80.02, 82.22, 105.14] | [92.29, 86.6, 111.05] | 12.27 | foreground mean RGB max channel drift 12.27 > 12 (channel deltas: 12.27, 4.38, 5.91) |
| PASS | imageMetrics | eye_closeup | eye_closeup:image:foregroundPct | 71.68 | 74.35 | 2.67 | foregroundPct delta 2.67 (abs 2.67) <= 3 |
| PASS | dimensions | expr_happy | expr_happy:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_happy | expr_happy:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_happy | expr_happy:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | expr_happy | expr_happy:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_happy | expr_happy:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_happy | expr_happy:image:foregroundMeanRgb | [87.64, 89.52, 111.16] | [97.46, 92.67, 116.41] | 9.82 | foreground mean RGB max channel drift 9.82 <= 12 |
| PASS | imageMetrics | expr_happy | expr_happy:image:foregroundPct | 46.34 | 47.9 | 1.56 | foregroundPct delta 1.56 (abs 1.56) <= 3 |
| PASS | imageMetrics | expr_happy | expr_happy:image:hairCrownNeutralBrightPct | 8.707 | 9.911 | 1.204 | hairCrown.neutralBrightPct delta 1.204 (abs 1.204) <= 1.5 |
| FAIL | imageMetrics | expr_happy | expr_happy:image:faceSkinMeanRgb | [127.8, 113.4, 113] | [141.79, 119.39, 114.67] | 13.99 | faceSkin mean RGB max channel drift 13.99 > 8 (channel deltas: 13.99, 5.99, 1.67) |
| PASS | dimensions | expr_blink | expr_blink:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_blink | expr_blink:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_blink | expr_blink:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | expr_blink | expr_blink:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_blink | expr_blink:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_blink | expr_blink:image:foregroundMeanRgb | [88.64, 90.24, 111.75] | [98.39, 93.18, 116.58] | 9.75 | foreground mean RGB max channel drift 9.75 <= 12 |
| PASS | imageMetrics | expr_blink | expr_blink:image:foregroundPct | 46.36 | 47.99 | 1.63 | foregroundPct delta 1.63 (abs 1.63) <= 3 |
| PASS | imageMetrics | expr_blink | expr_blink:image:hairCrownNeutralBrightPct | 8.707 | 9.911 | 1.204 | hairCrown.neutralBrightPct delta 1.204 (abs 1.204) <= 1.5 |
| FAIL | imageMetrics | expr_blink | expr_blink:image:faceSkinMeanRgb | [139.78, 121.05, 119.19] | [154.8, 126.09, 117.93] | 15.02 | faceSkin mean RGB max channel drift 15.02 > 8 (channel deltas: 15.02, 5.04, -1.26) |
| PASS | dimensions | expr_mouth_aa | expr_mouth_aa:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | expr_mouth_aa | expr_mouth_aa:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:foregroundMeanRgb | [87.63, 89.6, 111.21] | [97.47, 92.82, 116.51] | 9.84 | foreground mean RGB max channel drift 9.84 <= 12 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:foregroundPct | 46.35 | 47.9 | 1.55 | foregroundPct delta 1.55 (abs 1.55) <= 3 |
| PASS | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:hairCrownNeutralBrightPct | 8.707 | 9.911 | 1.204 | hairCrown.neutralBrightPct delta 1.204 (abs 1.204) <= 1.5 |
| FAIL | imageMetrics | expr_mouth_aa | expr_mouth_aa:image:faceSkinMeanRgb | [126.98, 113.48, 112.98] | [140.79, 119.68, 114.96] | 13.81 | faceSkin mean RGB max channel drift 13.81 > 8 (channel deltas: 13.81, 6.2, 1.98) |
| PASS | dimensions | face_light_sweep_neg60 | face_light_sweep_neg60:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | face_light_sweep_neg60 | face_light_sweep_neg60:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:foregroundMeanRgb | [87.02, 88.91, 111.77] | [97.64, 94.92, 126.11] | 14.34 | foreground mean RGB max channel drift 14.34 > 12 (channel deltas: 10.62, 6.01, 14.34) |
| FAIL | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:foregroundPct | 46.38 | 49.73 | 3.35 | foregroundPct delta 3.35 (abs 3.35) > 3 |
| FAIL | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:hairCrownNeutralBrightPct | 8.332 | 10.143 | 1.811 | hairCrown.neutralBrightPct delta 1.811 (abs 1.811) > 1.5 |
| FAIL | imageMetrics | face_light_sweep_neg60 | face_light_sweep_neg60:image:faceSkinMeanRgb | [126.78, 112.22, 112.87] | [148.21, 127.8, 132.06] | 21.43 | faceSkin mean RGB max channel drift 21.43 > 8 (channel deltas: 21.43, 15.58, 19.19) |
| PASS | dimensions | face_light_sweep_pos60 | face_light_sweep_pos60:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | face_light_sweep_pos60 | face_light_sweep_pos60:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:foregroundMeanRgb | [87.07, 88.85, 110.63] | [97.36, 92.46, 116.47] | 10.29 | foreground mean RGB max channel drift 10.29 <= 12 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:foregroundPct | 46.15 | 46.78 | 0.63 | foregroundPct delta 0.63 (abs 0.63) <= 3 |
| PASS | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:hairCrownNeutralBrightPct | 8.297 | 9.333 | 1.036 | hairCrown.neutralBrightPct delta 1.036 (abs 1.036) <= 1.5 |
| FAIL | imageMetrics | face_light_sweep_pos60 | face_light_sweep_pos60:image:faceSkinMeanRgb | [126.35, 111.83, 111.74] | [139.97, 116.7, 112.57] | 13.62 | faceSkin mean RGB max channel drift 13.62 > 8 (channel deltas: 13.62, 4.87, 0.83) |
| PASS | dimensions | night_lamp_rim | night_lamp_rim:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | night_lamp_rim | night_lamp_rim:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | night_lamp_rim | night_lamp_rim:image:foregroundMeanRgb | [110.69, 103.6, 123.26] | [104.23, 90.54, 119.53] | 13.06 | foreground mean RGB max channel drift 13.06 > 12 (channel deltas: -6.46, -13.06, -3.73) |
| PASS | imageMetrics | night_lamp_rim | night_lamp_rim:image:foregroundPct | 42.56 | 41.78 | -0.78 | foregroundPct delta -0.78 (abs 0.78) <= 3 |
| PASS | dimensions | mobile_390x844_silhouette | mobile_390x844_silhouette:dimensions | {"width":386,"height":840} | {"width":386,"height":840} | - | dimensions 386x840 match baseline |
| FAIL | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:dcRelative | 43 | 48 | 5 | DC 48 > baseline 43 x 1.1 (47.3) |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:dcMax | 43 | 48 | 5 | DC 48 <= maxDc 90 |
| PASS | telemetry | mobile_390x844_silhouette | mobile_390x844_silhouette:telemetry:trisRelative | 167275 | 167559 | 284 | tris 167559 <= baseline 167275 x 1.015 (169784.125) |
| PASS | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:foregroundMeanRgb | [24.74, 26.24, 37.11] | [39.47, 46.76, 71.53] | 34.42 | foreground mean RGB max channel drift 34.42 > 12 (channel deltas: 14.73, 20.52, 34.42) |
| FAIL | imageMetrics | mobile_390x844_silhouette | mobile_390x844_silhouette:image:foregroundPct | 63.72 | 23.97 | -39.75 | foregroundPct delta -39.75 (abs 39.75) > 3 |
| PASS | dimensions | relaxed_front_full | relaxed_front_full:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_front_full | relaxed_front_full:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | relaxed_front_full | relaxed_front_full:image:foregroundMeanRgb | [71.88, 74.3, 98.89] | [58.22, 61.23, 85.47] | 13.66 | foreground mean RGB max channel drift 13.66 > 12 (channel deltas: -13.66, -13.07, -13.42) |
| PASS | imageMetrics | relaxed_front_full | relaxed_front_full:image:foregroundPct | 41.74 | 40.45 | -1.29 | foregroundPct delta -1.29 (abs 1.29) <= 3 |
| PASS | dimensions | relaxed_left_45 | relaxed_left_45:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_left_45 | relaxed_left_45:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:foregroundMeanRgb | [74.23, 75.81, 97.89] | [64.72, 64.48, 87.93] | 11.33 | foreground mean RGB max channel drift 11.33 <= 12 |
| PASS | imageMetrics | relaxed_left_45 | relaxed_left_45:image:foregroundPct | 40.51 | 38.9 | -1.61 | foregroundPct delta -1.61 (abs 1.61) <= 3 |
| PASS | dimensions | relaxed_back | relaxed_back:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_back | relaxed_back:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | relaxed_back | relaxed_back:image:foregroundMeanRgb | [73.91, 76.92, 97.72] | [56.69, 58.83, 82.04] | 18.09 | foreground mean RGB max channel drift 18.09 > 12 (channel deltas: -17.22, -18.09, -15.68) |
| PASS | imageMetrics | relaxed_back | relaxed_back:image:foregroundPct | 42 | 39.89 | -2.11 | foregroundPct delta -2.11 (abs 2.11) <= 3 |
| PASS | dimensions | relaxed_hair_closeup | relaxed_hair_closeup:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_hair_closeup | relaxed_hair_closeup:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:foregroundMeanRgb | [63.61, 68.82, 95.25] | [62.62, 63.49, 90.84] | 5.33 | foreground mean RGB max channel drift 5.33 <= 12 |
| PASS | imageMetrics | relaxed_hair_closeup | relaxed_hair_closeup:image:foregroundPct | 37.82 | 40.13 | 2.31 | foregroundPct delta 2.31 (abs 2.31) <= 3 |
| PASS | dimensions | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:foregroundMeanRgb | [75.14, 78.99, 102.96] | [85.86, 83.41, 109.63] | 10.72 | foreground mean RGB max channel drift 10.72 <= 12 |
| PASS | imageMetrics | relaxed_head_yaw_pos35 | relaxed_head_yaw_pos35:image:foregroundPct | 37.03 | 37.57 | 0.54 | foregroundPct delta 0.54 (abs 0.54) <= 3 |
| PASS | dimensions | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:foregroundMeanRgb | [74.28, 78.14, 102.17] | [82.28, 79.9, 106.26] | 8 | foreground mean RGB max channel drift 8 <= 12 |
| PASS | imageMetrics | relaxed_head_yaw_neg35 | relaxed_head_yaw_neg35:image:foregroundPct | 36.22 | 38.38 | 2.16 | foregroundPct delta 2.16 (abs 2.16) <= 3 |
| PASS | dimensions | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:foregroundMeanRgb | [73.72, 77.34, 101.87] | [84.14, 80.63, 106.73] | 10.42 | foreground mean RGB max channel drift 10.42 <= 12 |
| PASS | imageMetrics | relaxed_head_pitch_down12 | relaxed_head_pitch_down12:image:foregroundPct | 37.95 | 38.79 | 0.84 | foregroundPct delta 0.84 (abs 0.84) <= 3 |
| PASS | dimensions | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:foregroundMeanRgb | [87.73, 89.74, 111.32] | [97.53, 92.92, 116.55] | 9.8 | foreground mean RGB max channel drift 9.8 <= 12 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:foregroundPct | 46.35 | 47.93 | 1.58 | foregroundPct delta 1.58 (abs 1.58) <= 3 |
| PASS | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 8.707 | 9.911 | 1.204 | hairCrown.neutralBrightPct delta 1.204 (abs 1.204) <= 1.5 |
| FAIL | imageMetrics | g3_face_closeup_hair_spec0 | g3_face_closeup_hair_spec0:image:faceSkinMeanRgb | [126.98, 113.48, 112.98] | [140.79, 119.68, 114.96] | 13.81 | faceSkin mean RGB max channel drift 13.81 > 8 (channel deltas: 13.81, 6.2, 1.98) |
| PASS | dimensions | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:foregroundMeanRgb | [75.6, 79.47, 104.23] | [78.97, 77.61, 104.04] | 3.37 | foreground mean RGB max channel drift 3.37 <= 12 |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:foregroundPct | 38.25 | 40.32 | 2.07 | foregroundPct delta 2.07 (abs 2.07) <= 3 |
| PASS | imageMetrics | g3_hair_closeup_hair_spec0 | g3_hair_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 6.531 | 6.28 | -0.251 | hairCrown.neutralBrightPct delta -0.251 (abs 0.251) <= 1.5 |
| PASS | dimensions | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| FAIL | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:foregroundMeanRgb | [80.02, 82.22, 105.14] | [92.29, 86.6, 111.05] | 12.27 | foreground mean RGB max channel drift 12.27 > 12 (channel deltas: 12.27, 4.38, 5.91) |
| PASS | imageMetrics | g3_eye_closeup_hair_spec0 | g3_eye_closeup_hair_spec0:image:foregroundPct | 71.68 | 74.35 | 2.67 | foregroundPct delta 2.67 (abs 2.67) <= 3 |
| PASS | dimensions | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:dimensions | {"width":1080,"height":852} | {"width":1080,"height":852} | - | dimensions 1080x852 match baseline |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:dcRelative | 61 | 65 | 4 | DC 65 <= baseline 61 x 1.1 (67.1) |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:dcMax | 61 | 65 | 4 | DC 65 <= maxDc 90 |
| PASS | telemetry | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:telemetry:trisRelative | 167293 | 167293 | 0 | tris 167293 <= baseline 167293 x 1.015 (169802.395) |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:clippedAnyChannelPct | 0 | 0 | 0 | clippedAnyChannelPct 0% <= 0% |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:foregroundMeanRgb | [63.61, 68.82, 95.25] | [62.62, 63.49, 90.84] | 5.33 | foreground mean RGB max channel drift 5.33 <= 12 |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:foregroundPct | 37.82 | 40.13 | 2.31 | foregroundPct delta 2.31 (abs 2.31) <= 3 |
| PASS | imageMetrics | g3_relaxed_hair_closeup_hair_spec0 | g3_relaxed_hair_closeup_hair_spec0:image:hairCrownNeutralBrightPct | 5.972 | 5.821 | -0.151 | hairCrown.neutralBrightPct delta -0.151 (abs 0.151) <= 1.5 |
| FAIL | pairs | - | pairs:face_closeup__vs__expr_happy | 0.306 | 0.427 | 0.121 | pairs.face_closeup__vs__expr_happy meanAbsDiff relative change 39.54% > 25% |
| PASS | pairs | - | pairs:face_closeup__vs__expr_blink | 0.662 | 0.775 | 0.113 | pairs.face_closeup__vs__expr_blink meanAbsDiff relative change 17.07% <= 25% |
| FAIL | pairs | - | pairs:face_closeup__vs__expr_mouth_aa | 0.059 | 0.116 | 0.057 | pairs.face_closeup__vs__expr_mouth_aa meanAbsDiff relative change 96.61% > 25% |
| FAIL | pairs | - | pairs:face_closeup__vs__face_light_sweep_neg60 | 1.549 | 8.546 | 6.997 | pairs.face_closeup__vs__face_light_sweep_neg60 meanAbsDiff relative change 451.71% > 25% |
| FAIL | pairs | - | pairs:face_closeup__vs__face_light_sweep_pos60 | 0.622 | 2.738 | 2.116 | pairs.face_closeup__vs__face_light_sweep_pos60 meanAbsDiff relative change 340.19% > 25% |
| FAIL | pairs | - | pairs:face_light_sweep_neg60__vs__pos60 | 1.912 | 9.902 | 7.99 | pairs.face_light_sweep_neg60__vs__pos60 meanAbsDiff relative change 417.89% > 25% |
