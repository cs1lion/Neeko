/**
 * A1 记忆冷启动导入 — brain 执行侧的候选文件校验与路径安全约束。
 *
 * 本模块只服务 `memory.import_candidates` 审批动作：
 * - 候选 JSONL 必须逐条满足最小可信结构（provenance=external_import、
 *   untrusted=true、tainted=true）；
 * - 候选文件路径必须落在允许目录内，禁止路径穿越；
 * - 不做 LLM、不做网络访问，任何不合规输入直接抛错，由审批动作转为失败结果。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** deferred_approvals.payload_json 中记录候选文件 SHA-256 摘要的字段名。 */
export const CANDIDATE_FILE_SHA256_FIELD = 'candidateFileSha256';

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export class ImportRejectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportRejectionError';
  }
}

export interface ImportCandidateEvidence {
  readonly provider: 'chatgpt' | 'claude';
  readonly conversationId: string;
  readonly messageId: string;
  readonly role: 'user';
  readonly quote: string;
}

export interface ImportCandidateRecord {
  readonly id: string;
  readonly fact: string;
  readonly category: string;
  readonly provenance: 'external_import';
  readonly untrusted: true;
  readonly tainted: true;
  readonly evidence: ImportCandidateEvidence;
  readonly extractedAt: string;
}

const FACT_MIN_LENGTH = 8;
const FACT_MAX_LENGTH = 240;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validateCandidateShape(raw: unknown, lineNo: number): ImportCandidateRecord {
  const record = asRecord(raw);
  if (!record) throw new ImportRejectionError(`候选第 ${lineNo} 行不是 JSON 对象`);
  const fail = (field: string): never => {
    throw new ImportRejectionError(`候选第 ${lineNo} 行缺少或非法字段: ${field}`);
  };

  const id = typeof record.id === 'string' ? record.id : '';
  if (!id.startsWith('imp_')) fail('id');

  const fact = typeof record.fact === 'string' ? record.fact.trim() : '';
  if (fact.length < FACT_MIN_LENGTH || fact.length > FACT_MAX_LENGTH) fail('fact');

  const category = typeof record.category === 'string' ? record.category.trim() : '';
  if (!category) fail('category');
  if (record.provenance !== 'external_import') fail('provenance');
  if (record.untrusted !== true) fail('untrusted');
  if (record.tainted !== true) fail('tainted');

  const evidenceRecord = asRecord(record.evidence);
  if (!evidenceRecord) {
    throw new ImportRejectionError(`候选第 ${lineNo} 行缺少或非法字段: evidence`);
  }
  const providerRaw = evidenceRecord.provider;
  if (providerRaw !== 'chatgpt' && providerRaw !== 'claude') fail('evidence.provider');
  const provider = providerRaw as ImportCandidateEvidence['provider'];
  const conversationId =
    typeof evidenceRecord.conversationId === 'string' ? evidenceRecord.conversationId.trim() : '';
  if (!conversationId) fail('evidence.conversationId');
  const messageId =
    typeof evidenceRecord.messageId === 'string' ? evidenceRecord.messageId.trim() : '';
  if (!messageId) fail('evidence.messageId');
  if (evidenceRecord.role !== 'user') fail('evidence.role');
  const quote = typeof evidenceRecord.quote === 'string' ? evidenceRecord.quote.trim() : '';
  if (!quote) fail('evidence.quote');
  const extractedAt = typeof record.extractedAt === 'string' ? record.extractedAt.trim() : '';
  if (!extractedAt) fail('extractedAt');

  return {
    id,
    fact,
    category,
    provenance: 'external_import',
    untrusted: true,
    tainted: true,
    evidence: {
      provider,
      conversationId,
      messageId,
      role: 'user',
      quote,
    },
    extractedAt,
  };
}

