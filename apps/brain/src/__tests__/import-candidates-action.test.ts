import crypto from 'node:crypto';
import fsSync from 'node:fs';
import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BuiltinActionRegistry } from '../actions.js';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { importCandidateArgumentsMatch } from '../import-candidates.js';

const FIXED_NOW = '2026-12-16T01:23:45.000Z';

function validCandidate(overrides: { id?: string; fact?: string } = {}) {
  const id = overrides.id ?? 'imp_test_0001';
  const fact = overrides.fact ?? '我喜欢周末早上喝一杯热咖啡再开始工作';
  return {
    id,
    fact,
    category: 'preference',
    provenance: 'external_import' as const,
    untrusted: true,
    tainted: true,
    evidence: {
      provider: 'claude' as const,
      conversationId: 'conv_test',
      messageId: 'msg_test_1',
      role: 'user' as const,
      quote: fact,
    },
    extractedAt: FIXED_NOW,
  };
}

function sha256Hex(filePath: string): string {
  return crypto.createHash('sha256').update(fsSync.readFileSync(filePath)).digest('hex');
}

describe('memory.import_candidates 审批动作安全边界', () => {
  let tmpDir: string;
  let brainStore: SqliteBrainStore;
  let registry: BuiltinActionRegistry;
  let candidateFile: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-import-act-'));
    const importsDir = path.join(tmpDir, 'imports');
    await fs.mkdir(importsDir, { recursive: true });
    candidateFile = path.join(importsDir, 'candidates.jsonl');

    brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock: createFixedClock(FIXED_NOW) });
    brainStore.init();
    acquireTestLease(brainStore);
    registry = new BuiltinActionRegistry({
      brainStore,
      allowedImportRoots: [tmpDir],
    });
  });

  afterEach(async () => {
    brainStore.close();
    await removeTreeRobust(tmpDir);
  });

  async function seedApproval(
    status: 'pending' | 'executing' | 'executed',
    approvalId: string,
    candidateCount: number,
    options: { frozenCandidateFile?: string; digest?: string | null } = {},
  ) {
    const frozenCandidateFile = options.frozenCandidateFile ?? candidateFile;
    const payload: Record<string, unknown> = { source: 'test_seed' };
    if (options.digest === undefined) {
      try {
        payload.candidateFileSha256 = sha256Hex(frozenCandidateFile);
      } catch {
        // 文件尚不存在（如路径穿越用例）：不写摘要，由执行侧按 fail-closed 处理。
      }
    } else if (options.digest !== null) {
      payload.candidateFileSha256 = options.digest;
    }
    brainStore.createApproval({
      id: approvalId,
      actionType: 'memory.import_candidates',
      target: path.basename(frozenCandidateFile),
      summary: '测试导入外部候选事实',
      riskLevel: 'medium',
      status,
      requestedAt: FIXED_NOW,
      actionInvocation: {
        actionName: 'memory.import_candidates',
        arguments: { candidateFile: frozenCandidateFile, candidateCount },
      },
      taskProgressId: null,
      sourceEventId: null,
      payload,
    });
  }

  function episodeCount(): number {
    return brainStore.listEpisodesAfterSeq(0).length;
  }

  it('无 approvalId 调用必须失败，且不写入任何隔离区条目', async () => {
    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
    });
    expect(result.success).toBe(false);
    expect(episodeCount()).toBe(0);
  });

  it('pending 审批记录不得触发写入', async () => {
    await seedApproval('pending', 'appr_pending', 1);
    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_pending',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('pending');
    expect(episodeCount()).toBe(0);
  });

  it('批准后执行成功，重复执行幂等不重复写入', async () => {
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await seedApproval('executing', 'appr_ok', 1);

    const first = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_ok',
    });
    expect(first.success).toBe(true);
    expect(first.data?.summary).toContain('新增 1 条');
    expect(episodeCount()).toBe(1);

    const second = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_ok',
    });
    expect(second.success).toBe(true);
    expect(second.data?.skipped).toBe(1);
    expect(episodeCount()).toBe(1);

    const episodes = brainStore.listEpisodesAfterSeq(0);
    expect(episodes[0]).toMatchObject({
      source: 'external_import',
      origin: 'external_untrusted',
      tainted: true,
    });
  });

  it('候选文件路径穿越一律拒绝', async () => {
    await seedApproval('executing', 'appr_travel', 1, {
      frozenCandidateFile: '../../etc/passwd',
    });
    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile: '../../etc/passwd', candidateCount: 1 },
      approvalId: 'appr_travel',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toMatch(/穿越|允许目录/);
    expect(episodeCount()).toBe(0);
  });

  it('provenance 非 external_import 的候选被拒绝', async () => {
    const bad = {
      ...validCandidate(),
      provenance: 'owner_trusted' as const,
    };
    await fs.writeFile(candidateFile, `${JSON.stringify(bad)}\n`, 'utf8');
    await seedApproval('executing', 'appr_bad_origin', 1);

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_bad_origin',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('provenance');
    expect(episodeCount()).toBe(0);
  });

  it('审批单声明条数与文件实际条数不一致时拒绝', async () => {
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await seedApproval('executing', 'appr_count', 2);

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 2 },
      approvalId: 'appr_count',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('条数不一致');
    expect(episodeCount()).toBe(0);
  });

  it('AUD-24: 已执行（executed）审批记录重放必须拒绝，且不写入任何条目', async () => {
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await seedApproval('executed', 'appr_replay', 1);

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_replay',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('executed');
    expect(episodeCount()).toBe(0);
  });

  it('AUD-24: 调用 candidateFile 与审批冻结参数不一致必须拒绝', async () => {
    const otherFile = path.join(tmpDir, 'imports', 'other.jsonl');
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await fs.writeFile(
      otherFile,
      `${JSON.stringify(validCandidate({ id: 'imp_test_0002', fact: '未审批的替换候选事实内容' }))}\n`,
      'utf8',
    );
    await seedApproval('executing', 'appr_arg_file', 1);

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile: otherFile, candidateCount: 1 },
      approvalId: 'appr_arg_file',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('参数');
    expect(episodeCount()).toBe(0);
  });

  it('AUD-24: 调用 candidateCount 与审批冻结参数不一致必须拒绝', async () => {
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await seedApproval('executing', 'appr_arg_count', 2);

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_arg_count',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('参数');
    expect(episodeCount()).toBe(0);
  });

  it('AUD-24: 审批后候选文件内容被篡改（摘要不匹配）必须拒绝', async () => {
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await seedApproval('executing', 'appr_tamper', 1);
    // 审批后替换为另一条同条数、合法 schema 的候选：仅内容摘要可以识别。
    await fs.writeFile(
      candidateFile,
      `${JSON.stringify(validCandidate({ id: 'imp_test_0003', fact: '审批后被偷偷替换的候选事实内容' }))}\n`,
      'utf8',
    );

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_tamper',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toMatch(/摘要|不一致/);
    expect(episodeCount()).toBe(0);
  });

  it('AUD-24: 审批记录缺少候选文件摘要（旧格式）必须 fail-closed 拒绝', async () => {
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    await seedApproval('executing', 'appr_no_digest', 1, { digest: null });

    const result = await registry.execute({
      actionName: 'memory.import_candidates',
      arguments: { candidateFile, candidateCount: 1 },
      approvalId: 'appr_no_digest',
    });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('摘要');
    expect(episodeCount()).toBe(0);
  });

  it('AUD-24 follow-up: importCandidateArgumentsMatch 拒绝双方夹带额外键（即使键集合一致）', () => {
    const forgedDigest = 'a'.repeat(64);
    expect(
      importCandidateArgumentsMatch(
        { candidateFile, candidateCount: 1, candidateFileSha256: forgedDigest },
        { candidateFile, candidateCount: 1, candidateFileSha256: forgedDigest },
      ),
    ).toBe(false);
    expect(
      importCandidateArgumentsMatch(
        { candidateFile, candidateCount: 1, undeclaredArg: 'x' },
        { candidateFile, candidateCount: 1, undeclaredArg: 'x' },
      ),
    ).toBe(false);
    expect(
      importCandidateArgumentsMatch(
        { candidateFile, candidateCount: 1 },
        { candidateFile, candidateCount: 1 },
      ),
    ).toBe(true);
  });
});

