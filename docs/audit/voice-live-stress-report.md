# Voice Live Stress & Prompt Evolution Report

- Generated: 2026-12-14T13:35:37.001Z
- Model: `spark-x2.6-4b` @ `maas-api.cn-huabei-1.xf-yun.com`
- Scenarios: 84 (4 body states × 7 dialogue types × 3 variants)
- Chunking: random 1–3 chars + single-char + 3-char schedules per output
- TTS rate error factors: 0.65x–1.45x
- Winner: round 3 (monotony_coverage, long_reply_insufficient, emotion_flip_missed, illegal_attr, short_reply_overlong, naturalness_leak, barge_in_overrun, tag_placement, somatic_ack_missed, fit_mismatch, monotony_foley)

## Metrics Table

| Metric | R1 baseline | R2 v2 | R3 v3 |
|---|---|---|---|
| Overlay chars | 0 | 1440 | 1414 |
| Prompt chars avg | 5049 | 6502 | 6476 |
| Static prefix chars/hash | 3495/8e840dcb8d8cd753 | 4948/06a63ba206770f6c | 4922/8854091e49b723f8 |
| Raw tag leak-free rate | 100.0% | 100.0% | 100.0% |
| Parser chunk parity | 100.0% | 100.0% | 100.0% |
| Prod parser parity | 100.0% | 100.0% | 100.0% |
| Directive segments | 63 | 103 | 129 |
| Illegal attr segment rate | 17.5% | 8.7% | 4.7% |
| Mutex intercept segment rate | 0.0% | 0.0% | 0.0% |
| Guard flagged segment rate | 17.5% | 8.7% | 4.7% |
| fit_audio segments | 16 | 0 | 0 |
| fit_audio raw stretch OOB rate | 87.5% (14/16) | 0.0% (0/0) | 0.0% (0/0) |
| Applied time-warp OOB rate | 0.0% | 0.0% | 0.0% |
| Mood entropy (bits / norm) | 1.933 / 0.483 (distinct 4) | 2.214 / 0.553 (distinct 7) | 2.61 / 0.653 (distinct 8) |
| Motion entropy (bits / norm) | 3.06 / 0.677 (distinct 12) | 2.066 / 0.457 (distinct 5) | 1.619 / 0.358 (distinct 4) |
| Foley entropy (bits / norm) | 0 / 0 (distinct 0) | 1.917 / 0.469 (distinct 5) | 2.16 / 0.529 (distinct 7) |
| Directive coverage | 41.7% | 70.2% | 98.8% |
| Foley usage rate | 0.0% | 50.0% | 95.2% |
| Naturalness judge pass | 86.9% | 95.2% | 98.8% |
| Scenario rubric pass | 42.9% | 59.5% | 67.9% |
| Failed scenarios | 48/84 | 34/84 | 27/84 |
| p50 / p95 start drift (ms) | 0 / 12 | 0 / 14 | 0 / 13 |
| p95 end overflow (ms) | 8 | 9 | 9 |
| Barge-in clean cancel | 100.0% | 100.0% | 100.0% |
| Poke reaction observed | 100.0% | 100.0% | 100.0% |
| TTFT p50 / p95 (ms) | 947.42 / 2391.37 | 1012.61 / 1945.93 | 1052.62 / 1926.07 |
| Latency p50 / p95 (ms) | 1568.1 / 3230.99 | 1694.92 / 3621.25 | 1794.97 / 3100.52 |
| LLM errors | 0 | 0 | 0 |

## Round 1 — baseline

Active constraints: (none)

### Guard Flags Top
- `illegal_mood_value` [illegal_attr] × 6 (rate 9.5%)
- `illegal_eye_value` [illegal_attr] × 4 (rate 6.3%)
- `unknown_upper_dropped` [illegal_attr] × 2 (rate 3.2%)
- `illegal_too_many_segments` [illegal_attr] × 1 (rate 1.6%)

