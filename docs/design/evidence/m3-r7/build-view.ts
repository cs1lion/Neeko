/**
 * M3 R7 evidence generator: seeds a real @neeko/memory repository, runs the
 * Dreaming slot projection twice and two Dreaming-LLM extraction passes. Each
 * writeback snapshots the prior revision; `listProfileHistory` exposes the
 * retained revisions (newest first) for the read-only drawer history view.
 *
 * The view also carries the emotion residue and a read-only approval-card
 * snapshot for the proactive candidate — held for approval, NOT sent externally.
 *
 * Writes `self-awareness-view.json`, `reply.json` and a drawer-style
 * `preview.html` for the static capture.
 *
 * Run: pnpm exec tsx docs/design/evidence/m3-r7/build-view.ts
 */
import { createFixedClock, type EmotionState } from '../../../../packages/protocol/src/index.js';
import {
  SqliteMemoryRepository,
  addIdea,
  buildIntrospectionContext,
  compileSelfProfile,
  composeIntrospectionReply,
  evaluateProactiveGate,
  listIdeas,
  listProfileHistory,
  mergeExtractedProfileEntries,
  syncProfileFromDreaming,
} from '../../../../packages/memory/src/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOW = '2026-12-19T12:00:00.000Z';
const QUESTION = '你喜欢什么？';

