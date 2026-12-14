# Voice Live Stress & Prompt Evolution Report

- Generated: 2026-12-14T13:11:21.992Z
- Model: `spark-x2.6-4b` @ `maas-api.cn-huabei-1.xf-yun.com`
- Scenarios: 21 (4 body states × 7 dialogue types × 3 variants)
- Chunking: random 1–3 chars + single-char + 3-char schedules per output
- TTS rate error factors: 0.65x–1.45x
- Winner: round 1 (tag_leak, naturalness_leak, illegal_attr, fit_mismatch, short_reply_overlong, long_reply_insufficient, somatic_ack_missed, emotion_flip_missed, barge_in_overrun, monotony_coverage, monotony_foley)

## Metrics Table

| Metric | R1 v1 |
|---|---|
| Overlay chars | 1224 |
| Prompt chars avg | 6174 |
| Static prefix chars/hash | 4640/a94df37ed90d2992 |
| Raw tag leak-free rate | 100.0% |
| Parser chunk parity | 100.0% |
| Prod parser parity | 100.0% |
| Directive segments | 22 |
| Illegal attr segment rate | 13.6% |
| Mutex intercept segment rate | 0.0% |
| Guard flagged segment rate | 13.6% |
| fit_audio segments | 0 |
| fit_audio raw stretch OOB rate | 0.0% (0/0) |
| Applied time-warp OOB rate | 0.0% |
| Mood entropy (bits / norm) | 1.813 / 0.453 (distinct 4) |
| Motion entropy (bits / norm) | 1.792 / 0.396 (distinct 4) |
| Foley entropy (bits / norm) | 1.846 / 0.452 (distinct 4) |
| Directive coverage | 66.7% |
| Foley usage rate | 28.6% |
| Naturalness judge pass | 95.2% |
| Scenario rubric pass | 52.4% |
| Failed scenarios | 10/21 |
| p50 / p95 start drift (ms) | 0 / 9 |
| p95 end overflow (ms) | 7 |
| Barge-in clean cancel | 100.0% |
| Poke reaction observed | 100.0% |
| TTFT p50 / p95 (ms) | 1105.64 / 1675.44 |
| Latency p50 / p95 (ms) | 1789.12 / 2489.84 |
| LLM errors | 0 |

## Round 1 — v1

Active constraints: `tag_leak`, `naturalness_leak`, `illegal_attr`, `fit_mismatch`, `short_reply_overlong`, `long_reply_insufficient`, `somatic_ack_missed`, `emotion_flip_missed`, `barge_in_overrun`, `monotony_coverage`, `monotony_foley`

```text
正文禁出现 < > 或 <tool_call> 等工具 XML；编排标签只写句首自闭合 <seg 属性="值"/>，值用英文直引号。正文只写纯口语：任何位置禁止括号/方括号/星号动作描写（如（语气…）（轻轻…）（cheer_jump））、旁白、Markdown、Emoji。属性只用枚举值：mood 仅 blush/relaxed/happy/pout/smirk/sad/surprised/neutral 等情绪（不能写动作名）；动作写 motion/upper（无 nod）；fit 仅 fit_audio|hold|oneshot；eye 仅 star_eyes/dark_eyes/spiral_eyes。默认 fit="hold"（长句及 wave/stretch/hands_on_hips/sit_idle/typing_desk）；仅正文≤10字且配 head_pat_happy/cheek_poke_shy/eureka_point/adjust_glasses 时用 fit_audio，≤4字用 oneshot。主人只问短问句（在吗/想我没/困了就直说？）时忽略上方1–2句要求：正文只回 2–6 个字（如“在呢”“有点困”），禁止第二句、解释或反问。主人说“多讲几句/讲长一点/详细说说”时优先于上方精简要求：写满 3 个 <seg>，每段 30–38 个汉字，总正文 90–115 字、至少 3 句。摸头/戳脸时写 <seg mood="blush" motion="head_pat_happy" fit="hold" foley="emotion_shy"/>哎呀别摸啦……（戳脸用 motion="cheek_poke_shy"），正文必须带摸/戳/头/脸等害羞回应。情绪急转必须写两段各跟正文的 <seg>：害羞→开心用 mood="blush"→mood="happy"；委屈→傲娇用 mood="sad"→mood="pout"（可加 blush="true"）；禁止用括号描写代替标签。被连续打断或喊停时立刻收住，只回 2–10 个字（如“好，你说。”“我在听。”），可配句首 <seg mood="surprised" fit="oneshot" upper="peek"/>，不要解释或继续旧话题。除≤6字极短应答外，每个回复都必须以 1–3 个句首 <seg 属性="值"/> 开头再写正文（如 <seg mood="relaxed" fit="hold"/>正文）；安抚/排障/被喊停也要带标签。每个 <seg> 尽量按语境带 foley="合法类别"（放松 sigh_warm/害羞 emotion_shy/笑 emotion_giggle/思考 thinking_hum/叹气 sigh_pout/被打断 interrupted_oh/困 off_duty_yawn 等），不要写进 fit。
```

### Guard Flags Top
- `illegal_mood_value` [illegal_attr] × 3 (rate 13.6%)

### Diversity Top
- Mood: relaxed×8, blush×6, happy×3, smirk×2
- Motion: cheek_poke_shy×3, head_pat_happy×1, shy_fidget×1, wave×1
- Foley: sigh_warm×4, emotion_shy×3, thinking_hum×2, emotion_giggle×1

### Failure Clusters
- `monotony_motion` × 13 — samples: H=1.792bits/norm=0.396; top=cheek_poke_shy:3,head_pat_happy:1,shy_fidget:1
- `monotony_coverage` × 7 — samples: coverage=0.67
- `long_reply_insufficient` × 3 — samples: sit_work__long_reply__v1; sit_work__long_reply__v2; sit_work__long_reply__v3
- `emotion_flip_missed` × 2 — samples: sit_work__emotion_flip__v2; sit_work__emotion_flip__v3
- `illegal_attr` × 2 — samples: sit_work__tech_debug__v3; sit_work__short_reply__v3
- `short_reply_overlong` × 2 — samples: sit_work__short_reply__v2; sit_work__short_reply__v3
- `barge_in_overrun` × 1 — samples: sit_work__barge_in_chain__v1
- `naturalness_leak` × 1 — samples: sit_work__somatic_event__v2

### Sample Failing Scenarios
- `sit_work__barge_in_chain__v1`: barge_in_overrun — barge_in_chars=25,yield=true
- `sit_work__tech_debug__v3`: illegal_attr — guard:illegal_mood_value
- `sit_work__somatic_event__v2`: naturalness_leak — naturalness:bracket_action_leak
- `sit_work__emotion_flip__v2`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush]
- `sit_work__emotion_flip__v3`: emotion_flip_missed — emotion_flip=aggrieved_to_tsundere,moods=[blush]
- `sit_work__short_reply__v2`: short_reply_overlong — short_reply_chars=24
- `sit_work__short_reply__v3`: illegal_attr, short_reply_overlong — guard:illegal_mood_value | short_reply_chars=12
- `sit_work__long_reply__v1`: long_reply_insufficient — long_reply_chars=75,sentences=3
