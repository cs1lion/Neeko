/**
 * A1 记忆冷启动导入 — 纯函数解析与启发式候选抽取（无 LLM、无外部依赖）。
 *
 * 格式拆解参考了 moeru-ai/airi chat-importers 的思路，但按 Neeko 信任边界重新实现：
 * - 只做确定性、离线的解析与模式匹配；
 * - 产出的每条候选事实一律 `provenance='external_import'`、`untrusted=true`、
 *   `tainted=true`，绝不直接进入可信记忆或语音热路径；
 * - 不做 LLM 摘要、不做多模态、不写任何记忆存储。
 */
import crypto from 'node:crypto';

export type ChatProvider = 'chatgpt' | 'claude';

export type ImportCandidateCategory = 'preference' | 'identity' | 'habit' | 'life_context';

export interface CandidateEvidence {
  readonly provider: ChatProvider;
  readonly conversationId: string;
  readonly messageId: string;
  readonly role: 'user';
  /** 原文摘录，已限长，仅供事后审计回溯。 */
  readonly quote: string;
}

export interface ImportCandidate {
  readonly id: string;
  readonly fact: string;
  readonly category: ImportCandidateCategory;
  readonly provenance: 'external_import';
  readonly untrusted: true;
  readonly tainted: true;
  readonly evidence: CandidateEvidence;
  readonly extractedAt: string;
}

export interface ParsedMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly messageId: string;
  readonly createdAt: string | null;
}

export interface ParsedConversation {
  readonly provider: ChatProvider;
  readonly conversationId: string;
  readonly title: string | null;
  readonly messages: readonly ParsedMessage[];
}

/** 资源滥用防护上限（最小切片内保守取值）。 */
export const IMPORT_LIMITS = {
  /** 单个导出文件最大字节数。 */
  maxFileBytes: 64 * 1024 * 1024,
  /** 导出内最多解析的会话数。 */
  maxConversations: 500,
  /** 单会话最多解析的消息条数。 */
  maxMessagesPerConversation: 2000,
  /** 单次抽取最多产出的候选条数。 */
  maxCandidates: 500,
  /** ChatGPT mapping 树最大递归深度。 */
  maxTreeDepth: 32,
} as const;

const MIN_FACT_LENGTH = 8;
const MAX_FACT_LENGTH = 240;
const MAX_QUOTE_LENGTH = 160;