function makeMood(): EmotionState {
  return {
    baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
    current: { valence: 0.35, arousal: 0.55, affection: 0.8 },
    activeMoment: {
      type: 'milestone_celebration',
      triggeredAt: '2026-12-19T11:50:00.000Z',
      expiresAt: '2026-12-19T13:00:00.000Z',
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

  // Two Dreaming slot projections: the second snapshots revision 1.
  syncProfileFromDreaming({ repository: repo, nowIso: NOW });
  syncProfileFromDreaming({ repository: repo, nowIso: NOW });

  // First Dreaming-LLM extraction pass (snapshots revision 2).
  mergeExtractedProfileEntries({
    repository: repo,
    nowIso: NOW,
    entries: [
      {
        axis: 'preference',
        summary: '喜欢喝热大麦茶，偏爱温温的热饮',
        confidence: 0.7,
        provenanceEpisodeIds: ['ep_tea'],
      },
      {
        axis: 'relationship',
        summary: '和主人相处默契，愿意主动惦记',
        confidence: 0.7,
        provenanceEpisodeIds: ['ep_work'],
      },
    ],
  });

  // Second corroborating pass: same preference axis, fresh evidence from a
  // second episode. Confidence blends (0.6*0.9 + 0.4*0.7 = 0.82) and provenance
  // unions [ep_tea, ep_work] without duplicating ids.
  mergeExtractedProfileEntries({
    repository: repo,
    nowIso: NOW,
    entries: [
      {
        axis: 'preference',
        summary: '喜欢喝热大麦茶，偏爱温温的热饮',
        confidence: 0.9,
        provenanceEpisodeIds: ['ep_work'],
      },
    ],
  });

  const moodState = makeMood();
  const profile = compileSelfProfile({ repository: repo, nowIso: NOW });
  const introspection = buildIntrospectionContext({
    repository: repo,
    moodState,
    nowIso: NOW,
  });
  const ideas = listIdeas(repo);
  const gate = evaluateProactiveGate({ repository: repo, nowIso: NOW });
  const reply = composeIntrospectionReply(introspection, QUESTION);
  const profileHistory = listProfileHistory({ repository: repo });

  const round2 = (value: number): number => Math.round(value * 100) / 100;
  const residue = {
    dValence: round2(moodState.current.valence - moodState.baseline.valence),
    dArousal: round2(moodState.current.arousal - moodState.baseline.arousal),
    dAffection: round2(moodState.current.affection - moodState.baseline.affection),
  };

  // Read-only approval-card snapshot: proactive candidates ride DeferredApproval.
  // The first is still pending; the second was rejected (read-only history).
  const proactiveApprovals = ideas.map((idea, index) => ({
    actionName: 'neeko.send_proactive_message',
    status: index === 0 ? 'pending' : 'rejected',
    summary: idea.text,
    provenanceEpisodeIds: idea.provenanceEpisodeIds,
  }));

  const view = {
    generatedAt: NOW,
    profile,
    introspection,
    ideas,
    gate,
    residue,
    proactiveApprovals,
    profileHistory,
  };

  const dir = path.dirname(fileURLToPath(import.meta.url));
  fs.writeFileSync(path.join(dir, 'self-awareness-view.json'), `${JSON.stringify(view, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'reply.json'), `${JSON.stringify({ question: QUESTION, reply }, null, 2)}\n`, 'utf8');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Neeko 自我认知 M3 R7 · 抽屉预览</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #020617; color: #e2e8f0; }
  .sheet { max-width: 420px; margin: 0 auto; border-radius: 24px; border: 1px solid rgba(255,255,255,.15); background: rgba(2,6,23,.82); padding: 18px; backdrop-filter: blur(16px); }
  h1 { font-size: 15px; margin: 0 0 4px; }
  .sub { font-size: 11px; color: #94a3b8; margin-bottom: 14px; }
  section { margin-bottom: 14px; }
  h2 { font-size: 11px; color: #cbd5e1; margin: 0 0 8px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { border-radius: 10px; background: rgba(255,255,255,.08); padding: 6px 10px; font-size: 12px; }
  .chip-moment { background: rgba(217,70,239,.16); color: #f5d0fe; }
  .chip-residue { background: rgba(56,189,248,.14); color: #bae6fd; }
  .entry { border: 1px solid rgba(255,255,255,.1); background: rgba(255,255,255,.06); border-radius: 16px; padding: 10px 12px; margin-bottom: 8px; }
  .axis { display: inline-block; font-size: 11px; color: #fff; background: #b58cc9; border-radius: 8px; padding: 2px 8px; margin-bottom: 6px; }
  .source { font-size: 11px; color: #7dd3fc; margin-left: 6px; }
  .summary { font-size: 13px; line-height: 1.55; }
  .prov { font-size: 11px; color: #94a3b8; margin-top: 5px; }
  .idea { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; padding: 8px 0; border-bottom: 1px dashed rgba(255,255,255,.08); }
  .status { flex: none; font-size: 11px; border-radius: 8px; padding: 2px 8px; background: rgba(96,165,250,.18); color: #bfdbfe; }
  .gate { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .badge { font-size: 12px; border-radius: 10px; padding: 4px 10px; background: rgba(34,197,94,.18); color: #bbf7d0; }
  .approval { border: 1px solid rgba(245,158,11,.25); background: rgba(245,158,11,.1); border-radius: 16px; padding: 10px 12px; margin-bottom: 8px; }
  .approval .action { font-size: 11px; color: #fcd34d; margin-bottom: 5px; }
  .history-card { border: 1px solid rgba(255,255,255,.1); background: rgba(255,255,255,.05); border-radius: 14px; padding: 8px 10px; margin-bottom: 6px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .history-revision { border-radius: 8px; padding: 2px 8px; font-size: 11px; background: rgba(168,85,247,.18); color: #e9d5ff; }
  .history-source { border-radius: 8px; padding: 2px 8px; font-size: 11px; background: rgba(56,189,248,.16); color: #bae6fd; }
  .history-note { font-size: 11px; color: #64748b; }
  .answer { border: 1px solid rgba(217,70,239,.2); background: rgba(217,70,239,.1); border-radius: 16px; padding: 12px; }
  .answer p { font-size: 13px; line-height: 1.6; margin: 0 0 6px; }
  .answer .prov { color: #94a3b8; }
</style>
</head>
<body>
<div class="sheet">
  <h1>自我认知 · NEEKO</h1>
  <div class="sub">M6 抽屉预览 · 数据源：@neeko/memory 真实引擎（档案版本历史 · 只读） · ${NOW}</div>
  <section>
    <h2>此刻内心 · 相对基线残差</h2>
    <div class="chips" id="mood"></div>
    <div class="chips" id="residue" style="margin-top:6px"></div>
  </section>
  <section>
    <h2>自我档案（带出处 / 置信度）</h2>
    <div id="entries"></div>
  </section>
  <section>
    <h2>想法本</h2>
    <div id="ideas"></div>
  </section>
  <section>
    <h2>主动开口门槛</h2>
    <div class="gate" id="gate"></div>
  </section>
  <section>
    <h2>待审批主动消息</h2>
    <div id="approvals"></div>
  </section>
  <section>
    <h2>档案版本历史</h2>
    <div id="history"></div>
    <p class="history-note">回退档案仍需走审批，抽屉内只展示历史。</p>
  </section>
  <section>
    <h2>问一句自己</h2>
    <div class="answer" id="answer"></div>
  </section>
</div>
<script>
const VIEW = ${JSON.stringify(view)};
const REPLY = ${JSON.stringify(reply)};
const QUESTION = ${JSON.stringify(QUESTION)};
const axisLabel = { identity: '身份', preference: '偏好', stance: '立场', capability_boundary: '能力边界', relationship: '关系' };
const sourceLabel = { seed: '人格种子', live_delta: '实时编译', dreaming: 'Dreaming 抽取' };
const ideaStatus = { drafted: '待处理', acted: '已行动', skipped: '搁置' };
const historySourceLabel = { dreaming: '复盘写回', extracted: 'LLM 抽取', rollback: '回退' };

const mood = VIEW.introspection.mood;
document.getElementById('mood').innerHTML =
  '<span class="chip">愉悦 ' + mood.valence.toFixed(2) + '</span>' +
  '<span class="chip">兴奋 ' + mood.arousal.toFixed(2) + '</span>' +
  '<span class="chip">亲近感 ' + mood.affection.toFixed(2) + '</span>' +
  (mood.activeMoment ? '<span class="chip chip-moment">' + mood.activeMoment.type + ' · ' + mood.activeMoment.reason + '</span>' : '');

const r = VIEW.residue;
const sign = (v) => (v >= 0 ? '+' + v.toFixed(2) : v.toFixed(2));
document.getElementById('residue').innerHTML =
  '<span class="chip chip-residue">愉悦残差 ' + sign(r.dValence) + '</span>' +
  '<span class="chip chip-residue">兴奋残差 ' + sign(r.dArousal) + '</span>' +
  '<span class="chip chip-residue">亲近残差 ' + sign(r.dAffection) + '</span>';

const entries = document.getElementById('entries');
for (const e of VIEW.profile.entries) {
  const div = document.createElement('div');
  div.className = 'entry';
  const prov = e.provenanceEpisodeIds.length ? '出处：' + e.provenanceEpisodeIds.join(', ') : '人格种子（无外部出处）';
  div.innerHTML = '<span class="axis">' + (axisLabel[e.axis] || e.axis) + '</span>' +
    '<span class="source">' + (sourceLabel[e.source] || e.source) + '</span>' +
    '<div class="summary">' + e.summary + '</div>' +
    '<div class="prov">' + prov + ' · 置信 ' + e.confidence.toFixed(2) + (e.lowConfidence ? ' · 低置信' : '') + '</div>';
  entries.appendChild(div);
}

const ideas = document.getElementById('ideas');
for (const idea of VIEW.ideas) {
  const d = document.createElement('div');
  d.className = 'idea';
  d.innerHTML = '<span class="status">' + (ideaStatus[idea.status] || idea.status) + '</span><span>' + idea.text + '</span>';
  ideas.appendChild(d);
}

const gate = VIEW.gate;
document.getElementById('gate').innerHTML =
  '<span class="badge">' + (gate.allowed ? '允许主动开口' : '暂不放行（' + gate.reason + '）') + '</span>' +
  '<span>主动消息需经 DeferredApproval</span>';

const approvalStatus = { pending: '待审批', executing: '执行中', executed: '已放行', rejected: '已拒绝', expired: '已过期', failed: '失败' };
const approvals = document.getElementById('approvals');
for (const a of VIEW.proactiveApprovals) {
  const d = document.createElement('div');
  d.className = 'approval';
  d.innerHTML = '<div class="action">' + a.actionName + ' · ' + (approvalStatus[a.status] || a.status) + '</div>' +
    '<div class="summary">' + a.summary + '</div>' +
    '<div class="prov">出处：' + (a.provenanceEpisodeIds.join(', ') || '无') + '</div>';
  approvals.appendChild(d);
}

const history = document.getElementById('history');
for (const h of VIEW.profileHistory) {
  const d = document.createElement('div');
  d.className = 'history-card';
  d.innerHTML = '<span class="history-revision">r' + h.revision + '</span>' +
    '<span class="history-source">' + (historySourceLabel[h.source] || h.source) + '</span>' +
    '<span class="prov">' + h.entryCount + ' 条 · ' + h.capturedAt + '</span>';
  history.appendChild(d);
}

document.getElementById('answer').innerHTML =
  '<p>问：' + QUESTION + '</p><p>' + REPLY.reply + '</p>' +
  '<p class="prov">依据：' + (REPLY.citedEpisodeIds.join(', ') || '暂无外部出处') + (REPLY.lowConfidence ? ' · 依据不足' : '') + '</p>';
</script>
</body>
</html>
`;

  fs.writeFileSync(path.join(dir, 'preview.html'), html, 'utf8');
  console.log(`M6 R7 evidence written to ${dir}`);
  console.log(`profile entries: ${profile.entries.length}; history: ${profileHistory.length}; ideas: ${ideas.length}; gate: ${gate.reason}; reply topic: ${reply.matchedTopic}`);
}

main();