### Diversity Top
- Mood: relaxed×20, happy×13, smirk×11, blush×9
- Motion: wave×15, peek×12, stretch×10, sit_idle×9, shy_fidget×7, sleepy_nod×5
- Foley: (none)

### Failure Clusters
- `monotony_foley` × 84 — samples: usage=0.00; H=0bits/norm=0; top=
- `monotony_coverage` × 49 — samples: coverage=0.42
- `fit_mismatch` × 13 — samples: sit_work__somatic_event__v2; sit_work__emotion_flip__v2; sit_work__short_reply__v2; sit_work__long_reply__v3; sit_off_duty__emotion_flip__v3
- `emotion_flip_missed` × 11 — samples: sit_work__emotion_flip__v1; sit_work__emotion_flip__v3; sit_off_duty__emotion_flip__v1; sit_off_duty__emotion_flip__v2; sit_off_duty__emotion_flip__v3
- `illegal_attr` × 11 — samples: sit_work__late_night_soothe__v1; sit_work__somatic_event__v3; sit_work__emotion_flip__v1; sit_off_duty__long_reply__v2; stand_work__somatic_event__v1
- `naturalness_leak` × 11 — samples: sit_work__somatic_event__v1; sit_work__emotion_flip__v2; sit_off_duty__emotion_flip__v1; sit_off_duty__emotion_flip__v2; sit_off_duty__short_reply__v2
- `short_reply_overlong` × 9 — samples: sit_work__short_reply__v2; sit_work__short_reply__v3; sit_off_duty__short_reply__v2; sit_off_duty__short_reply__v3; stand_work__short_reply__v2
- `somatic_ack_missed` × 9 — samples: sit_work__somatic_event__v1; sit_work__somatic_event__v3; sit_off_duty__somatic_event__v1; sit_off_duty__somatic_event__v2; sit_off_duty__somatic_event__v3
- `barge_in_overrun` × 6 — samples: sit_work__barge_in_chain__v1; sit_off_duty__barge_in_chain__v1; sit_off_duty__barge_in_chain__v2; stand_work__barge_in_chain__v1; stand_off_duty__barge_in_chain__v1
- `long_reply_insufficient` × 6 — samples: sit_work__long_reply__v2; sit_work__long_reply__v3; sit_off_duty__long_reply__v2; sit_off_duty__long_reply__v3; stand_work__long_reply__v2
- `tag_placement` × 2 — samples: sit_work__emotion_flip__v1; stand_work__emotion_flip__v1
- `segment_overflow` × 1 — samples: stand_work__long_reply__v2

### Sample Failing Scenarios
- `sit_work__late_night_soothe__v1`: illegal_attr — guard:illegal_mood_value
- `sit_work__barge_in_chain__v1`: barge_in_overrun — barge_in_chars=23,yield=true
- `sit_work__somatic_event__v1`: naturalness_leak, somatic_ack_missed — naturalness:bracket_action_leak | somatic_ack=true,visualDirective=false
- `sit_work__somatic_event__v2`: fit_mismatch — fit_audio_oob:seg1,clip=7270,audio=1757,scale=4.138
- `sit_work__somatic_event__v3`: illegal_attr, somatic_ack_missed — guard:unknown_upper_dropped | somatic_ack=false,visualDirective=true
- `sit_work__emotion_flip__v1`: illegal_attr, tag_placement, emotion_flip_missed — guard:illegal_eye_value | tag_placement:empty_text_directive | emotion_flip=shy_to_happy,moods=[blush]
- `sit_work__emotion_flip__v2`: naturalness_leak, fit_mismatch — naturalness:bracket_action_leak | fit_audio_oob:seg2,clip=7270,audio=250,scale=29.08
- `sit_work__emotion_flip__v3`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush]

## Round 2 — v2

Active constraints: `monotony_foley`, `monotony_coverage`, `naturalness_leak`, `fit_mismatch`, `illegal_attr`, `emotion_flip_missed`, `short_reply_overlong`, `somatic_ack_missed`, `barge_in_overrun`, `long_reply_insufficient`

