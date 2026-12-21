/**
 * R11 evidence generator: seeds a real @neeko/memory repository (in-memory
 * SQLite), compiles the grounded profile, introspection context, idea book,
 * residue, gate status and bounded revision history through the actual engine,
 * and attaches two read-only proactive-approval cards (pending + executed) that
 * mirror what `GET /internal/self-awareness` exposes after the R11 DeferredApproval
 * gate landed. Offline, zero LLM; mirrors `getSelfAwarenessView` shape.
 *
 * Writes `self-awareness-view.json` and `preview.html` for the static capture.
 *
 * Run: pnpm exec tsx docs/design/evidence/self-r11/build-view.ts
 */
import { createFixedClock, type EmotionState } from '../../../../packages/protocol/src/index.js';
import {
  SqliteMemoryRepository,
  addIdea,
  buildIntrospectionContext,
  compileSelfProfile,
  computeMoodResidue,
  evaluateProactiveGate,
  getProactiveGateStatus,
  groupSelfProfileEntriesByAxis,
  listIdeas,
  listProfileHistory,
  snapshotSelfProfile,
} from '../../../../packages/memory/src/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOW = '2026-12-21T04:00:00.000Z'; // Shanghai 12:00, outside quiet hours
const TIMEZONE = 'Asia/Shanghai';

