import type { BrainWakeController } from '@neeko/protocol';
import { HttpBrainTransport, type BrainTransport } from './brain-transport.js';
import { BarkChannelAdapter } from './channels/bark-adapter.js';
import { ChannelHub, type LifecycleChannelAdapter } from './channels/channel-hub.js';
import {
  FeishuChannelAdapter,
  LarkSdkFeishuTransport,
} from './channels/feishu-adapter.js';
import { TelegramChannelAdapter } from './channels/telegram-adapter.js';
import { CronPatrolService } from './cron-patrol.js';
import { EmailProxyService, ImapSmtpEmailTransport } from './email-proxy.js';
import { FeishuWebhookReceiver } from './feishu-webhook.js';
import { GatewayServer } from './gateway-server.js';
import { resolveInternalToken } from './http-utils.js';
import { OwnerAuthManager } from './owner-auth.js';
import { GatewayPatrolScheduler } from './patrol-scheduler.js';
import { createProxyAwareFetch } from './proxy-fetch.js';
import { InstaBoxWakeController, LocalWakeController } from './wake-controller.js';
import { loadRepoEnvFileForLocalRun } from './env-file.js';

// Local runs: load repository-root `.env` before any env read (existing env wins,
// production is skipped). Secrets are never printed — only the applied key count.
loadRepoEnvFileForLocalRun(import.meta.url, (line) => console.log(`[gateway] ${line}`));

