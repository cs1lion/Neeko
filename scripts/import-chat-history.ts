/**
 * A1 记忆冷启动导入 CLI（最小切片）。
 *
 * 子命令：
 * - `extract`：解析 ChatGPT / Claude 导出的 conversations.json，确定性抽取候选事实，
 *   输出候选 JSONL。本阶段只读外部文件，不触碰任何记忆存储。
 * - `stage`：校验候选 JSONL 后，向 brain.sqlite 写入一条 pending DeferredApproval
 *   与 waiting_approval 的 TaskProgress；未经审批不会发生任何记忆写入。
 *
 * 设计边界：无 LLM、无外部依赖；外部内容一律 untrusted/tainted；写入必须走 DeferredApproval。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { FileMemoryStore } from '../packages/memory/src/memory-store.js';
import { SqliteBrainStore } from '../apps/brain/src/brain-store.js';
import { CANDIDATE_FILE_SHA256_FIELD } from '../apps/brain/src/import-candidates.js';
import {
  ChatImportError,
  IMPORT_LIMITS,
  candidatesToJsonl,
  extractCandidates,
  parseCandidateJsonl,
  parseExportText,
  type ImportCandidate,
  type ParsedConversation,
} from './lib/chat-importers.js';
import {
  loadRepoEnvFile,
  resolveRepoDataDir,
} from '../apps/brain/src/env-file.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type CliCommand = 'extract' | 'stage';

function parseCliArgs(argv: readonly string[]): {
  readonly command: CliCommand | null;
  readonly options: Record<string, string>;
} {
  const options: Record<string, string> = {};
  let command: CliCommand | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (!arg.startsWith('--')) {
      if (arg === 'extract' || arg === 'stage') command = arg;
      continue;
    }
    const eqIndex = arg.indexOf('=');
    if (eqIndex > 0) {
      options[arg.slice(2, eqIndex)] = arg.slice(eqIndex + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[index + 1];
    options[key] = next && !next.startsWith('--') ? next : '';
    if (next && !next.startsWith('--')) index += 1;
  }
  return { command, options };
}

function fail(message: string, cause?: unknown): never {
  console.error(`[import-chat-history] ${message}`);
  if (cause instanceof Error && cause.message) {
    console.error(`[import-chat-history] 原因: ${cause.message}`);
  }
  process.exit(1);
}

function readExportFile(filePath: string): string {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    fail(`导出文件不存在: ${filePath}`);
  }
  if (stat.size > IMPORT_LIMITS.maxFileBytes) {
    fail(`导出文件 ${stat.size} 字节超过上限 ${IMPORT_LIMITS.maxFileBytes} 字节，已中止`);
  }
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    fail('读取导出文件失败', err);
  }
}

function runExtract(options: Record<string, string>): void {
  const inputFile = options.in?.trim() ?? '';
  if (!inputFile) fail('缺少 --in <导出文件路径>');
  const format = options.format?.trim() || 'auto';
  if (format !== 'auto' && format !== 'chatgpt' && format !== 'claude') {
    fail(`--format 仅支持 auto|chatgpt|claude，收到: ${format}`);
  }

  const text = readExportFile(inputFile);
  let conversations: ParsedConversation[];
  try {
    conversations = parseExportText(text, format);
  } catch (err) {
    if (err instanceof ChatImportError) fail(err.message, err.cause);
    throw err;
  }
  const candidates = extractCandidates(conversations, new Date().toISOString());
  const jsonl = candidatesToJsonl(candidates);

  const outFile = options.out?.trim() ?? '';
  if (outFile) {
    fs.writeFileSync(outFile, jsonl.length > 0 ? `${jsonl}\n` : '', 'utf8');
    console.log(`[import-chat-history] 提取完成: ${candidates.length} 条候选 -> ${outFile}`);
  } else {
    process.stdout.write(jsonl);
    if (jsonl) process.stdout.write('\n');
  }
}

async function runStage(options: Record<string, string>): Promise<void> {
  const inputFile = options.in?.trim() ?? '';
  if (!inputFile) fail('缺少 --in <候选 JSONL 文件路径>');

  let candidates: ImportCandidate[];
  let candidateFileSha256: string;
  try {
    const rawBuffer = fs.readFileSync(inputFile);
    candidateFileSha256 = createHash('sha256').update(rawBuffer).digest('hex');
    const raw = rawBuffer.toString('utf8');
    candidates = parseCandidateJsonl(raw);
  } catch (err) {
    if (err instanceof ChatImportError) fail(err.message, err.cause);
    fail('读取或解析候选文件失败', err);
  }

  const dataRoot = resolveRepoDataDir(options['data-dir']?.trim() || process.env.NEEKO_DATA_DIR, repoRoot);
  const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
  const brainStore = new SqliteBrainStore({ dbPath: brainDbPath });
  brainStore.init();
  const leaseId = brainStore.acquireLease('import-chat-history-stage', 60_000);
  if (!leaseId) {
    brainStore.close();
    fail('在线 Brain 正在运行，请停机后重试');
  }

  try {
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dataRoot, 'memory') });
    await memoryStore.init();
    const nowIso = new Date().toISOString();
    const approvalId = `appr_import_${randomUUID()}`;
    const taskId = `task_import_${approvalId.slice(-8)}`;
    const target = path.basename(inputFile);
    const candidateFile = path.resolve(inputFile);

    await memoryStore.saveTaskProgress({
      taskId,
      title: `导入 ${candidates.length} 条外部对话候选事实`,
      status: 'waiting_approval',
      approvalId,
      steps: ['校验候选 JSONL schema', '等待主人审批导入', '批准后写入记忆隔离区'],
      context: { candidateFile, candidateCount: candidates.length, source: 'import_stage' },
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    brainStore.createApproval({
      id: approvalId,
      actionType: 'memory.import_candidates',
      target,
      summary: `审批导入 ${candidates.length} 条外部对话候选事实（untrusted/tainted，隔离区落点）`,
      riskLevel: 'medium',
      status: 'pending',
      requestedAt: nowIso,
      actionInvocation: {
        actionName: 'memory.import_candidates',
        arguments: { candidateFile, candidateCount: candidates.length },
      },
      taskProgressId: taskId,
      sourceEventId: null,
      payload: {
        source: 'import_stage',
        candidateCount: candidates.length,
        [CANDIDATE_FILE_SHA256_FIELD]: candidateFileSha256,
      },
    });

    console.log(
      `[import-chat-history] 已生成待审批记录 approvalId=${approvalId} taskId=${taskId} candidates=${candidates.length}`,
    );
    console.log(`[import-chat-history] 未审批前不会写入任何记忆；审批通过后由 brain 动作执行落地。`);
  } finally {
    brainStore.releaseLease(leaseId);
    brainStore.close();
  }
}

async function main(): Promise<void> {
  const { command, options } = parseCliArgs(process.argv.slice(2));
  if (!command) {
    fail('缺少子命令 extract|stage');
  }
  if (command === 'extract') {
    runExtract(options);
    return;
  }
  await runStage(options);
}

// 本地开发允许读取仓库 .env；生产环境由平台注入环境变量。
if (process.env.NODE_ENV !== 'production') {
  const envResult = loadRepoEnvFile(repoRoot);
  if (envResult.found) {
    console.log(`[import-chat-history] 已加载 ${envResult.envPath}（新增 ${envResult.appliedKeys} 个环境变量）`);
  }
}

main().catch((err: unknown) => fail('未预期的错误', err instanceof Error ? err : undefined));