export function computeCandidateFileSha256(filePath: string): string {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(filePath);
  } catch (err) {
    throw new ImportRejectionError(
      `读取候选文件失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function isValidCandidateFileSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value);
}

export interface ReadCandidateJsonlResult {
  readonly candidates: ImportCandidateRecord[];
  readonly sha256: string;
}

/** 读取并校验候选 JSONL，同时返回本次读取字节的 SHA-256（同一份 Buffer，避免竞态）。 */
export function readCandidateJsonlFileWithDigest(filePath: string): ReadCandidateJsonlResult {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(filePath);
  } catch (err) {
    throw new ImportRejectionError(
      `读取候选文件失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const raw = buf.toString('utf8');
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) throw new ImportRejectionError('候选文件为空，没有可导入的条目');

  const candidates: ImportCandidateRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch (err) {
      throw new ImportRejectionError(
        `候选第 ${index + 1} 行不是合法 JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    candidates.push(validateCandidateShape(parsed, index + 1));
  }
  return { candidates, sha256 };
}

/** 读取并校验候选 JSONL；任一不合规条目即整体拒绝（不做部分导入）。 */
export function readCandidateJsonlFile(filePath: string): ImportCandidateRecord[] {
  return readCandidateJsonlFileWithDigest(filePath).candidates;
}

/**
 * 校验调用参数与审批记录冻结参数一致：
 * 只允许白名单键（candidateFile、candidateCount），任一侧出现额外夹带键一律拒绝；
 * 键集合必须完全相同，candidateFile 必须逐字相等，candidateCount 必须是相等的有限数字。
 */
const ALLOWED_IMPORT_ARGUMENT_KEYS = new Set(['candidateFile', 'candidateCount']);

export function importCandidateArgumentsMatch(
  frozen: Readonly<Record<string, unknown>>,
  requested: Readonly<Record<string, unknown>>,
): boolean {
  const frozenKeys = Object.keys(frozen).sort();
  const requestedKeys = Object.keys(requested).sort();
  if (frozenKeys.length !== requestedKeys.length) return false;
  for (const key of frozenKeys) {
    if (!ALLOWED_IMPORT_ARGUMENT_KEYS.has(key)) return false;
  }
  for (let index = 0; index < frozenKeys.length; index += 1) {
    if (frozenKeys[index] !== requestedKeys[index]) return false;
  }
  const frozenFile = frozen.candidateFile;
  const requestedFile = requested.candidateFile;
  if (typeof frozenFile !== 'string' || typeof requestedFile !== 'string') return false;
  if (frozenFile !== requestedFile) return false;
  const frozenCount = frozen.candidateCount;
  const requestedCount = requested.candidateCount;
  return (
    typeof frozenCount === 'number' &&
    typeof requestedCount === 'number' &&
    Number.isFinite(frozenCount) &&
    Number.isFinite(requestedCount) &&
    frozenCount === requestedCount
  );
}

/**
 * 解析候选文件路径并确认其位于允许目录内。
 * 拒绝绝对路径逃逸、`..` 穿越符号以及解析后落到允许根之外的目标。
 */
export function resolveSafeImportPath(
  filePath: string,
  allowedRoots: readonly string[],
): string {
  const trimmed = filePath.trim();
  if (!trimmed) throw new ImportRejectionError('候选文件路径为空');
  if (trimmed.split(/[\\/]/).includes('..')) {
    throw new ImportRejectionError('候选文件路径包含路径穿越段，已拒绝');
  }
  const resolved = path.resolve(trimmed);
  const roots = allowedRoots.map((root) => path.resolve(root));
  const inside = roots.some((root) => {
    const relative = path.relative(root, resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
  if (!inside) {
    throw new ImportRejectionError('候选文件路径不在允许目录内，已拒绝');
  }
  return resolved;
}

function isInsideRoot(candidatePath: string, root: string): boolean {
  const relative = path.relative(root, candidatePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * 解析导入文件并确认其为允许目录内的真实普通文件：
 * - 未配置白名单时一律拒绝；
 * - 先走 resolveSafeImportPath（拒绝 `..`、目录外路径）；
 * - lstat 拒绝目录、符号链接与特殊设备文件；
 * - realpath 再次确认最终真实路径仍落在允许根的真实路径内（防中间目录符号链接逃逸）。
 */
export function resolveSafeImportRegularFile(
  filePath: string,
  allowedRoots: readonly string[],
): string {
  if (allowedRoots.length === 0) {
    throw new ImportRejectionError('未配置导入目录白名单，已拒绝候选文件');
  }
  const resolved = resolveSafeImportPath(filePath, allowedRoots);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err) {
    throw new ImportRejectionError(
      `候选文件不可读: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new ImportRejectionError('候选文件必须是普通文件（拒绝目录、符号链接或特殊文件）');
  }
  let realPath: string;
  try {
    realPath = fs.realpathSync(resolved);
  } catch (err) {
    throw new ImportRejectionError(
      `解析候选文件真实路径失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const realRoots = allowedRoots.map((root) => {
    try {
      return fs.realpathSync(root);
    } catch {
      return path.resolve(root);
    }
  });
  if (!realRoots.some((root) => isInsideRoot(realPath, root))) {
    throw new ImportRejectionError('候选文件真实路径不在允许目录内，已拒绝');
  }
  return realPath;
}
