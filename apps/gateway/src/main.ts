import { HttpBrainTransport } from './brain-transport.js';
import { EmailProxyService, ImapSmtpEmailTransport } from './email-proxy.js';
import { GatewayServer } from './gateway-server.js';
import { resolveInternalToken } from './http-utils.js';
import { OwnerAuthManager } from './owner-auth.js';
import { GatewayPatrolScheduler } from './patrol-scheduler.js';
import { createProxyAwareFetch } from './proxy-fetch.js';
import { InstaBoxWakeController, LocalWakeController } from './wake-controller.js';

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
    ownerAccessToken: process.env.NEEKO_OWNER_ACCESS_TOKEN,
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
  });

  const patrolEnabled =
    process.env.NEEKO_PATROL_ENABLED === 'true' ||
    (wakeMode === 'instabox' && process.env.NEEKO_PATROL_ENABLED !== 'false');
  const patrolScheduler = patrolEnabled
    ? new GatewayPatrolScheduler({
        brainTransport: transport,
        timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
        intervalMinutes: Number(process.env.NEEKO_PATROL_INTERVAL_MINUTES ?? 60),
      })
    : null;

  const addr = await server.start();
  patrolScheduler?.start();
  console.log(
    `[gateway] Listening on ${addr.url} (brain=${brainUrl}, wake=${wakeMode}, auth=${ownerAuth.authRequired}, emailProxy=${Boolean(emailProxy)}, patrol=${Boolean(patrolScheduler)}, epoch=${server.serverEpoch})`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[gateway] Received ${signal}, closing...`);
    patrolScheduler?.stop();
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
