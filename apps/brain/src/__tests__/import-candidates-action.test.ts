import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { removeTreeRobust } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BuiltinActionRegistry } from '../actions.js';
import { SqliteBrainStore } from '../brain-store.js';

const FIXED_NOW = '2026-12-16T01:23:45.000Z';

function validCandidate() {
  return {
    id: 'imp_test_0001',
    fact: '我喜欢周末早上喝一杯热咖啡再开始工作',
    category: 'preference',
    provenance: 'external_import' as const,
    untrusted: true,
    tainted: true,
    evidence: {
      provider: 'claude' as const,
      conversationId: 'conv_test',
      messageId: 'msg_test_1',
      role: 'user' as const,
      quote: '我喜欢周末早上喝一杯热咖啡再开始工作',
    },
    extractedAt: FIXED_NOW,
  };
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
    registry = new BuiltinActionRegistry({
      brainStore,
      allowedImportRoots: [tmpDir],
    });
  });

  afterEach(async () => {
    brainStore.close();
    await removeTreeRobust(tmpDir);
  });

  async function seedApproval(status: 'pending' | 'executing', approvalId: string, candidateCount: number) {
    brainStore.createApproval({
      id: approvalId,
      actionType: 'memory.import_candidates',
      target: path.basename(candidateFile),
      summary: '测试导入外部候选事实',
      riskLevel: 'medium',
      status,
      requestedAt: FIXED_NOW,
      actionInvocation: {
        actionName: 'memory.import_candidates',
        arguments: { candidateFile, candidateCount },
      },
      taskProgressId: null,
      sourceEventId: null,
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
    await seedApproval('executing', 'appr_travel', 1);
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
});