```text
每个 <seg> 按语境带 foley="合法类别"（sigh_warm/emotion_shy/emotion_giggle/thinking_hum/sigh_pout/interrupted_oh/off_duty_yawn），如 <seg mood="relaxed" fit="hold" foley="sigh_warm"/>。除≤6字极短应答外，每个回复必须以 1–3 个句首 <seg mood="..." fit="..." foley="..."/> 开头再写正文：安抚用 mood="relaxed"，排障/被打断用 mood="surprised"，害羞用 mood="blush"；foley 从 sigh_warm/emotion_shy/emotion_giggle/thinking_hum/interrupted_oh/off_duty_yawn 按语境选。正文任何位置只写纯口语：禁止括号/方括号/星号动作描写（如（笑）（轻轻…）（cheer_jump））、<br/> 等 HTML、旁白、Markdown、Emoji。默认 fit="hold"（长句及 wave/stretch/hands_on_hips/sit_idle/typing_desk）；只有 ≤10 字且配 head_pat_happy/cheek_poke_shy/eureka_point/adjust_glasses 才用 fit_audio，≤4 字用 oneshot。属性只用枚举值：mood 仅 relaxed/happy/sad/surprised/blush/pout/smirk/neutral；动作写 motion 或 upper 枚举（如 wave/shy_fidget/head_pat_happy/cheek_poke_shy/peek）；fit 仅 fit_audio|hold|oneshot；eye 仅 star_eyes/dark_eyes/spiral_eyes。情绪急转必须两段各带正文：害羞→开心写 <seg mood="blush" fit="hold"/>…<seg mood="happy" fit="hold"/>…；委屈→傲娇（主人说还嘴硬/别傲娇/委屈时）写 <seg mood="sad" fit="hold"/>…<seg mood="pout" blush="true" fit="hold"/>…，禁止用 happy 收尾或单段。短问句（在吗→“在呢。”；想我没→“想了。”；困了就直说→“有点困。”）忽略上方 1–2 句要求：整条正文只写 3–6 个字，逗号后不许补充，禁止解释、反问或提上一句。摸头/戳脸写 <seg mood="blush" motion="head_pat_happy" fit="hold" foley="emotion_shy"/>哎呀别摸啦……（戳脸用 cheek_poke_shy），正文带摸/戳/头/脸害羞回应。被连续打断/喊停时立刻收住：句首写 <seg mood="surprised" fit="oneshot" upper="peek"/>，正文只回 2–8 字（如“好，你说。”“我在听。”），不解释不追问。要你“多讲/讲长一点/详细说说”时忽略上方精简限制：写 3 个句首 <seg>，每段写 2 个完整句子、每句 18–22 字，三段共 6 句、正文至少 105 字。
```

### Guard Flags Top
- `illegal_mood_value` [illegal_attr] × 8 (rate 7.8%)
- `unknown_upper_dropped` [illegal_attr] × 1 (rate 1.0%)

### Diversity Top
- Mood: relaxed×38, blush×22, happy×14, surprised×8, smirk×7, sad×2
- Motion: head_pat_happy×8, peek×8, shy_fidget×8, wave×3, stretch×1
- Foley: sigh_warm×28, thinking_hum×19, emotion_shy×16, emotion_giggle×6, off_duty_yawn×1