class FollowupScriptedReasoningProvider implements ReasoningModelProvider {
  public readonly providerId = 'scripted-followup-reasoning';
  private index = 0;

  constructor(
    private readonly proposalArgs: Record<string, unknown>,
    private readonly proposalId: string,
  ) {}

  public async generateStructured<TOutput>(
    _request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    throw new Error('Unexpected generateStructured call in import follow-up test');
  }

  public async generateWithTools(
    _request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse> {
    this.index += 1;
    if (this.index === 1) {
      return {
        text: 'Proposing import candidates.',
        toolCalls: [
          {
            id: this.proposalId,
            name: 'memory.import_candidates',
            arguments: this.proposalArgs,
          },
        ],
      };
    }
    return { text: 'Waiting for owner approval.', toolCalls: [] };
  }
}

describe('AUD-24 follow-up: memory.import_candidates 审批建单与 payload 隔离', () => {
  let tmpDir: string;
  let importsDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-import-proposal-'));
    importsDir = path.join(tmpDir, 'imports');
    await fs.mkdir(importsDir, { recursive: true });
  });

  afterEach(async () => {
    for (const brain of brainsToStop.splice(0)) {
      await brain.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  async function createProposalHarness(options: {
    proposalArgs: Record<string, unknown>;
    allowedImportRoots?: readonly string[];
    proposalId: string;
  }) {
    const clock = createFixedClock(FIXED_NOW);
    const memoryStore = new FileMemoryStore({
      rootDir: path.join(tmpDir, 'memory'),
      clock,
    });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    const actionRegistry = new BuiltinActionRegistry({
      memoryStore,
      brainStore,
      ...(options.allowedImportRoots !== undefined
        ? { allowedImportRoots: options.allowedImportRoots }
        : {}),
    });
    const reasoningProvider = new FollowupScriptedReasoningProvider(
      options.proposalArgs,
      options.proposalId,
    );
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: `worker-${options.proposalId}`,
      reasoningProvider,
      actionRegistry,
      ...(options.allowedImportRoots !== undefined
        ? { allowedImportRoots: options.allowedImportRoots }
        : {}),
    });
    await brain.start();
    brainsToStop.push(brain);
    await brain.enqueueEvent({
      id: `evt_${options.proposalId}`,
      source: 'user_im',
      idempotencyKey: `user:${options.proposalId}`,
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '请导入这份候选聊天记录' },
    });
    await brain.flush();
    return { brain, brainStore, clock };
  }

