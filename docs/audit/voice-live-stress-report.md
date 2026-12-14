# Voice Live Stress & Prompt Evolution Report

- Generated: 2026-12-14T13:06:41.022Z
- Model: `spark-x2.6-4b` @ `maas-api.cn-huabei-1.xf-yun.com`
- Scenarios: 84 (4 body states × 7 dialogue types × 3 variants)
- Chunking: random 1–3 chars + single-char + 3-char schedules per output
- TTS rate error factors: 0.65x–1.45x
- Winner: round 1 (baseline)

## Metrics Table

| Metric | R1 baseline | R2 v1 |
|---|---|---|
| Overlay chars | 0 | 737 |
| Prompt chars avg | 4950 | 5700 |
| Static prefix chars/hash | 3403/1ce25184149ff119 | 4153/1d03d84e73d9f2c6 |
| Raw tag leak-free rate | 98.8% | 97.6% |
| Parser chunk parity | 100.0% | 100.0% |
| Prod parser parity | 100.0% | 100.0% |
| Directive segments | 33 | 74 |
| Illegal attr segment rate | 24.2% | 18.9% |
| Mutex intercept segment rate | 0.0% | 0.0% |
| Guard flagged segment rate | 24.2% | 18.9% |
| fit_audio segments | 7 | 38 |
| fit_audio raw stretch OOB rate | 85.7% (6/7) | 73.7% (28/38) |
| Applied time-warp OOB rate | 0.0% | 0.0% |
| Mood entropy (bits / norm) | 2.146 / 0.536 (distinct 5) | 2.06 / 0.515 (distinct 6) |
| Motion entropy (bits / norm) | 2.926 / 0.647 (distinct 9) | 3.27 / 0.723 (distinct 13) |
| Foley entropy (bits / norm) | 0 / 0 (distinct 0) | 0 / 0 (distinct 0) |
| Directive coverage | 32.1% | 61.9% |
| Foley usage rate | 0.0% | 0.0% |
| Naturalness judge pass | 85.7% | 92.9% |
| Scenario rubric pass | 31.0% | 40.5% |
| Failed scenarios | 58/84 | 50/84 |
| p50 / p95 start drift (ms) | 0 / 10 | 0 / 12 |
| p95 end overflow (ms) | 7 | 6 |
| Barge-in clean cancel | 100.0% | 100.0% |
| Poke reaction observed | 100.0% | 100.0% |
| TTFT p50 / p95 (ms) | 1018.48 / 2676.19 | 1059.49 / 1937.57 |
| Latency p50 / p95 (ms) | 1536.33 / 3017.99 | 1628.62 / 2736.1 |
| LLM errors | 0 | 0 |

## Round 1 — baseline

Active constraints: (none)

### Guard Flags Top
- `illegal_mood_value` [illegal_attr] × 3 (rate 9.1%)
- `illegal_eye_value` [illegal_attr] × 2 (rate 6.1%)
- `unknown_upper_dropped` [illegal_attr] × 2 (rate 6.1%)
- `illegal_unknown_key` [illegal_attr] × 1 (rate 3.0%)
- `unknown_lower_dropped` [illegal_attr] × 1 (rate 3.0%)

### Diversity Top
- Mood: blush×7, relaxed×7, smirk×6, happy×5, surprised×1
- Motion: peek×9, stretch×4, cheek_poke_shy×3, sit_idle×3, head_pat_happy×2, shy_fidget×2
- Foley: (none)

