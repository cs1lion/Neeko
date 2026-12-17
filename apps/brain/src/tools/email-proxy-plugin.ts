import {
  EmailProxyListRequestSchema,
  EmailProxyListResponseSchema,
  EmailProxyReadRequestSchema,
  EmailProxyReadResponseSchema,
  EmailProxySendRequestSchema,
  EmailProxySendResponseSchema,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionInvocation,
  type ActionPlugin,
} from '@neeko/protocol';

export interface EmailProxyActionPluginOptions {
  readonly gatewayBaseUrl: string | (() => string);
  readonly internalToken: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

const EMAIL_PROXY_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'email.list_recent',
    description: 'Read-only list of recent or unread inbox email summaries via Gateway proxy.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 30 },
        unreadOnly: { type: 'boolean' },
        query: { type: 'string' },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'email.read_message',
    description: 'Read-only plain-text body (max 8KB, HTML/attachments stripped) of a single email by uid.',
    inputSchema: {
      type: 'object',
      required: ['uid'],
      properties: {
        uid: { type: 'number' },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'email.send',
    description: 'Send a plain-text email (1-3 recipients, no attachments) via Gateway proxy (requires DeferredApproval).',
    inputSchema: {
      type: 'object',
      required: ['to', 'subject', 'body'],
      properties: {
        to: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
        subject: { type: 'string' },
        body: { type: 'string' },
        inReplyTo: { type: 'string' },
      },
    },
    requiresApproval: true,
  },
];

export class EmailProxyActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-email-proxy-plugin';
  public readonly name = 'Email Proxy Tools';
  public readonly description = 'Read inbox summaries and send approval-gated emails via Gateway credential proxy.';
  public readonly actions = EMAIL_PROXY_ACTIONS;

  private readonly gatewayBaseUrl: string | (() => string);
  private readonly internalToken: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: EmailProxyActionPluginOptions) {
    this.gatewayBaseUrl = options.gatewayBaseUrl;
    this.internalToken = options.internalToken;
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private getBaseUrl(): string {
    const raw =
      typeof this.gatewayBaseUrl === 'function' ? this.gatewayBaseUrl() : this.gatewayBaseUrl;
    return raw.replace(/\/+$/, '');
  }

  private async postProxy(path: string, body: unknown): Promise<unknown> {
    const res = await this.fetchFn(`${this.getBaseUrl()}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': this.internalToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Gateway email proxy HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const descriptor = this.actions.find((a) => a.name === invocation.actionName);
    if (!descriptor) {
      return { success: false, error: `Unknown email action: ${invocation.actionName}` };
    }
    if (descriptor.requiresApproval && !invocation.approvalId) {
      return { success: false, error: `Action ${invocation.actionName} requires DeferredApproval` };
    }

    try {
      switch (invocation.actionName) {
        case 'email.list_recent': {
          const req = EmailProxyListRequestSchema.parse(invocation.arguments);
          const raw = await this.postProxy('/internal/proxy/email/list', req);
          const parsed = EmailProxyListResponseSchema.parse(raw);
          const vipCount = parsed.messages.filter((m) => m.isVip).length;
          return {
            success: true,
            data: {
              count: parsed.messages.length,
              vipCount,
              messages: parsed.messages,
              summary: `已拉取 ${parsed.messages.length} 封邮件摘要（其中 VIP ${vipCount} 封）`,
            },
          };
        }

        case 'email.read_message': {
          const req = EmailProxyReadRequestSchema.parse(invocation.arguments);
          const raw = await this.postProxy('/internal/proxy/email/read', req);
          const parsed = EmailProxyReadResponseSchema.parse(raw);
          if (!parsed.message) {
            return {
              success: false,
              error: `Email message not found (uid=${req.uid})`,
            };
          }
          return {
            success: true,
            data: {
              message: parsed.message,
              summary: `已读取邮件「${parsed.message.subject}」（发件人：${parsed.message.from}）`,
            },
          };
        }

        case 'email.send': {
          const normalizedTo = Array.isArray(invocation.arguments.to)
            ? invocation.arguments.to
            : typeof invocation.arguments.to === 'string'
              ? [invocation.arguments.to]
              : [];

          const req = EmailProxySendRequestSchema.parse({
            ...invocation.arguments,
            to: normalizedTo,
            approvalId: invocation.approvalId,
          });
          const raw = await this.postProxy('/internal/proxy/email/send', req);
          const parsed = EmailProxySendResponseSchema.parse(raw);
          return {
            success: true,
            data: {
              sent: parsed.sent,
              messageId: parsed.messageId,
              summary: `已通过 Gateway 代理发送邮件至 ${req.to.join(', ')}（主题：${req.subject}）`,
            },
          };
        }

        default:
          return { success: false, error: `Unhandled email action: ${invocation.actionName}` };
      }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
