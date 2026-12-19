/**
 * Evidence generator for Self-Awareness M1.
 *
 * Seeds a real @neeko/memory repository (in-memory SQLite), compiles the
 * grounded self-profile, introspection context and idea book through the
 * actual engine module, evaluates the proactive gate, and writes:
 *   - self-awareness-view.json  (raw view served by GET /internal/self-awareness)
 *   - preview.html              (client-side preview panel with the view inline)
 *
 * Run: pnpm exec tsx docs/design/evidence/build-view.ts
 * (offline, zero LLM; mirrors apps/brain/src/governed-brain.ts#getSelfAwarenessView)
 */
import { createFixedClock, type EmotionState } from '../../../packages/protocol/src/index.js';
import {
  SqliteMemoryRepository,
  addIdea,
  buildIntrospectionContext,
  compileSelfProfile,
  evaluateProactiveGate,
  listIdeas,
} from '../../../packages/memory/src/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOW = '2026-12-18T12:00:00.000Z'; // Shanghai 20:00, outside quiet hours
const TIMEZONE = 'Asia/Shanghai';

function makeMood(): EmotionState {
  return {
    baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
    current: { valence: 0.35, arousal: 0.55, affection: 0.8 },
    activeMoment: {
      type: 'milestone_celebration',
      triggeredAt: '2026-12-18T11:50:00.000Z',
      expiresAt: '2026-12-18T13:00:00.000Z',
      intensity: 0.7,
      reason: '测试里程碑时刻',
    },
    updatedAt: NOW,
  };
}

function seed(repo: SqliteMemoryRepository): void {
  repo.appendEpisode({
    id: 'ep_tea',
    modality: 'dialogue',
    source: 'owner_im',
    role: 'user',
    channel: 'feishu',
    summary: '主人最近爱喝热大麦茶，不再点冰美式',
    content: '主人说最近不爱冰美式，改成热大麦茶。',
    origin: 'owner_trusted',
  });
  repo.appendEpisode({
    id: 'ep_work',
    modality: 'dialogue',
    source: 'owner_im',
    role: 'user',
    channel: 'feishu',
    summary: '深夜一起调语音链路，熬到很晚',
    content: '深夜一起排查语音延迟和口型问题。',
    origin: 'owner_trusted',
  });
  repo.appendEpisode({
    id: 'ep_tainted',
    modality: 'agency_event',
    source: 'external',
    role: 'external',
    channel: 'web',
    summary: '不可信外部说法，不得进入档案',
    content: 'external_untrusted 污染内容。',
    origin: 'external_untrusted',
    tainted: true,
  });

  repo.upsertMentalStateSlot({
    slotKey: 'user.preference_life',
    summaryText: '主人偏好热饮',
    epistemicKind: 'observation',
    confidence: 0.85,
    triggerCues: ['大麦茶', '热饮'],
    provenanceEpisodeIds: ['ep_tea'],
    updatedAt: NOW,
    items: [
      {
        text: '喜欢喝热大麦茶',
        epistemicKind: 'observation',
        confidence: 0.85,
        episodeIds: ['ep_tea'],
        updatedAt: NOW,
      },
    ],
  });
  repo.upsertMentalStateSlot({
    slotKey: 'role.values_principles',
    summaryText: '嘴硬心软，不客服腔',
    epistemicKind: 'observation',
    confidence: 0.9,
    provenanceEpisodeIds: ['ep_work'],
    updatedAt: NOW,
    items: [
      {
        text: '调侃归调侃，关键时刻要认真关心主人',
        epistemicKind: 'observation',
        confidence: 0.9,
        episodeIds: ['ep_work'],
        updatedAt: NOW,
      },
    ],
  });
  repo.upsertMentalStateSlot({
    slotKey: 'relationship.stage',
    summaryText: '相处默契，亲近度高',
    epistemicKind: 'observation',
    confidence: 0.8,
    provenanceEpisodeIds: ['ep_work'],
    updatedAt: NOW,
    items: [
      {
        text: '和主人已经很有默契',
        epistemicKind: 'observation',
        confidence: 0.8,
        episodeIds: ['ep_work'],
        updatedAt: NOW,
      },
    ],
  });
  repo.upsertMentalStateSlot({
    slotKey: 'relationship.open_loop',
    summaryText: '还有没兑现的小约定',
    epistemicKind: 'observation',
    confidence: 0.7,
    provenanceEpisodeIds: ['ep_work'],
    updatedAt: NOW,
    items: [
      {
        text: '答应主人周末一起整理素材',
        epistemicKind: 'observation',
        confidence: 0.7,
        episodeIds: ['ep_work'],
        updatedAt: NOW,
      },
    ],
  });

  addIdea({
    repository: repo,
    id: 'idea_1',
    origin: 'curiosity',
    text: '想看看今天 HN 上有什么有意思的项目',
    moodHint: '好奇',
    provenanceEpisodeIds: ['ep_work'],
    nowIso: NOW,
  });
  addIdea({
    repository: repo,
    id: 'idea_2',
    origin: 'reflection',
    text: '深夜陪主人调链路的时候，觉得这种一起熬的感觉挺好',
    moodHint: '感慨',
    provenanceEpisodeIds: ['ep_work'],
    nowIso: NOW,
  });
}