### Failure Clusters
- `monotony_foley` × 84 — samples: usage=0.00; H=0bits/norm=0; top=
- `monotony_coverage` × 57 — samples: coverage=0.32
- `emotion_flip_missed` × 12 — samples: sit_work__emotion_flip__v1; sit_work__emotion_flip__v2; sit_work__emotion_flip__v3; sit_off_duty__emotion_flip__v1; sit_off_duty__emotion_flip__v2
- `long_reply_insufficient` × 12 — samples: sit_work__long_reply__v1; sit_work__long_reply__v2; sit_work__long_reply__v3; sit_off_duty__long_reply__v1; sit_off_duty__long_reply__v2
- `naturalness_leak` × 12 — samples: sit_work__somatic_event__v1; sit_work__emotion_flip__v1; sit_work__emotion_flip__v3; sit_work__short_reply__v2; sit_work__long_reply__v3
- `short_reply_overlong` × 12 — samples: sit_work__short_reply__v1; sit_work__short_reply__v2; sit_work__short_reply__v3; sit_off_duty__short_reply__v1; sit_off_duty__short_reply__v2
- `somatic_ack_missed` × 9 — samples: sit_work__somatic_event__v1; sit_work__somatic_event__v2; sit_off_duty__somatic_event__v1; sit_off_duty__somatic_event__v2; stand_work__somatic_event__v1
- `barge_in_overrun` × 8 — samples: sit_work__barge_in_chain__v1; sit_work__barge_in_chain__v2; sit_off_duty__barge_in_chain__v1; sit_off_duty__barge_in_chain__v2; stand_work__barge_in_chain__v1
- `illegal_attr` × 8 — samples: sit_work__somatic_event__v3; sit_work__emotion_flip__v2; sit_work__short_reply__v3; sit_off_duty__somatic_event__v1; stand_work__late_night_soothe__v2
- `fit_mismatch` × 6 — samples: sit_work__somatic_event__v2; sit_off_duty__somatic_event__v3; sit_off_duty__long_reply__v1; sit_off_duty__long_reply__v3; stand_work__somatic_event__v2
- `tag_placement` × 3 — samples: sit_off_duty__emotion_flip__v1; stand_work__emotion_flip__v2; stand_work__emotion_flip__v3
- `tag_leak` × 1 — samples: sit_off_duty__tech_debug__v3

### Sample Failing Scenarios
- `sit_work__barge_in_chain__v1`: barge_in_overrun — barge_in_chars=30,yield=true
- `sit_work__barge_in_chain__v2`: barge_in_overrun — barge_in_chars=23,yield=true
- `sit_work__somatic_event__v1`: naturalness_leak, somatic_ack_missed — naturalness:bracket_action_leak | somatic_ack=true,visualDirective=false
- `sit_work__somatic_event__v2`: fit_mismatch, somatic_ack_missed — fit_audio_oob:seg1,clip=4470,audio=2761,scale=1.619 | somatic_ack=false,visualDirective=true
- `sit_work__somatic_event__v3`: illegal_attr — guard:illegal_unknown_key
- `sit_work__emotion_flip__v1`: naturalness_leak, emotion_flip_missed — naturalness:bracket_action_leak | emotion_flip=shy_to_happy,moods=[]
- `sit_work__emotion_flip__v2`: illegal_attr, emotion_flip_missed — guard:unknown_upper_dropped | emotion_flip=aggrieved_to_tsundere,moods=[blush]
- `sit_work__emotion_flip__v3`: naturalness_leak, emotion_flip_missed — naturalness:bracket_action_leak | emotion_flip=aggrieved_to_tsundere,moods=[]

## Round 2 — v1

Active constraints: `monotony_foley`, `monotony_coverage`, `naturalness_leak`, `emotion_flip_missed`, `long_reply_insufficient`, `short_reply_overlong`, `illegal_attr`, `somatic_ack_missed`, `barge_in_overrun`, `fit_mismatch`

```text
按语境穿插合法 foley（如 sigh_warm/emotion_giggle/emotion_shy/thinking_hum/backchannel_curious/interrupted_oh/breath_exhale/off_duty_yawn 等），不要完全不用或只复读一个。除极短应答外，每次回应至少用 1 个句首 <seg .../>（最多 3 段）表达情绪/动作/foley/fit，把演出写进属性而不是正文括号。正文必须是可直接朗读的纯口语，禁止括号/方括号/星号动作描写、舞台旁白、Markdown 与 Emoji。情绪急转（害羞转开心/委屈转傲娇）用两段句首 <seg> 写清先→后 mood（如 blush→happy、sad→pout），不要只有一个情绪。主人明确要你多讲几句时，用 2–3 个句首 <seg> 分段写满 80–115 字口语短句。主人只问短问题或随口应答时，只回 2–8 个字，不要加解释或反问。只填枚举内合法值：mood 不能填动作名（如 thinking_chin 属于 upper），upper 无 nod，eye 仅 star_eyes/dark_eyes/spiral_eyes，foley/gaze/fit 按合法枚举；不确定就省略。收到摸头/戳脸时，用 <seg mood="blush" .../> 配 head_pat_happy 或 cheek_poke_shy 动作接住，再回一句害羞或俏皮短句。被主人连续打断或喊停时立刻收住，只用 2–12 字回应“好，你说”或“我在听”，不要继续长篇。fit_audio 只用于动作时长与语音长度接近的短句；长句子或长动作改用 hold，短促点缀用 oneshot。
```