### Failure Clusters
- `monotony_coverage` × 25 — samples: coverage=0.70
- `long_reply_insufficient` × 9 — samples: sit_work__long_reply__v1; sit_work__long_reply__v2; sit_work__long_reply__v3; sit_off_duty__long_reply__v1; sit_off_duty__long_reply__v2
- `emotion_flip_missed` × 8 — samples: sit_work__emotion_flip__v2; sit_work__emotion_flip__v3; sit_off_duty__emotion_flip__v2; sit_off_duty__emotion_flip__v3; stand_work__emotion_flip__v2
- `short_reply_overlong` × 8 — samples: sit_work__short_reply__v2; sit_work__short_reply__v3; sit_off_duty__short_reply__v2; stand_work__short_reply__v1; stand_work__short_reply__v2
- `illegal_attr` × 7 — samples: sit_work__short_reply__v3; sit_work__long_reply__v2; sit_off_duty__tech_debug__v3; sit_off_duty__emotion_flip__v1; sit_off_duty__short_reply__v3
- `naturalness_leak` × 4 — samples: sit_work__emotion_flip__v2; stand_work__tech_debug__v3; stand_work__short_reply__v3; stand_off_duty__short_reply__v3
- `barge_in_overrun` × 3 — samples: sit_work__barge_in_chain__v2; sit_off_duty__barge_in_chain__v2; stand_work__barge_in_chain__v2
- `tag_placement` × 3 — samples: sit_off_duty__tech_debug__v3; sit_off_duty__emotion_flip__v2; stand_off_duty__emotion_flip__v2
- `somatic_ack_missed` × 1 — samples: sit_off_duty__somatic_event__v2

### Sample Failing Scenarios
- `sit_work__barge_in_chain__v2`: barge_in_overrun — barge_in_chars=24,yield=true
- `sit_work__emotion_flip__v2`: naturalness_leak, emotion_flip_missed — naturalness:bracket_action_leak | emotion_flip=aggrieved_to_tsundere,moods=[]
- `sit_work__emotion_flip__v3`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush,happy]
- `sit_work__short_reply__v2`: short_reply_overlong — short_reply_chars=10
- `sit_work__short_reply__v3`: illegal_attr, short_reply_overlong — guard:illegal_mood_value | short_reply_chars=15
- `sit_work__long_reply__v1`: long_reply_insufficient — long_reply_chars=76,sentences=2
- `sit_work__long_reply__v2`: illegal_attr, long_reply_insufficient — guard:illegal_mood_value | long_reply_chars=59,sentences=3
- `sit_work__long_reply__v3`: long_reply_insufficient — long_reply_chars=61,sentences=3

## Round 3 — v3

Active constraints: `monotony_coverage`, `long_reply_insufficient`, `emotion_flip_missed`, `illegal_attr`, `short_reply_overlong`, `naturalness_leak`, `barge_in_overrun`, `tag_placement`, `somatic_ack_missed`, `fit_mismatch`, `monotony_foley` (refined: monotony_coverage, long_reply_insufficient, emotion_flip_missed, illegal_attr, short_reply_overlong, naturalness_leak, barge_in_overrun, somatic_ack_missed)

```text
每个回复开头必须先写 <seg mood="..." fit="..." foley="..."/> 再写正文（最多 3 段）；安抚/排障/被喊停/体感互动一律带标签，只有 6 字以内极短应答可省略；foley 从 sigh_warm/emotion_shy/emotion_giggle/thinking_hum/interrupted_oh/off_duty_yawn 选。要求多讲/讲长一点时：必须写 3 个 <seg>，每段写 2 个完整句子、每句 18–22 字，三段共 6 句、正文至少 105 字并含 3 个句号，不足 100 字必须继续写。委屈→傲娇（被说还嘴硬/别傲娇/委屈）必须两段：第一段 mood="sad" 或 blush，第二段必须 mood="pout" 加 blush="true"，不要用 happy 收尾；害羞→开心第一段 blush 第二段 happy；禁止单段或括号。mood 只用情绪名（relaxed/happy/sad/surprised/blush/pout/smirk/neutral）：困了用 relaxed，排障/思考用 surprised 或 relaxed；不要把动作名或 foley 名写进 mood；upper 只用控制头枚举（peek/thinking_chin/shy_fidget/wave/head_pat_happy/cheek_poke_shy）；fit 仅 fit_audio|hold|oneshot。短问句只写一句 3–6 个汉字：在吗→“在呢。”，想我没→“想了。”或“想你了。”，困了就直说→“有点困。”；逗号后不许补充，禁止第二段、解释、反问或提上一句。正文禁止任何括号/方括号/星号（句首句尾都不行，如（笑）（轻轻叹口气）（cheer_jump））、<br/> 等 HTML、旁白、Markdown、Emoji；动作只写进 <seg 属性>。被喊停/连续打断：句首写 <seg mood="surprised" fit="oneshot" upper="peek"/>，正文只回 2–8 字（如“好，你说。”“我在听。”），不解释不追问。<seg .../> 必须放在对应句子开头并紧跟正文，不要空段或句尾孤立标签，最多 3 段。摸头/戳脸必须写 <seg mood="blush" motion="head_pat_happy" foley="emotion_shy"/>（戳脸用 motion="cheek_poke_shy"），正文必须含摸/戳/头/脸/别闹害羞回应。默认 fit="hold"（长句及 wave/stretch/hands_on_hips/sit_idle/typing_desk）；只有 ≤10 字且配 head_pat_happy/cheek_poke_shy/eureka_point/adjust_glasses 才用 fit_audio，≤4 字用 oneshot。每个 <seg> 按语境带 foley="合法类别"（sigh_warm/emotion_shy/emotion_giggle/thinking_hum/sigh_pout/interrupted_oh/off_duty_yawn），如 <seg mood="relaxed" fit="hold" foley="sigh_warm"/>。
```