function createEmailProxyFromEnv(): EmailProxyService | undefined {
  const imapHost = process.env.NEEKO_IMAP_HOST?.trim();
  const imapUser = process.env.NEEKO_IMAP_USER?.trim();
  const imapPass = process.env.NEEKO_IMAP_PASS?.trim();
  const smtpHost = process.env.NEEKO_SMTP_HOST?.trim();
  if (!imapHost || !imapUser || !imapPass || !smtpHost) {
    return undefined;
  }

  const smtpUser = process.env.NEEKO_SMTP_USER?.trim() || imapUser;
  const smtpPass = process.env.NEEKO_SMTP_PASS?.trim() || imapPass;
  const vipSenders = (process.env.NEEKO_VIP_EMAIL_SENDERS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const vipKeywords = (process.env.NEEKO_VIP_EMAIL_KEYWORDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return new EmailProxyService({
    transport: new ImapSmtpEmailTransport({
      imapHost,
      imapPort: Number(process.env.NEEKO_IMAP_PORT ?? 993),
      imapSecure: process.env.NEEKO_IMAP_SECURE !== 'false',
      imapUser,
      imapPass,
      smtpHost,
      smtpPort: Number(process.env.NEEKO_SMTP_PORT ?? 465),
      smtpSecure: process.env.NEEKO_SMTP_SECURE !== 'false',
      smtpUser,
      smtpPass,
      smtpFrom: process.env.NEEKO_SMTP_FROM?.trim() || smtpUser,
      vipSenders,
      vipKeywords: vipKeywords.length > 0 ? vipKeywords : undefined,
    }),
    hourlySendLimit: Number(process.env.NEEKO_EMAIL_MAX_SENDS_PER_HOUR ?? 5),
  });
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? process.env.NEEKO_GATEWAY_PORT ?? 4100);
  const host = process.env.NEEKO_GATEWAY_HOST ?? '127.0.0.1';
  const brainUrl = (process.env.NEEKO_BRAIN_URL ?? 'http://127.0.0.1:4101').replace(/\/$/, '');
  const internalToken = resolveInternalToken(process.env.NEEKO_INTERNAL_TOKEN);

  if (!process.env.NEEKO_INTERNAL_TOKEN && process.env.NODE_ENV !== 'production') {
    console.warn('[gateway] Using local dev internal token (set NEEKO_INTERNAL_TOKEN in production).');
  }

  const proxyFetch = createProxyAwareFetch(process.env);

  const ownerAuth = new OwnerAuthManager({
    nodeEnv: process.env.NODE_ENV,
    ownerAccessToken:
      process.env.NEEKO_OWNER_TOKEN?.trim() ||
      process.env.NEEKO_OWNER_ACCESS_TOKEN?.trim() ||
      undefined,
    publicOrigin: process.env.NEEKO_PUBLIC_ORIGIN,
    enableDebugRoutes:
      process.env.NEEKO_ENABLE_DEBUG_ROUTES === 'true'
        ? true
        : process.env.NEEKO_ENABLE_DEBUG_ROUTES === 'false'
          ? false
          : undefined,
  });

  const wakeMode = process.env.NEEKO_WAKE_MODE ?? 'local';
  let wakeController;
  if (wakeMode === 'instabox') {
    const machineId = process.env.INSTABOX_MACHINE_ID?.trim();
    const apiKey = process.env.INSTABOX_API_KEY?.trim();
    if (!machineId || !apiKey) {
      throw new Error('INSTABOX_MACHINE_ID and INSTABOX_API_KEY are required when NEEKO_WAKE_MODE=instabox');
    }
    wakeController = new InstaBoxWakeController({
      machineId,
      apiKey,
      brainBaseUrl: brainUrl,
      internalToken,
      apiBaseUrl: process.env.INSTABOX_API_BASE_URL,
      fetchFn: proxyFetch,
    });
  } else {
    wakeController = new LocalWakeController();
  }

  const transport = new HttpBrainTransport({
    brainBaseUrl: brainUrl,
    internalToken,
    wakeController,
  });

  const publicOrigin = process.env.NEEKO_PUBLIC_ORIGIN?.trim() || undefined;
  const adapters: LifecycleChannelAdapter[] = [];

  const feishuAppId = process.env.FEISHU_APP_ID?.trim();
  const feishuAppSecret = process.env.FEISHU_APP_SECRET?.trim();
  const feishuOwnerOpenId = process.env.FEISHU_ALLOWED_OPEN_ID?.trim();
  const feishuConnectionModeRaw = process.env.FEISHU_CONNECTION_MODE?.trim();
  if (
    feishuConnectionModeRaw &&
    feishuConnectionModeRaw !== 'ws' &&
    feishuConnectionModeRaw !== 'webhook'
  ) {
    throw new Error('FEISHU_CONNECTION_MODE must be either "ws" or "webhook"');
  }
  const feishuConnectionMode =
    feishuConnectionModeRaw === 'webhook' ? 'webhook' : 'ws';
  const feishuVerificationToken = process.env.FEISHU_VERIFICATION_TOKEN?.trim();
  const feishuEncryptKey = process.env.FEISHU_ENCRYPT_KEY?.trim() || undefined;
  if (feishuConnectionMode === 'webhook' && !feishuVerificationToken) {
    throw new Error(
      'FEISHU_VERIFICATION_TOKEN is required when FEISHU_CONNECTION_MODE=webhook',
    );
  }
  let feishuAdapter: FeishuChannelAdapter | null = null;
  let feishuWebhookReceiver: FeishuWebhookReceiver | null = null;

  if (feishuAppId && feishuAppSecret && feishuOwnerOpenId) {
    feishuAdapter = new FeishuChannelAdapter({
      allowedOpenId: feishuOwnerOpenId,
      transport: new LarkSdkFeishuTransport({
        appId: feishuAppId,
        appSecret: feishuAppSecret,
        domain: process.env.FEISHU_DOMAIN === 'lark' ? 'lark' : 'feishu',
      }),
      brainTransport: transport as BrainTransport,
      wakeController: wakeController as BrainWakeController,
      publicOrigin,
      connectionMode: feishuConnectionMode,
      // Audit rejected senders: this is how the owner discovers their app-scoped open_id.
      onLog: (line) => console.log(`[gateway][feishu] ${line}`),
    });
    adapters.push(feishuAdapter);

    if (feishuConnectionMode === 'webhook') {
      feishuWebhookReceiver = new FeishuWebhookReceiver({
        verificationToken: feishuVerificationToken!,
        encryptKey: feishuEncryptKey,
        onTextMessage: (msg) => feishuAdapter!.handleTextMessage(msg),
        onCardAction: (action) => feishuAdapter!.handleCardAction(action),
        onLog: (line) => console.log(`[gateway][feishu:webhook] ${line}`),
      });
    }
  }

  const singleBoxMode = process.env.NEEKO_SINGLE_BOX_MODE === 'true';
  const tgBotToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgAllowedUserId = process.env.TELEGRAM_ALLOWED_USER_ID?.trim();
  let telegramAdapter: TelegramChannelAdapter | null = null;
  if (tgBotToken && tgAllowedUserId) {
    const tgWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || undefined;
    const tgMode =
      process.env.TELEGRAM_MODE === 'polling'
        ? 'polling'
        : process.env.TELEGRAM_MODE === 'webhook'
          ? 'webhook'
          : tgWebhookSecret
            ? 'webhook'
            : 'polling';
    if (tgMode === 'webhook' && !tgWebhookSecret) {
      throw new Error(
        'TELEGRAM_WEBHOOK_SECRET is required when TELEGRAM_MODE=webhook (or leave TELEGRAM_MODE unset to auto-select polling)',
      );
    }
    if (singleBoxMode && tgMode === 'polling') {
      console.warn(
        '[gateway] Skipping Telegram polling in NEEKO_SINGLE_BOX_MODE=true to preserve InstaBox idle sleep (set TELEGRAM_WEBHOOK_SECRET for webhook mode).',
      );
    } else {
      telegramAdapter = new TelegramChannelAdapter({
        botToken: tgBotToken,
        allowedUserId: tgAllowedUserId,
        webhookSecret: tgWebhookSecret,
        mode: tgMode,
        brainTransport: transport,
        wakeController,
        publicOrigin,
        fetchFn: proxyFetch,
        onAuditIgnore: (info) => {
          console.warn(
            `[gateway][telegram] ignored inbound (reason=${info.reason}, sender=${info.senderId})`,
          );
        },
      });
      adapters.push(telegramAdapter);
    }
  }

  const barkPushUrl = process.env.BARK_PUSH_URL?.trim();
  if (barkPushUrl) {
    adapters.push(
      new BarkChannelAdapter({
        pushUrl: barkPushUrl,
        publicOrigin,
        group: process.env.BARK_GROUP?.trim() || 'Neeko',
        fetchFn: proxyFetch,
      }),
    );
  }

  const channelHub = new ChannelHub({
    adapters,
    brainTransport: transport,
    publicOrigin,
    onLog: (line) => console.log(`[gateway][channels] ${line}`),
  });

  const cronPatrol = new CronPatrolService({
    brainTransport: transport,
    timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
  });

  const emailProxy = createEmailProxyFromEnv();
  const server = new GatewayServer({
    brainTransport: transport,
    internalToken,
    host,
    port,
    ownerAuth,
    clientDistDir: process.env.NEEKO_CLIENT_DIST_DIR?.trim() || undefined,
    emailProxy,
    githubWebhookSecret: process.env.NEEKO_GITHUB_WEBHOOK_SECRET?.trim() || undefined,
    emailWebhookSecret: process.env.NEEKO_EMAIL_WEBHOOK_SECRET?.trim() || undefined,
    onCronPatrol: (request) => cronPatrol.handle(request),
    onBrainDeltaEvents: async (events) => {
      await channelHub.handleBrainDeltaEvents(events);
    },
    onExtraRoute: async (req, res, url) => {
      if (
        feishuWebhookReceiver &&
        (req.method ?? 'GET') === 'POST' &&
        url.pathname === '/api/feishu/events'
      ) {
        await feishuWebhookReceiver.handleEventsRequest(req, res);
        return true;
      }
      if (
        feishuWebhookReceiver &&
        (req.method ?? 'GET') === 'POST' &&
        url.pathname === '/api/feishu/cards'
      ) {
        await feishuWebhookReceiver.handleCardsRequest(req, res);
        return true;
      }
      if (
        telegramAdapter &&
        (req.method ?? 'GET') === 'POST' &&
        url.pathname === '/api/channels/telegram/webhook'
      ) {
        await telegramAdapter.handleWebhookRequest(req, res);
        return true;
      }
      return false;
    },
  });

  const patrolEnabled =
    !singleBoxMode &&
    (process.env.NEEKO_PATROL_ENABLED === 'true' ||
      (wakeMode === 'instabox' && process.env.NEEKO_PATROL_ENABLED !== 'false'));
  const patrolScheduler = patrolEnabled
    ? new GatewayPatrolScheduler({
        brainTransport: transport,
        timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
        intervalMinutes: Number(process.env.NEEKO_PATROL_INTERVAL_MINUTES ?? 60),
      })
    : null;

  const addr = await server.start();
  await channelHub.start();
  patrolScheduler?.start();
  const feishuEnabled = feishuAdapter !== null;
  const barkEnabled = adapters.some((adapter) => adapter.channelId === 'bark');
  const channelSummary = [
    `feishu=${feishuEnabled ? `enabled(${feishuConnectionMode})` : 'disabled'}`,
    `telegram=${telegramAdapter ? `enabled(${telegramAdapter.deliveryMode})` : 'disabled'}`,
    `bark=${barkEnabled ? 'enabled' : 'disabled'}`,
    `emailProxy=${emailProxy ? 'enabled' : 'disabled'}`,
  ].join(', ');
  console.log(
    `[gateway] Listening on ${addr.url} (brain=${brainUrl}, wake=${wakeMode}, auth=${ownerAuth.authRequired}, patrol=${Boolean(patrolScheduler)}, singleBox=${singleBoxMode}, epoch=${server.serverEpoch})`,
  );
  console.log(`[gateway] channels: ${channelSummary}`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[gateway] Received ${signal}, closing...`);
    patrolScheduler?.stop();
    await channelHub.stop();
    await server.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[gateway] Fatal startup error:', err);
  process.exit(1);
});