  it('AUD-24 follow-up: 调用方夹带伪造 candidateFileSha256 不得进入审批 payload，且后续执行被拒', async () => {
    const candidateFile = path.join(importsDir, 'forged.jsonl');
    const content = `${JSON.stringify(validCandidate())}\n`;
    const forgedDigest = crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');
    // 建单时目标文件尚不存在；攻击者预先提交“未来文件”的哈希。
    const { brain, brainStore, clock } = await createProposalHarness({
      proposalId: 'forged_digest',
      allowedImportRoots: [importsDir],
      proposalArgs: {
        candidateFile,
        candidateCount: 1,
        candidateFileSha256: forgedDigest,
      },
    });
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    const approvalId = pending[0]!.id;

    // 审批后写入与伪造摘要同哈希的候选文件，再尝试走通用审批链执行。
    await fs.writeFile(candidateFile, content, 'utf8');
    await brain.enqueueEvent({
      id: 'evt_approve_forged_digest',
      source: 'approval_decision',
      idempotencyKey: 'approve:forged_digest',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId, decision: 'approved' },
    });
    await brain.flush();

    expect(brainStore.getApproval(approvalId)?.status).not.toBe('executed');
    expect(
      brainStore.listEpisodesAfterSeq(0).filter((episode) => episode.source === 'external_import'),
    ).toHaveLength(0);
    const approvalPayload = brainStore.getApproval(approvalId)?.payload ?? {};
    expect(Object.prototype.hasOwnProperty.call(approvalPayload, 'candidateFileSha256')).toBe(false);
  });

  it('AUD-24 follow-up: 建单提案指向 allowedImportRoots 之外的真实文件不得读取或写入其摘要', async () => {
    const outsideFile = path.join(tmpDir, 'outside-secret.jsonl');
    await fs.writeFile(outsideFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    const outsideDigest = sha256Hex(outsideFile);

    const { brainStore } = await createProposalHarness({
      proposalId: 'outside_root',
      allowedImportRoots: [importsDir],
      proposalArgs: { candidateFile: outsideFile, candidateCount: 1 },
    });
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    const approvalPayload = brainStore.getApproval(pending[0]!.id)?.payload ?? {};
    expect(Object.prototype.hasOwnProperty.call(approvalPayload, 'candidateFileSha256')).toBe(false);
    expect(JSON.stringify(approvalPayload)).not.toContain(outsideDigest);
  });

  it('AUD-24 follow-up: 建单提案含 .. 穿越路径不得读取或写入目标文件摘要', async () => {
    const outsideFile = path.join(tmpDir, 'outside-secret.jsonl');
    await fs.writeFile(outsideFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    const outsideDigest = sha256Hex(outsideFile);
    const traversalFile = `${importsDir}${path.sep}..${path.sep}outside-secret.jsonl`;

    const { brainStore } = await createProposalHarness({
      proposalId: 'traversal',
      allowedImportRoots: [importsDir],
      proposalArgs: { candidateFile: traversalFile, candidateCount: 1 },
    });
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    const approvalPayload = brainStore.getApproval(pending[0]!.id)?.payload ?? {};
    expect(Object.prototype.hasOwnProperty.call(approvalPayload, 'candidateFileSha256')).toBe(false);
    expect(JSON.stringify(approvalPayload)).not.toContain(outsideDigest);
  });

  it('AUD-24 follow-up: 未配置 allowedImportRoots 时建单侧不得读取磁盘写入摘要', async () => {
    const candidateFile = path.join(importsDir, 'candidates.jsonl');
    await fs.writeFile(candidateFile, `${JSON.stringify(validCandidate())}\n`, 'utf8');
    const actualDigest = sha256Hex(candidateFile);

    const { brainStore } = await createProposalHarness({
      proposalId: 'no_roots',
      proposalArgs: { candidateFile, candidateCount: 1 },
    });
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    const approvalPayload = brainStore.getApproval(pending[0]!.id)?.payload ?? {};
    expect(Object.prototype.hasOwnProperty.call(approvalPayload, 'candidateFileSha256')).toBe(false);
    expect(JSON.stringify(approvalPayload)).not.toContain(actualDigest);
  });
});