export class ChatImportError extends Error {
  constructor(
    message: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'ChatImportError';
    this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// 解析：把两种厂商导出归一为 ParsedConversation[]
// ---------------------------------------------------------------------------

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function joinContentParts(content: unknown): string {
  if (typeof content === 'string') return content;
  const record = asRecord(content);
  if (record && Array.isArray(record.parts)) {
    return record.parts
      .map((part) => (typeof part === 'string' ? part : ''))
      .join('\n')
      .trim();
  }
  return '';
}

function parseChatGptConversation(item: UnknownRecord): ParsedConversation {
  const conversationId = typeof item.id === 'string' && item.id.trim() ? item.id : crypto.randomUUID();
  const title = typeof item.title === 'string' ? item.title : null;
  const mapping = asRecord(item.mapping);
  const messages: ParsedMessage[] = [];

  if (!mapping) {
    throw new ChatImportError('ChatGPT 会话缺少 mapping 树');
  }

  const walk = (nodeId: string | undefined, depth: number): void => {
    if (!nodeId || depth > IMPORT_LIMITS.maxTreeDepth) return;
    const node = asRecord(mapping[nodeId]);
    if (!node) return;
    const message = asRecord(node.message);
    if (message) {
      const author = asRecord(message.author);
      const roleRaw = author?.role;
      if (roleRaw === 'user' || roleRaw === 'assistant') {
        const content = joinContentParts(message.content);
        const messageId =
          typeof message.id === 'string' && message.id.trim() ? message.id : `${conversationId}:${messages.length}`;
        const createdAt =
          typeof message.create_time === 'number' && Number.isFinite(message.create_time)
            ? new Date(message.create_time * 1000).toISOString()
            : null;
        if (content.trim()) {
          messages.push({ role: roleRaw, content: content.trim(), messageId, createdAt });
        }
      }
    }
    const children = Array.isArray(node.children) ? node.children : [];
    for (const child of children) {
      if (typeof child === 'string') walk(child, depth + 1);
    }
  };

  // 找到根节点（parent 为空）后沿 children 展开；兜底遍历全部节点。
  const rootId = Object.keys(mapping).find((key) => {
    const node = asRecord(mapping[key]);
    return node && typeof node.parent !== 'string';
  });
  walk(rootId, 0);
  if (messages.length === 0) {
    for (const nodeId of Object.keys(mapping)) walk(nodeId, 0);
  }

  return { provider: 'chatgpt', conversationId, title, messages: messages.slice(0, IMPORT_LIMITS.maxMessagesPerConversation) };
}

function parseClaudeConversation(item: UnknownRecord): ParsedConversation {
  const conversationId =
    typeof item.uuid === 'string' && item.uuid.trim() ? item.uuid : crypto.randomUUID();
  const title = typeof item.name === 'string' ? item.name : null;
  const rawMessages = item.chat_messages;
  if (!Array.isArray(rawMessages)) {
    throw new ChatImportError('Claude 会话缺少 chat_messages 数组');
  }
  const messages: ParsedMessage[] = [];
  for (const raw of rawMessages) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const sender = entry.sender;
    const role: ParsedMessage['role'] | null =
      sender === 'human' ? 'user' : sender === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    const content = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!content) continue;
    const messageId =
      typeof entry.uuid === 'string' && entry.uuid.trim()
        ? entry.uuid
        : `${conversationId}:${messages.length}`;
    const createdAt = typeof entry.created_at === 'string' && entry.created_at.trim() ? entry.created_at : null;
    messages.push({ role, content, messageId, createdAt });
  }
  return { provider: 'claude', conversationId, title, messages: messages.slice(0, IMPORT_LIMITS.maxMessagesPerConversation) };
}

function detectProvider(item: UnknownRecord): ChatProvider | null {
  if (Array.isArray(item.chat_messages)) return 'claude';
  if (asRecord(item.mapping)) return 'chatgpt';
  return null;
}

/**
 * 解析导出文本。`format='auto'` 时按首条记录的形状自动判别；
 * 损坏 JSON 或无法识别的结构抛出带清晰信息的 ChatImportError。
 */
export function parseExportText(
  text: string,
  format: 'auto' | ChatProvider = 'auto',
): ParsedConversation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err) {
    throw new ChatImportError('导出文件不是合法 JSON（解析失败）', err);
  }
  return parseExportJson(parsed, format);
}

/** 解析已反序列化的 JSON 值（便于单测直接喂对象）。 */
export function parseExportJson(
  parsed: unknown,
  format: 'auto' | ChatProvider = 'auto',
): ParsedConversation[] {
  if (!Array.isArray(parsed)) {
    throw new ChatImportError('导出文件顶层必须是会话数组（ChatGPT/Claude conversations.json 均为数组）');
  }
  if (parsed.length > IMPORT_LIMITS.maxConversations) {
    throw new ChatImportError(
      `会话数 ${parsed.length} 超过上限 ${IMPORT_LIMITS.maxConversations}，已中止导入`,
    );
  }

  const conversations: ParsedConversation[] = [];
  for (const raw of parsed) {
    const item = asRecord(raw);
    if (!item) {
      throw new ChatImportError('导出数组中存在非对象条目，无法识别');
    }
    const detected = detectProvider(item);
    if (format !== 'auto' && detected !== format) {
      throw new ChatImportError(`指定格式 ${format} 与条目实际形状（${detected ?? '未知'}）不符`);
    }
    if (detected === 'claude') {
      conversations.push(parseClaudeConversation(item));
    } else if (detected === 'chatgpt') {
      conversations.push(parseChatGptConversation(item));
    } else {
      throw new ChatImportError('无法识别的会话格式：既无 mapping（ChatGPT）也无 chat_messages（Claude）');
    }
  }
  return conversations;
}