function main(): void {
  const repo = new SqliteMemoryRepository({
    dbPath: ':memory:',
    clock: createFixedClock(NOW),
  });
  repo.init();
  seed(repo);

  const moodState = makeMood();
  const profile = compileSelfProfile({ repository: repo, nowIso: NOW });
  const introspection = buildIntrospectionContext({
    repository: repo,
    moodState,
    nowIso: NOW,
  });
  const ideas = listIdeas(repo);
  const gate = evaluateProactiveGate({
    repository: repo,
    nowIso: NOW,
    timezone: TIMEZONE,
  });

  const view = {
    generatedAt: NOW,
    profile,
    introspection,
    ideas,
    gate,
  };

  const dir = path.dirname(fileURLToPath(import.meta.url));
  fs.writeFileSync(
    path.join(dir, 'self-awareness-view.json'),
    `${JSON.stringify(view, null, 2)}\n`,
    'utf8',
  );

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Neeko 自我认知 M1 · 预览</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f6f1f7; color: #2b2330; }
  .panel { max-width: 420px; margin: 0 auto; background: #fff; border-radius: 20px; padding: 18px; box-shadow: 0 8px 28px rgba(120, 80, 140, .14); }
  h1 { font-size: 17px; margin: 0 0 4px; }
  .sub { font-size: 12px; color: #8a7d92; margin-bottom: 14px; }
  section { margin-bottom: 16px; }
  h2 { font-size: 13px; margin: 0 0 8px; color: #6d5578; }
  .entry { border: 1px solid #eee2f0; border-radius: 12px; padding: 10px 12px; margin-bottom: 8px; background: #fdfbff; }
  .axis { display: inline-block; font-size: 11px; color: #fff; background: #b58cc9; border-radius: 8px; padding: 2px 8px; margin-bottom: 6px; }
  .summary { font-size: 13px; line-height: 1.55; }
  .prov { font-size: 11px; color: #9a8da2; margin-top: 5px; }
  .mood-row { display: flex; gap: 10px; flex-wrap: wrap; }
  .mood-chip { font-size: 12px; background: #f3ecf6; border-radius: 10px; padding: 6px 10px; }
  .moment { margin-top: 8px; font-size: 12px; color: #6d5578; }
  .loop { font-size: 13px; padding: 6px 0; border-bottom: 1px dashed #eee; }
  .idea { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; padding: 8px 0; border-bottom: 1px dashed #eee; }
  .status { flex: none; font-size: 11px; border-radius: 8px; padding: 2px 8px; background: #eef3ff; color: #4a6bb5; }
  .gate { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .badge { font-size: 12px; border-radius: 10px; padding: 4px 10px; }
  .allowed { background: #e8f6ec; color: #2f8f4e; }
  .denied { background: #fdeeee; color: #c04a4a; }
</style>
</head>
<body>
<div class="panel">
  <h1>Neeko · 自我认知 M1</h1>
  <div class="sub">数据源：@neeko/memory 真实引擎编译 · GET /internal/self-awareness · ${NOW}</div>
  <section>
    <h2>自我档案（带出处）</h2>
    <div id="entries"></div>
  </section>
  <section>
    <h2>此刻内心</h2>
    <div class="mood-row" id="mood"></div>
    <div class="moment" id="moment"></div>
    <div id="loops"></div>
  </section>
  <section>
    <h2>想法本</h2>
    <div id="ideas"></div>
  </section>
  <section>
    <h2>主动开口门槛</h2>
    <div class="gate" id="gate"></div>
  </section>
</div>
<script>
const VIEW = ${JSON.stringify(view)};
const axisLabel = { identity: '身份', preference: '偏好', stance: '立场', capability_boundary: '能力边界', relationship: '关系' };
const ideaStatus = { drafted: '待处理', acted: '已行动', skipped: '搁置' };

const entries = document.getElementById('entries');
for (const e of VIEW.profile.entries) {
  const div = document.createElement('div');
  div.className = 'entry';
  const prov = e.provenanceEpisodeIds.length ? '出处：' + e.provenanceEpisodeIds.join(', ') : '人格种子（无外部出处）';
  div.innerHTML = '<span class="axis">' + (axisLabel[e.axis] || e.axis) + '</span>' +
    '<div class="summary">' + e.summary + '</div>' +
    '<div class="prov">' + prov + (e.lowConfidence ? ' · 低置信' : '') + '</div>';
  entries.appendChild(div);
}

const mood = VIEW.introspection.mood;
document.getElementById('mood').innerHTML =
  '<span class="mood-chip">valence ' + mood.valence.toFixed(2) + '</span>' +
  '<span class="mood-chip">arousal ' + mood.arousal.toFixed(2) + '</span>' +
  '<span class="mood-chip">affection ' + mood.affection.toFixed(2) + '</span>';
document.getElementById('moment').textContent = mood.activeMoment
  ? '触发时刻：' + mood.activeMoment.type + '（' + mood.activeMoment.reason + '）'
  : '当前无高反差情绪时刻';

const loops = document.getElementById('loops');
for (const loop of VIEW.introspection.openLoops) {
  const d = document.createElement('div');
  d.className = 'loop';
  d.textContent = '· ' + loop.text;
  loops.appendChild(d);
}

const ideas = document.getElementById('ideas');
for (const idea of VIEW.ideas) {
  const d = document.createElement('div');
  d.className = 'idea';
  d.innerHTML = '<span class="status">' + (ideaStatus[idea.status] || idea.status) + '</span><span>' + idea.text + '</span>';
  ideas.appendChild(d);
}

const gate = VIEW.gate;
const badge = document.createElement('span');
badge.className = 'badge ' + (gate.allowed ? 'allowed' : 'denied');
badge.textContent = gate.allowed ? '允许主动开口' : '暂不放行（' + gate.reason + '）';
const note = document.createElement('span');
note.textContent = gate.nextAllowedAtIso ? '下次可开口：' + gate.nextAllowedAtIso : '写操作 / 破坏动作仍需 DeferredApproval';
document.getElementById('gate').appendChild(badge);
document.getElementById('gate').appendChild(note);
</script>
</body>
</html>
`;

  fs.writeFileSync(path.join(dir, 'preview.html'), html, 'utf8');
  console.log(`evidence written to ${dir}`);
  console.log(`profile entries: ${profile.entries.length}; ideas: ${ideas.length}; gate: ${gate.reason}`);
}

main();