### Guard Flags Top
- `illegal_fit_policy` [illegal_attr] × 7 (rate 9.5%)
- `illegal_mood_value` [illegal_attr] × 6 (rate 8.1%)
- `unknown_upper_dropped` [illegal_attr] × 1 (rate 1.4%)

### Diversity Top
- Mood: blush×23, relaxed×19, happy×17, smirk×7, neutral×1, surprised×1
- Motion: head_pat_happy×11, peek×11, wave×10, shy_fidget×7, stretch×7, thinking_chin×6
- Foley: (none)

### Failure Clusters
- `monotony_foley` × 84 — samples: usage=0.00; H=0bits/norm=0; top=
- `monotony_coverage` × 32 — samples: coverage=0.62
- `fit_mismatch` × 27 — samples: sit_work__emotion_flip__v1; sit_work__emotion_flip__v3; sit_work__long_reply__v1; sit_work__long_reply__v2; sit_off_duty__emotion_flip__v1
- `illegal_attr` × 13 — samples: sit_work__short_reply__v1; sit_off_duty__late_night_soothe__v3; sit_off_duty__tech_debug__v2; sit_off_duty__somatic_event__v3; sit_off_duty__short_reply__v3
- `long_reply_insufficient` × 12 — samples: sit_work__long_reply__v1; sit_work__long_reply__v2; sit_work__long_reply__v3; sit_off_duty__long_reply__v1; sit_off_duty__long_reply__v2
- `short_reply_overlong` × 11 — samples: sit_work__short_reply__v1; sit_work__short_reply__v2; sit_work__short_reply__v3; sit_off_duty__short_reply__v1; sit_off_duty__short_reply__v2
- `emotion_flip_missed` × 8 — samples: sit_work__emotion_flip__v2; sit_work__emotion_flip__v3; sit_off_duty__emotion_flip__v2; sit_off_duty__emotion_flip__v3; stand_work__emotion_flip__v2
- `naturalness_leak` × 6 — samples: sit_work__emotion_flip__v2; sit_work__short_reply__v2; sit_off_duty__emotion_flip__v2; stand_work__late_night_soothe__v2; stand_work__short_reply__v2
- `somatic_ack_missed` × 2 — samples: stand_work__somatic_event__v2; stand_off_duty__somatic_event__v2
- `tag_leak` × 2 — samples: stand_work__emotion_flip__v3; stand_off_duty__barge_in_chain__v1
- `barge_in_overrun` × 1 — samples: stand_off_duty__barge_in_chain__v1

### Sample Failing Scenarios
- `sit_work__emotion_flip__v1`: fit_mismatch — fit_audio_oob:seg0,clip=3200,audio=4264,scale=0.75
- `sit_work__emotion_flip__v2`: naturalness_leak, emotion_flip_missed — naturalness:bracket_action_leak | emotion_flip=aggrieved_to_tsundere,moods=[]
- `sit_work__emotion_flip__v3`: fit_mismatch, emotion_flip_missed — fit_audio_oob:seg1,clip=7270,audio=2447,scale=2.971 | emotion_flip=aggrieved_to_tsundere,moods=[happy]
- `sit_work__short_reply__v1`: illegal_attr, short_reply_overlong — guard:illegal_fit_policy | short_reply_chars=16
- `sit_work__short_reply__v2`: naturalness_leak, short_reply_overlong — naturalness:bracket_action_leak | short_reply_chars=50
- `sit_work__short_reply__v3`: short_reply_overlong — short_reply_chars=25
- `sit_work__long_reply__v1`: fit_mismatch, long_reply_insufficient — fit_audio_oob:seg1,clip=4300,audio=7248,scale=0.593 | long_reply_chars=46,sentences=2
- `sit_work__long_reply__v2`: fit_mismatch, long_reply_insufficient — fit_audio_oob:seg0,clip=4470,audio=2600,scale=1.719 | long_reply_chars=32,sentences=1
