import { describe, expect, it } from 'vitest';
import {
  ChatImportError,
  candidatesToJsonl,
  extractCandidates,
  parseCandidateJsonl,
  parseExportJson,
  parseExportText,
  type ImportCandidate,
} from '../lib/chat-importers.js';

const FIXED_NOW = '2026-12-16T01:23:45.000Z';

const CHATGPT_EXPORT = [
  {
    id: 'conv_gpt_1',
    title: '工作闲聊',
    mapping: {
      node_root: { id: 'node_root', parent: null, children: ['node_a'], message: null },
      node_a: {
        id: 'node_a',
        parent: 'node_root',
        children: ['node_b'],
        message: {
          id: 'msg_gpt_a',
          author: { role: 'user' },
          content: { parts: ['我喜欢深夜安静地写代码'] },
          create_time: 1730000000,
        },
      },
      node_b: {
        id: 'node_b',
        parent: 'node_a',
        children: [],
        message: {
          id: 'msg_gpt_b',
          author: { role: 'assistant' },
          content: { parts: ['收到，我记下了。'] },
          create_time: 1730000001,
        },
      },
    },
  },
];

const CLAUDE_EXPORT = [
  {
    uuid: 'conv_cl_1',
    name: '偏好记录',
    chat_messages: [
      {
        uuid: 'cl_msg_1',
        sender: 'human',
        text: 'I live in Tianjin and I usually take the subway to the studio',
        created_at: '2026-12-16T01:00:00.000Z',
      },
      {
        uuid: 'cl_msg_2',
        sender: 'assistant',
        text: 'Noted, thanks for sharing.',
        created_at: '2026-12-16T01:01:00.000Z',
      },
    ],
  },
];

describe('chat-importers 解析', () => {
  it('解析 ChatGPT mapping 树为归一消息序列', () => {
    const conversations = parseExportJson(CHATGPT_EXPORT);
    expect(conversations).toHaveLength(1);
    const conv = conversations[0];
    expect(conv?.provider).toBe('chatgpt');
    expect(conv?.conversationId).toBe('conv_gpt_1');
    expect(conv?.messages).toHaveLength(2);
    expect(conv?.messages[0]).toMatchObject({ role: 'user', messageId: 'msg_gpt_a' });
  });

  it('解析 Claude chat_messages 为归一消息序列', () => {
    const conversations = parseExportJson(CLAUDE_EXPORT);
    expect(conversations).toHaveLength(1);
    const conv = conversations[0];
    expect(conv?.provider).toBe('claude');
    expect(conv?.messages[0]).toMatchObject({ role: 'user', messageId: 'cl_msg_1' });
  });

  it('损坏 JSON 给出清晰错误', () => {
    expect(() => parseExportText('{oops: not json')).toThrow(ChatImportError);
    expect(() => parseExportText('{ "not": "array" }')).toThrow(ChatImportError);
  });

  it('无法识别的格式给出清晰错误', () => {
    expect(() => parseExportJson([{ hello: 'world' }])).toThrow(ChatImportError);
  });

  it('format 显式指定与实际形状不符时拒绝', () => {
    expect(() => parseExportJson(CLAUDE_EXPORT, 'chatgpt')).toThrow(ChatImportError);
  });
});

describe('chat-importers 候选抽取', () => {
  it('从中英文用户消息中抽取候选并打上不可信/污染标记', () => {
    const conversations = [...parseExportJson(CHATGPT_EXPORT), ...parseExportJson(CLAUDE_EXPORT)];
    const candidates = extractCandidates(conversations, FIXED_NOW);
    expect(candidates).toHaveLength(2);

    const [cn, en] = candidates as [ImportCandidate, ImportCandidate];
    expect(cn.provenance).toBe('external_import');
    expect(cn.untrusted).toBe(true);
    expect(cn.tainted).toBe(true);
    expect(cn.evidence).toMatchObject({
      provider: 'chatgpt',
      conversationId: 'conv_gpt_1',
      messageId: 'msg_gpt_a',
      role: 'user',
    });
    expect(en.category).toBe('life_context');
    expect(en.evidence.provider).toBe('claude');
  });

  it('确定性 id 对同一消息稳定，重复抽取不重复产出', () => {
    const conversations = parseExportJson(CHATGPT_EXPORT);
    const first = extractCandidates(conversations, FIXED_NOW);
    const second = extractCandidates(conversations, FIXED_NOW);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.id).toBe(second[0]?.id);
    expect(first[0]?.id.startsWith('imp_')).toBe(true);
  });

  it('过滤过短、纯问句、无模式命中的消息', () => {
    const conversations = parseExportJson([
      {
        uuid: 'conv_filter',
        chat_messages: [
          { uuid: 'm1', sender: 'human', text: '你好' },
          { uuid: 'm2', sender: 'human', text: '你喜欢什么音乐？' },
          { uuid: 'm3', sender: 'human', text: '今天中午吃了面条' },
          {
            uuid: 'm4',
            sender: 'human',
            text: '为什么这个接口总是超时，到底是哪一层出了问题，请帮我仔细排查一下链路',
          },
        ],
      },
    ]);
    expect(extractCandidates(conversations, FIXED_NOW)).toHaveLength(0);
  });

  it('JSONL 往返：序列化后可被严格校验解析回来', () => {
    const conversations = parseExportJson(CHATGPT_EXPORT);
    const candidates = extractCandidates(conversations, FIXED_NOW);
    const jsonl = candidatesToJsonl(candidates);
    const restored = parseCandidateJsonl(jsonl);
    expect(restored).toEqual(candidates);
  });

  it('候选 JSONL 含非法 provenance 时严格校验失败', () => {
    const bad = JSON.stringify({
      id: 'imp_bad',
      fact: '我喜欢晚上写代码',
      category: 'preference',
      provenance: 'owner_trusted',
      untrusted: true,
      tainted: true,
      evidence: {
        provider: 'claude',
        conversationId: 'c1',
        messageId: 'm1',
        role: 'user',
        quote: '我喜欢晚上写代码',
      },
      extractedAt: FIXED_NOW,
    });
    expect(() => parseCandidateJsonl(bad)).toThrow(ChatImportError);
  });
});