function makeMood(): EmotionState {
  return {
    baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
    current: { valence: 0.35, arousal: 0.55, affection: 0.8 },
    activeMoment: {
      type: 'milestone_celebration',
      triggeredAt: '2026-12-21T03:50:00.000Z',
      expiresAt: '2026-12-21T05:00:00.000Z',
      intensity: 0.7,
      reason: 'R11 审批门禁落地',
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
    id: 'idea_r11_1',
    origin: 'curiosity',
    text: '想问问主人阁楼新抽屉要不要先截个图看看',
    moodHint: '好奇',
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

  // Two snapshots to populate the bounded read-only revision history.
  snapshotSelfProfile({ repository: repo, nowIso: NOW, source: 'mindmem_snapshot' });
  repo.upsertMentalStateSlot({
    slotKey: 'user.preference_life',
    summaryText: '偏好瓷白奶油玻璃交互',
    epistemicKind: 'observation',
    confidence: 0.92,
    provenanceEpisodeIds: ['ep_tea'],
    updatedAt: '2026-12-21T03:30:00.000Z',
    items: [
      {
        text: '偏好瓷白奶油玻璃交互',
        epistemicKind: 'observation',
        confidence: 0.92,
        episodeIds: ['ep_tea'],
        updatedAt: '2026-12-21T03:30:00.000Z',
      },
    ],
  });
  snapshotSelfProfile({ repository: repo, nowIso: '2026-12-21T03:30:00.000Z', source: 'dreaming' });

  const moodState = makeMood();
  const profile = compileSelfProfile({ repository: repo, nowIso: NOW });
  const introspection = buildIntrospectionContext({
    repository: repo,
    moodState,
    nowIso: NOW,
  });
  const ideas = listIdeas(repo);
  const gate = evaluateProactiveGate({ repository: repo, nowIso: NOW, timezone: TIMEZONE });
  const gateStatus = getProactiveGateStatus({ repository: repo, nowIso: NOW, timezone: TIMEZONE });
  const residue = computeMoodResidue(moodState);
  const profileHistory = listProfileHistory({ repository: repo });

  // Read-only approval-card snapshot. The pending card has NOT been released
  // externally; the executed card was released only after owner approval.
  const proactiveApprovals = [
    {
      id: 'appr_r11_pending_1',
      status: 'pending',
      summary: '想问问主人阁楼新抽屉要不要先截个图看看',
      target: 'proactive:idea_r11_1',
      requestedAt: '2026-12-21T03:40:00.000Z',
      provenanceEpisodeIds: ['ep_work'],
    },
    {
      id: 'appr_r11_executed_1',
      status: 'executed',
      summary: '提醒主人今天该整理 Charakuru 素材了',
      target: 'proactive:idea_r11_done_1',
      requestedAt: '2026-12-21T02:00:00.000Z',
      provenanceEpisodeIds: [],
    },
  ];

  const view = {
    generatedAt: NOW,
    profile,
    entriesByAxis: groupSelfProfileEntriesByAxis(profile.entries),
    introspection,
    residue,
    ideas,
    gate,
    gateStatus,
    profileHistory,
    proactiveApprovals,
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
<title>Neeko 自我认知 R11 · 审批门禁预览</title>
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
  .idea { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; padding: 8px 0; border-bottom: 1px dashed #eee; }
  .status { flex: none; font-size: 11px; border-radius: 8px; padding: 2px 8px; background: #eef3ff; color: #4a6bb5; }
  .gate { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .badge { font-size: 12px; border-radius: 10px; padding: 4px 10px; }
  .allowed { background: #e8f6ec; color: #2f8f4e; }
  .approval { border: 1px solid #f0d9b5; background: #fdf6ea; border-radius: 12px; padding: 10px 12px; margin-bottom: 8px; }
  .approval .meta { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 5px; }
  .pill-pending { background: #eef3ff; color: #4a6bb5; border-radius: 8px; padding: 2px 8px; }
  .pill-executed { background: #e8f6ec; color: #2f8f4e; border-radius: 8px; padding: 2px 8px; }
  .history-card { border: 1px solid #eee2f0; border-radius: 10px; padding: 8px 10px; margin-bottom: 6px; display: flex; gap: 8px; align-items: center; font-size: 12px; }
  .history-rev { background: #f3ecf6; color: #6d5578; border-radius: 8px; padding: 2px 8px; }
</style>
</head>
<body>
<div class="panel">
  <h1>Neeko · 自我认知 R11</h1>
  <div class="sub">主动候选 DeferredApproval 门禁 · 数据源：@neeko/memory 真实引擎 · ${NOW}</div>
  <section>
    <h2>自我档案（带出处）</h2>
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
    <h2>主动开口 · 待审批（只读）</h2>
    <div id="approvals"></div>
  </section>
  <section>
    <h2>档案版本历史（只读）</h2>
    <div id="history"></div>
  </section>
</div>
<script>
const VIEW = ${JSON.stringify(view)};
const axisLabel = { identity: '身份', preference: '偏好', stance: '立场', capability_boundary: '能力边界', relationship: '关系' };
const ideaStatus = { drafted: '待处理', acted: '已行动', skipped: '搁置' };
const approvalLabel = { pending: '待审批', executing: '审批执行中', executed: '已按审批发送', rejected: '已驳回', expired: '已过期', failed: '执行失败' };

const entries = document.getElementById('entries');
for (const e of VIEW.profile.entries) {
  const div = document.createElement('div');
  div.className = 'entry';
  const prov = e.provenanceEpisodeIds.length ? '出处：' + e.provenanceEpisodeIds.join(', ') : '人格种子（无外部出处）';
  div.innerHTML = '<span class="axis">' + (axisLabel[e.axis] || e.axis) + '</span>' +
    '<div class="summary">' + e.summary + '</div>' +
    '<div class="prov">' + prov + '</div>';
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
const badge = document.createElement('span');
badge.className = 'badge ' + (gate.allowed ? 'allowed' : 'denied');
badge.textContent = gate.allowed ? '允许主动开口' : '暂不放行（' + gate.reason + '）';
document.getElementById('gate').appendChild(badge);

const approvals = document.getElementById('approvals');
for (const a of VIEW.proactiveApprovals) {
  const d = document.createElement('div');
  d.className = 'approval';
  const pill = a.status === 'executed' ? 'pill-executed' : 'pill-pending';
  d.innerHTML = '<div class="meta"><span class="' + pill + '">' + (approvalLabel[a.status] || a.status) + '</span>' +
    '<span class="prov">' + a.requestedAt.slice(0, 16).replace('T', ' ') + '</span></div>' +
    '<div class="summary">' + a.summary + '</div>' +
    '<div class="prov">出处：' + (a.provenanceEpisodeIds.join(', ') || '无') + (a.status === 'pending' ? ' · 审批通过前不会外发' : ' · 仅状态记录') + '</div>';
  approvals.appendChild(d);
}

const history = document.getElementById('history');
for (const h of VIEW.profileHistory) {
  const d = document.createElement('div');
  d.className = 'history-card';
  d.innerHTML = '<span class="history-rev">r' + h.revision + '</span><span>' + h.source + '</span><span class="prov">' + h.entryCount + ' 条 · ' + h.capturedAt.slice(0, 16).replace('T', ' ') + '</span>';
  history.appendChild(d);
}
</script>
</body>
</html>
`;

  fs.writeFileSync(path.join(dir, 'preview.html'), html, 'utf8');
  console.log(`R11 evidence written to ${dir}`);
  console.log(
    `profile entries: ${profile.entries.length}; ideas: ${ideas.length}; history: ${profileHistory.length}; approvals: ${proactiveApprovals.length}; gate: ${gate.reason}`,
  );
}

main();