// ---------------------------------------------------------------------------
// 启发式抽取：仅从用户消息中找长期偏好/身份/习惯/生活背景候选
// ---------------------------------------------------------------------------

interface PatternRule {
  readonly regex: RegExp;
  readonly category: ImportCandidateCategory;
}

const PREFIX_PATTERNS: readonly PatternRule[] = [
  // 中文
  { regex: /^我喜欢|^我爱|^我偏爱/, category: 'preference' },
  { regex: /^我不喜欢|^我讨厌|^我不爱|^我反感/, category: 'preference' },
  { regex: /^我住在|^我住|^我来自|^我的家乡在/, category: 'life_context' },
  { regex: /^我是|^我叫|^我是一名|^我今年|^我的生日/, category: 'identity' },
  { regex: /^我习惯|^我通常|^我经常|^我总是|^我一般|^我每天|^我周末/, category: 'habit' },
  // English
  { regex: /^I like|^I love|^I prefer/i, category: 'preference' },
  { regex: /^I don't like|^I dislike|^I hate/i, category: 'preference' },
  { regex: /^I live in|^I am from|^I'm from/i, category: 'life_context' },
  { regex: /^I am a |^I am an |^I'm a |^I am called|^My name is/i, category: 'identity' },
  { regex: /^I usually|^I often|^I always|^I used to|^I generally/i, category: 'habit' },
  { regex: /^My birthday is/i, category: 'identity' },
];

const QUESTION_PREFIX = /^(什么|为什么|怎么|怎样|哪里|哪儿|谁|何时|几点|如何|吗|呢|是不是|能不能|有没有|干嘛)/;

function isQuestion(content: string): boolean {
  if (/[?？]\s*$/.test(content)) return true;
  return QUESTION_PREFIX.test(content);
}

function hasEnoughContent(content: string): boolean {
  const letters = content.match(/[\u4e00-\u9fff\u3400-\u4dbf a-z0-9]/gi);
  return (letters?.length ?? 0) >= 2;
}

function normalizeFact(content: string): string {
  return content.replace(/\s+/g, ' ').trim();
}

function candidateId(provider: ChatProvider, conversationId: string, messageId: string, fact: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${provider}:${conversationId}:${messageId}:${fact}`)
    .digest('hex')
    .slice(0, 20);
  return `imp_${digest}`;
}

/** 单条用户消息的抽取出口（独立导出便于单测复用）。 */
export function extractCandidateFromMessage(
  message: ParsedMessage,
  conversation: ParsedConversation,
  extractedAt: string,
): ImportCandidate | null {
  if (message.role !== 'user') return null;
  const fact = normalizeFact(message.content);
  if (fact.length < MIN_FACT_LENGTH || fact.length > MAX_FACT_LENGTH) return null;
  if (isQuestion(fact) || !hasEnoughContent(fact)) return null;

  const rule = PREFIX_PATTERNS.find((entry) => entry.regex.test(fact));
  if (!rule) return null;

  const quote = fact.length > MAX_QUOTE_LENGTH ? `${fact.slice(0, MAX_QUOTE_LENGTH)}…` : fact;
  return {
    id: candidateId(conversation.provider, conversation.conversationId, message.messageId, fact),
    fact,
    category: rule.category,
    provenance: 'external_import',
    untrusted: true,
    tainted: true,
    evidence: {
      provider: conversation.provider,
      conversationId: conversation.conversationId,
      messageId: message.messageId,
      role: 'user',
      quote,
    },
    extractedAt,
  };
}

/** 从解析后的会话序列中确定性抽取候选事实；按 id 去重，条数受上限保护。 */
export function extractCandidates(
  conversations: readonly ParsedConversation[],
  extractedAt: string,
): ImportCandidate[] {
  const seen = new Set<string>();
  const candidates: ImportCandidate[] = [];
  for (const conversation of conversations) {
    for (const message of conversation.messages) {
      const candidate = extractCandidateFromMessage(message, conversation, extractedAt);
      if (!candidate) continue;
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      candidates.push(candidate);
      if (candidates.length >= IMPORT_LIMITS.maxCandidates) return candidates;
    }
  }
  return candidates;
}

/** 把候选序列序列化为 JSONL 文本（每行一条）。 */
export function candidatesToJsonl(candidates: readonly ImportCandidate[]): string {
  return candidates.map((candidate) => `${JSON.stringify(candidate)}`).join('\n');
}

const CATEGORY_VALUES: readonly ImportCandidateCategory[] = [
  'preference',
  'identity',
  'habit',
  'life_context',
];

/** 严格校验单条候选对象，返回归一后的候选；不合规则抛 ChatImportError。 */
export function validateCandidateShape(raw: unknown, lineNo: number): ImportCandidate {
  const record = asRecord(raw);
  if (!record) {
    throw new ChatImportError(`候选第 ${lineNo} 行不是 JSON 对象`);
  }
  const fail = (field: string): never => {
    throw new ChatImportError(`候选第 ${lineNo} 行缺少或非法字段: ${field}`);
  };

  const id = typeof record.id === 'string' ? record.id : '';
  if (!id.startsWith('imp_')) fail('id');

  const fact = typeof record.fact === 'string' ? record.fact.trim() : '';
  if (fact.length < MIN_FACT_LENGTH || fact.length > MAX_FACT_LENGTH) fail('fact');

  const category = record.category as ImportCandidateCategory;
  if (!CATEGORY_VALUES.includes(category)) fail('category');

  if (record.provenance !== 'external_import') fail('provenance');
  if (record.untrusted !== true) fail('untrusted');
  if (record.tainted !== true) fail('tainted');

  const evidenceRecord = asRecord(record.evidence);
  if (!evidenceRecord) {
    throw new ChatImportError(`候选第 ${lineNo} 行缺少或非法字段: evidence`);
  }
  const providerRaw = evidenceRecord.provider;
  if (providerRaw !== 'chatgpt' && providerRaw !== 'claude') fail('evidence.provider');
  const provider = providerRaw as ChatProvider;
  const conversationId =
    typeof evidenceRecord.conversationId === 'string' ? evidenceRecord.conversationId.trim() : '';
  if (!conversationId) fail('evidence.conversationId');
  const messageId =
    typeof evidenceRecord.messageId === 'string' ? evidenceRecord.messageId.trim() : '';
  if (!messageId) fail('evidence.messageId');
  if (evidenceRecord.role !== 'user') fail('evidence.role');
  const quote = typeof evidenceRecord.quote === 'string' ? evidenceRecord.quote.trim() : '';
  if (!quote) fail('evidence.quote');

  const extractedAt = typeof record.extractedAt === 'string' ? record.extractedAt : '';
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

/** 解析并校验候选 JSONL 文本；任一格式问题即中止（不做部分导入）。 */
export function parseCandidateJsonl(text: string): ImportCandidate[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const candidates: ImportCandidate[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    let raw: unknown;
    try {
      raw = JSON.parse(line) as unknown;
    } catch (err) {
      throw new ChatImportError(`候选第 ${index + 1} 行不是合法 JSON`, err);
    }
    candidates.push(validateCandidateShape(raw, index + 1));
  }
  if (candidates.length === 0) {
    throw new ChatImportError('候选文件为空，没有可审批的条目');
  }
  return candidates;
}
