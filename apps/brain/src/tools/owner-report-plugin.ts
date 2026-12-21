import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';

export type OwnerReportCardTemplate =
  | 'blue'
  | 'green'
  | 'purple'
  | 'orange'
  | 'indigo'
  | 'red';

export interface OwnerReportLink {
  readonly label: string;
  readonly url: string;
}

export interface OwnerReportInput {
  readonly title: string;
  readonly markdown: string;
  readonly template?: OwnerReportCardTemplate;
  readonly voiceText?: string;
  readonly voiceEmotion?: string;
  readonly links?: readonly OwnerReportLink[];
}

export interface OwnerReportActionPluginOptions {
  readonly onSendReport: (input: OwnerReportInput) => Promise<{ readonly messageId: string }>;
}

const VALID_TEMPLATES = new Set<OwnerReportCardTemplate>([
  'blue',
  'green',
  'purple',
  'orange',
  'indigo',
  'red',
]);

const MAX_TITLE_CHARS = 100;
const MAX_MARKDOWN_CHARS = 4_000;
const MAX_VOICE_TEXT_CHARS = 400;
const MAX_LINKS = 3;

function isSafeHttpsUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2_048) return false;
  if (raw !== raw.trim() || /[\s\\\x00-\x1f\x7f]/.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

function parseReportInput(raw: Record<string, unknown>): OwnerReportInput {
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title || title.length > MAX_TITLE_CHARS) {
    throw new Error(`title must be a non-empty string up to ${MAX_TITLE_CHARS} characters`);
  }

  const markdown = typeof raw.markdown === 'string' ? raw.markdown.trim() : '';
  if (!markdown || markdown.length > MAX_MARKDOWN_CHARS) {
    throw new Error(`markdown must be a non-empty string up to ${MAX_MARKDOWN_CHARS} characters`);
  }

  let template: OwnerReportCardTemplate | undefined;
  if (raw.template !== undefined && raw.template !== null && raw.template !== '') {
    if (typeof raw.template !== 'string' || !VALID_TEMPLATES.has(raw.template as OwnerReportCardTemplate)) {
      throw new Error('template must be one of blue|green|purple|orange|indigo|red');
    }
    template = raw.template as OwnerReportCardTemplate;
  }

  let voiceText: string | undefined;
  if (raw.voice_text !== undefined && raw.voice_text !== null && raw.voice_text !== '') {
    if (typeof raw.voice_text !== 'string') {
      throw new Error('voice_text must be a string');
    }
    const trimmedVoice = raw.voice_text.trim();
    if (!trimmedVoice || trimmedVoice.length > MAX_VOICE_TEXT_CHARS) {
      throw new Error(`voice_text must be 1..${MAX_VOICE_TEXT_CHARS} characters`);
    }
    voiceText = trimmedVoice;
  }

  let voiceEmotion: string | undefined;
  if (raw.voice_emotion !== undefined && raw.voice_emotion !== null && raw.voice_emotion !== '') {
    if (typeof raw.voice_emotion !== 'string') {
      throw new Error('voice_emotion must be a string');
    }
    const trimmedEmotion = raw.voice_emotion.trim();
    if (trimmedEmotion.length > 0 && trimmedEmotion.length <= 40) {
      voiceEmotion = trimmedEmotion;
    }
  }

  let links: OwnerReportLink[] | undefined;
  if (raw.links !== undefined && raw.links !== null) {
    if (!Array.isArray(raw.links) || raw.links.length > MAX_LINKS) {
      throw new Error(`links must be an array of at most ${MAX_LINKS} items`);
    }
    links = raw.links.map((entry, idx) => {
      if (typeof entry !== 'object' || entry === null) {
        throw new Error(`links[${idx}] must be an object with label and url`);
      }
      const rec = entry as Record<string, unknown>;
      const label = typeof rec.label === 'string' ? rec.label.trim() : '';
      const url = typeof rec.url === 'string' ? rec.url.trim() : '';
      if (!label || label.length > 60) {
        throw new Error(`links[${idx}].label must be 1..60 characters`);
      }
      if (!isSafeHttpsUrl(url)) {
        throw new Error(`links[${idx}].url must be a safe https:// URL without credentials`);
      }
      return { label, url };
    });
  }

  return {
    title,
    markdown,
    ...(template ? { template } : {}),
    ...(voiceText ? { voiceText } : {}),
    ...(voiceEmotion ? { voiceEmotion } : {}),
    ...(links && links.length > 0 ? { links } : {}),
  };
}

const OWNER_REPORT_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'owner.send_report',
    description:
      "Send a structured Feishu interactive report card and an optional spoken Neeko voice message to the owner's locked p2p Feishu chat (automatically falls back to card text if Feishu voice upload is unavailable).",
    inputSchema: {
      type: 'object',
      required: ['title', 'markdown'],
      properties: {
        title: {
          type: 'string',
          description: 'Card header title (1..100 chars).',
        },
        markdown: {
          type: 'string',
          description: 'Feishu lark_md report body (1..4000 chars).',
        },
        template: {
          type: 'string',
          enum: ['blue', 'green', 'purple', 'orange', 'indigo', 'red'],
          description: 'Optional Feishu card header color template.',
        },
        voice_text: {
          type: 'string',
          description: 'Optional short spoken message synthesized in Neeko voice (1..400 chars).',
        },
        voice_emotion: {
          type: 'string',
          description: 'Optional emotion cue for TTS prosody (e.g. happy, relaxed, proud).',
        },
        links: {
          type: 'array',
          maxItems: 3,
          description: 'Optional https:// action link buttons appended to the report card.',
          items: {
            type: 'object',
            required: ['label', 'url'],
            properties: {
              label: { type: 'string' },
              url: { type: 'string' },
            },
          },
        },
      },
    },
    requiresApproval: false,
  },
];

export class OwnerReportActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-owner-report';
  public readonly name = 'Neeko Owner Report';
  public readonly description =
    "Delivers structured interactive report cards and optional voice messages to the owner's Feishu chat.";
  public readonly actions = OWNER_REPORT_ACTIONS;

  private readonly onSendReport: OwnerReportActionPluginOptions['onSendReport'];

  constructor(options: OwnerReportActionPluginOptions) {
    this.onSendReport = options.onSendReport;
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    if (invocation.actionName !== 'owner.send_report') {
      return { success: false, error: `Unknown owner report action: ${invocation.actionName}` };
    }
    try {
      const parsed = parseReportInput(invocation.arguments);
      const delivered = await this.onSendReport(parsed);
      return {
        success: true,
        data: {
          messageId: delivered.messageId,
          title: parsed.title,
          voiceRequested: Boolean(parsed.voiceText),
        },
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