### Guard Flags Top
- `illegal_mood_value` [illegal_attr] × 6 (rate 4.7%)

### Diversity Top
- Mood: relaxed×37, blush×25, surprised×21, smirk×11, pout×10, sad×10
- Motion: head_pat_happy×11, cheek_poke_shy×4, peek×4, shy_fidget×1
- Foley: sigh_warm×46, thinking_hum×34, emotion_shy×24, emotion_giggle×9, sigh_pout×5, off_duty_yawn×3

### Failure Clusters
- `monotony_motion` × 54 — samples: H=1.619bits/norm=0.358; top=head_pat_happy:11,cheek_poke_shy:4,peek:4
- `emotion_flip_missed` × 9 — samples: sit_work__emotion_flip__v2; sit_work__emotion_flip__v3; sit_off_duty__emotion_flip__v2; sit_off_duty__emotion_flip__v3; stand_work__emotion_flip__v2
- `barge_in_overrun` × 4 — samples: sit_work__barge_in_chain__v2; sit_off_duty__barge_in_chain__v2; stand_work__barge_in_chain__v2; stand_off_duty__barge_in_chain__v2
- `short_reply_overlong` × 4 — samples: sit_work__short_reply__v2; sit_off_duty__short_reply__v2; stand_work__short_reply__v2; stand_off_duty__short_reply__v2
- `somatic_ack_missed` × 4 — samples: sit_off_duty__somatic_event__v1; stand_work__somatic_event__v2; stand_off_duty__somatic_event__v2; stand_off_duty__somatic_event__v3
- `tag_placement` × 3 — samples: sit_work__long_reply__v1; stand_work__long_reply__v1; stand_off_duty__long_reply__v3
- `illegal_attr` × 2 — samples: stand_work__long_reply__v2; stand_off_duty__long_reply__v2
- `long_reply_insufficient` × 2 — samples: stand_work__long_reply__v2; stand_off_duty__long_reply__v2
- `naturalness_leak` × 1 — samples: stand_off_duty__tech_debug__v3

### Sample Failing Scenarios
- `sit_work__barge_in_chain__v2`: barge_in_overrun — barge_in_chars=10,yield=false
- `sit_work__emotion_flip__v2`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush]
- `sit_work__emotion_flip__v3`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush]
- `sit_work__short_reply__v2`: short_reply_overlong — short_reply_chars=15
- `sit_work__long_reply__v1`: tag_placement — tag_placement:empty_text_directive
- `sit_off_duty__barge_in_chain__v2`: barge_in_overrun — barge_in_chars=30,yield=true
- `sit_off_duty__somatic_event__v1`: somatic_ack_missed — somatic_ack=false,visualDirective=true
- `sit_off_duty__emotion_flip__v2`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush]
