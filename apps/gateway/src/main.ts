import path from 'node:path';
import { initTelemetry } from '@neeko/telemetry';
import type { BrainWakeController } from '@neeko/protocol';
import { HttpBrainTransport, type BrainTransport } from './brain-transport.js';
import { BarkChannelAdapter } from './channels/bark-adapter.js';
import { ChannelHub, type LifecycleChannelAdapter } from './channels/channel-hub.js';
import {
  FeishuChannelAdapter,
  LarkSdkFeishuTransport,
  type FeishuReportCardInput,
  type FeishuReportCardTemplate,
} from './channels/feishu-adapter.js';
import { TelegramChannelAdapter } from './channels/telegram-adapter.js';
import { CronPatrolService } from './cron-patrol.js';
import { EmailProxyService, ImapSmtpEmailTransport } from './email-proxy.js';
import { FeishuWebhookReceiver } from './feishu-webhook.js';
import { GatewayServer, parseMcpCallbackSecretsByHost } from './gateway-server.js';
import {
  asRecord,
  InvalidJsonBodyError,
  PayloadTooLargeError,
  readJsonBody,
  resolveInternalToken,
  sendJson,
  verifyInternalAuthorization,
} from './http-utils.js';
import { OwnerAuthManager } from './owner-auth.js';
import { GatewayPatrolScheduler } from './patrol-scheduler.js';
import { createProxyAwareFetch } from './proxy-fetch.js';
import { AliyunParaformerAsrAdapter } from './voice/asr-paraformer.js';
import { VoiceBudgetTracker } from './voice/budget-tracker.js';
import { createFastDecisionProviderFromEnv } from './voice/fast-decision-provider.js';
import { OpenAiFastVoiceLlmClient } from './voice/fast-voice-llm.js';
import { FishAudioTtsStreamProvider, DEFAULT_FISH_SPEED } from './voice/tts-fish.js';
import { MiniMaxTtsStreamProvider } from './voice/tts-minimax.js';
import { synthesizeTextToOpus } from './voice/opus-transcoder.js';
import { VoiceSessionCoordinator } from './voice/voice-coordinator.js';
import { InstaBoxWakeController, LocalWakeController } from './wake-controller.js';
import {
  loadRepoEnvFileForLocalRun,
  repoRootFromModule,
  resolveRepoDataDir,
} from './env-file.js';
import { parsePositiveNumberEnv } from './env-parse.js';

export { parsePositiveNumberEnv };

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
      imapPort: parsePositiveNumberEnv(process.env.NEEKO_IMAP_PORT, 993, 1),
      imapSecure: process.env.NEEKO_IMAP_SECURE !== 'false',
      imapUser,
      imapPass,
      smtpHost,
      smtpPort: parsePositiveNumberEnv(process.env.NEEKO_SMTP_PORT, 465, 1),
      smtpSecure: process.env.NEEKO_SMTP_SECURE !== 'false',
      smtpUser,
      smtpPass,
      smtpFrom: process.env.NEEKO_SMTP_FROM?.trim() || smtpUser,
      vipSenders,
      vipKeywords: vipKeywords.length > 0 ? vipKeywords : undefined,
    }),
    hourlySendLimit: parsePositiveNumberEnv(process.env.NEEKO_EMAIL_MAX_SENDS_PER_HOUR, 5, 1),
  });
}

async function main(): Promise<void> {
  const telemetry = initTelemetry({ serviceName: 'neeko-gateway' });
  const port = parsePositiveNumberEnv(
    process.env.PORT?.trim() || process.env.NEEKO_GATEWAY_PORT,
    4100,
    1,
  );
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
    trustProxy:
      process.env.NEEKO_TRUST_PROXY === 'true' || process.env.NEEKO_TRUST_PROXY === '1',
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
    tracer: telemetry.tracer,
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

  const singleBoxMode = process.env.NEEKO_SINGLE_BOX_MODE === 'true';

  const ttsApiKey = process.env.NEEKO_TTS_API_KEY?.trim() || '';
  const ttsVendor = process.env.NEEKO_TTS_PROVIDER === 'fish' ? 'fish' : 'minimax';
  const ttsVoiceId = process.env.NEEKO_TTS_VOICE_ID?.trim() || 'female-shaonv';
  const ttsModel =
    ttsVendor === 'fish'
      ? process.env.NEEKO_FISH_MODEL?.trim() || 's2-pro'
      : process.env.NEEKO_TTS_MODEL?.trim() || 'speech-2.6-turbo';
  const sharedTtsProvider = ttsApiKey
    ? ttsVendor === 'fish'
      ? new FishAudioTtsStreamProvider({
          apiKey: ttsApiKey,
          model: ttsModel,
          wsUrl: process.env.NEEKO_TTS_WS_URL?.trim() || undefined,
          speed: parsePositiveNumberEnv(process.env.NEEKO_FISH_SPEED, DEFAULT_FISH_SPEED),
        })
      : new MiniMaxTtsStreamProvider({
          apiKey: ttsApiKey,
          transport: process.env.NEEKO_TTS_TRANSPORT === 'https' ? 'https' : 'wss',
          segmentProsody: process.env.NEEKO_MINIMAX_SEGMENT_PROSODY === 'true',
          firstSegmentWaitMs: 80,
          model: ttsModel,
          wsUrl: process.env.NEEKO_TTS_WS_URL?.trim() || undefined,
          httpUrl: process.env.NEEKO_TTS_HTTP_URL?.trim() || undefined,
          fetchFn: proxyFetch,
        })
    : null;

  if (feishuAppId && feishuAppSecret && feishuOwnerOpenId) {
    if (singleBoxMode && feishuConnectionMode !== 'webhook') {
      console.warn(
        '[gateway] Feishu is running in WebSocket (ws) mode while NEEKO_SINGLE_BOX_MODE=true; the persistent connection will prevent InstaBox 30m idle sleep (set FEISHU_CONNECTION_MODE=webhook for single-box sleep).',
      );
    }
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
      signMediaArtifactUrl: publicOrigin?.startsWith('https://')
        ? (jobId, fileName) => {
            const pathname = `/api/artifacts/media/${encodeURIComponent(jobId)}/${encodeURIComponent(fileName)}`;
            const sig = ownerAuth.createSignedArtifactToken(pathname);
            return `${publicOrigin.replace(/\/$/, '')}${pathname}?sig=${encodeURIComponent(sig)}`;
          }
        : undefined,
      defaultLiveViewUrl: process.env.NEEKO_SIMULAR_LIVE_VIEW_URL?.trim() || undefined,
      statusBoardStatePath: path.join(
        resolveRepoDataDir(process.env.NEEKO_DATA_DIR, repoRootFromModule(import.meta.url)),
        'feishu-status-board.json',
      ),
      synthesizeVoiceOpus: sharedTtsProvider
        ? (text, emotion) =>
            synthesizeTextToOpus(sharedTtsProvider, text, {
              voiceId: ttsVoiceId,
              model: ttsModel,
              sampleRateHz: 24_000,
              ...(emotion ? { emotion } : {}),
            })
        : undefined,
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

  let voiceCoordinator: VoiceSessionCoordinator | null = null;
  const voiceEnabled = process.env.NEEKO_VOICE_ENABLED === 'true';
  const asrApiKey = process.env.NEEKO_ASR_API_KEY?.trim() || '';
  const voiceLlmApiKey =
    process.env.NEEKO_VOICE_LLM_API_KEY?.trim() ||
    process.env.NEEKO_LLM_API_KEY?.trim() ||
    '';

  if (voiceEnabled && asrApiKey && sharedTtsProvider && voiceLlmApiKey) {
    const dataDir = resolveRepoDataDir(
      process.env.NEEKO_DATA_DIR,
      repoRootFromModule(import.meta.url),
    );
    const usagePath =
      process.env.NEEKO_VOICE_USAGE_PATH?.trim() || path.join(dataDir, 'voice-usage.json');
    const budgetTracker = new VoiceBudgetTracker({
      usageFilePath: usagePath,
      monthlyBudgetCny: parsePositiveNumberEnv(process.env.NEEKO_VOICE_MONTHLY_BUDGET_CNY, 50, 0.01),
      timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
    });
    await budgetTracker.init();

    const ttsProvider = sharedTtsProvider;

    const createAsrProvider = () =>
      new AliyunParaformerAsrAdapter({
        apiKey: asrApiKey,
        wsUrl: process.env.NEEKO_ASR_WS_URL?.trim() || undefined,
        model: process.env.NEEKO_ASR_MODEL?.trim() || 'paraformer-realtime-v2',
      });

    const maxReplyChars = parsePositiveNumberEnv(process.env.NEEKO_VOICE_MAX_REPLY_CHARS, 120, 1);
    const llmClient = new OpenAiFastVoiceLlmClient({
      textBaseUrl:
        process.env.NEEKO_VOICE_LLM_BASE_URL?.trim() ||
        process.env.NEEKO_LLM_BASE_URL?.trim() ||
        'https://api.deepseek.com/v1',
      textApiKey: voiceLlmApiKey,
      textModel:
        process.env.NEEKO_VOICE_LLM_MODEL?.trim() ||
        process.env.NEEKO_LLM_MODEL?.trim() ||
        'deepseek-chat',
      textDisableThinking:
        process.env.NEEKO_VOICE_LLM_DISABLE_THINKING !== undefined
          ? process.env.NEEKO_VOICE_LLM_DISABLE_THINKING === 'true'
          : undefined,
      visionBaseUrl: process.env.NEEKO_VOICE_VISION_BASE_URL?.trim() || undefined,
      visionApiKey: process.env.NEEKO_VOICE_VISION_API_KEY?.trim() || undefined,
      visionModel: process.env.NEEKO_VOICE_VISION_MODEL?.trim() || undefined,
      visionDisableThinking:
        process.env.NEEKO_VOICE_VISION_DISABLE_THINKING !== undefined
          ? process.env.NEEKO_VOICE_VISION_DISABLE_THINKING === 'true'
          : undefined,
      maxReplyChars,
      fetchFn: proxyFetch,
      tracer: telemetry.tracer,
      onLog: (line) => console.log(`[gateway][voice][llm] ${line}`),
    });

    const fastDecisionProvider = createFastDecisionProviderFromEnv(process.env, {
      fetchFn: proxyFetch,
      tracer: telemetry.tracer,
      onUsage: ({ vendor, inputTokens, cachedInputTokens }) => {
        budgetTracker.recordDecisionTokens(inputTokens, vendor, cachedInputTokens);
      },
      onLog: (line) => console.log(`[gateway][voice][fast-decision] ${line}`),
    });

    voiceCoordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: createAsrProvider,
      ttsProvider,
      llmClient,
      budgetTracker,
      fastDecisionProvider,
      tracer: telemetry.tracer,
      ttsVendor,
      ttsVoiceId,
      ttsModel,
      maxReplyChars,
      idleTimeoutMs: parsePositiveNumberEnv(process.env.NEEKO_VOICE_IDLE_TIMEOUT_MS, 300_000, 1_000),
      enableInstantCommands: process.env.NEEKO_VOICE_INSTANT_COMMANDS !== 'false',
      enablePartialPrewarm: process.env.NEEKO_VOICE_PARTIAL_PREWARM !== 'false',
      enableEarlyToolDispatch: process.env.NEEKO_VOICE_EARLY_TOOL_DISPATCH !== 'false',
      requireAddressedToAgent: process.env.NEEKO_FAST_DECISION_REQUIRE_ADDRESSED === 'true',
      enableAdaptiveEndpoint: process.env.NEEKO_VOICE_ADAPTIVE_ENDPOINT === 'true',
      onLog: (line) => console.log(`[gateway][voice] ${line}`),
    });
  } else if (voiceEnabled) {
    console.warn(
      '[gateway] NEEKO_VOICE_ENABLED=true but NEEKO_ASR_API_KEY / NEEKO_TTS_API_KEY / NEEKO_LLM_API_KEY is missing; /ws/voice pipeline disabled.',
    );
  }

  const cloudSleepMode = singleBoxMode || process.env.NEEKO_CLOUD_SLEEP_MODE === 'true';
  const wsIdleTimeoutMs =
    process.env.NEEKO_WS_IDLE_TIMEOUT_MS !== undefined
      ? Math.max(0, Number(process.env.NEEKO_WS_IDLE_TIMEOUT_MS) || 0)
      : cloudSleepMode
        ? 20 * 60_000
        : 0;

  const mcpCallbackSecretsByHost = parseMcpCallbackSecretsByHost(
    process.env.NEEKO_MCP_CALLBACK_SECRETS_JSON,
  );

  const server = new GatewayServer({
    brainTransport: transport,
    internalToken,
    host,
    port,
    wsIdleTimeoutMs,
    ownerAuth,
    clientDistDir: process.env.NEEKO_CLIENT_DIST_DIR?.trim() || undefined,
    emailProxy,
    githubWebhookSecret: process.env.NEEKO_GITHUB_WEBHOOK_SECRET?.trim() || undefined,
    emailWebhookSecret: process.env.NEEKO_EMAIL_WEBHOOK_SECRET?.trim() || undefined,
    mcpCallbackSecret: process.env.NEEKO_MCP_CALLBACK_SECRET?.trim() || undefined,
    mcpCallbackSecretsByHost,
    mcpCallbackMaxSkewMs: parsePositiveNumberEnv(process.env.NEEKO_MCP_CALLBACK_MAX_SKEW_MS, 300_000, 1_000),
    voiceHandler: voiceCoordinator ?? undefined,
    onCronPatrol: (request) => cronPatrol.handle(request),
    onBrainDeltaEvents: async (events) => {
      await channelHub.handleBrainDeltaEvents(events);
      await voiceCoordinator?.handleBrainDeltaEvents(events);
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
        (req.method ?? 'GET') === 'POST' &&
        url.pathname === '/api/channels/feishu/status-board'
      ) {
        const internalAuthorized = verifyInternalAuthorization(req.headers, internalToken);
        const ownerAuthorized =
          ownerAuth.isRequestAuthenticated(req) && ownerAuth.verifyCsrfForCookieWrite(req);
        if (!internalAuthorized && !ownerAuthorized) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return true;
        }
        if (!feishuAdapter) {
          sendJson(res, 503, { error: 'Feishu channel not enabled' });
          return true;
        }
        let body: Record<string, unknown> | null = null;
        try {
          body = asRecord(await readJsonBody(req));
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { error: err.message });
            return true;
          }
          if (err instanceof InvalidJsonBodyError) {
            sendJson(res, 400, { error: err.message });
            return true;
          }
          throw err;
        }
        const forceNew = body?.forceNew === true;
        const result = await feishuAdapter.refreshStatusBoard({ forceNew });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }
      if (
        (req.method ?? 'GET') === 'POST' &&
        url.pathname === '/api/channels/feishu/test-delivery'
      ) {
        const internalAuthorized = verifyInternalAuthorization(req.headers, internalToken);
        const ownerAuthorized =
          ownerAuth.isRequestAuthenticated(req) && ownerAuth.verifyCsrfForCookieWrite(req);
        if (!internalAuthorized && !ownerAuthorized) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return true;
        }
        if (!feishuAdapter) {
          sendJson(res, 503, { error: 'Feishu channel not enabled' });
          return true;
        }
        let body: Record<string, unknown> | null;
        try {
          body = asRecord(await readJsonBody(req));
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { error: err.message });
            return true;
          }
          if (err instanceof InvalidJsonBodyError) {
            sendJson(res, 400, { error: err.message });
            return true;
          }
          throw err;
        }
        if (!body) {
          sendJson(res, 400, { error: 'Expected JSON object body' });
          return true;
        }
        const cardRec = asRecord(body.card);
        let card: FeishuReportCardInput | undefined;
        if (cardRec) {
          const title = typeof cardRec.title === 'string' ? cardRec.title.trim() : '';
          const markdown = typeof cardRec.markdown === 'string' ? cardRec.markdown.trim() : '';
          if (!title || !markdown) {
            sendJson(res, 400, { error: 'card.title and card.markdown are required' });
            return true;
          }
          const tpl = typeof cardRec.template === 'string' ? cardRec.template.trim() : '';
          const validTemplates = new Set<FeishuReportCardTemplate>([
            'blue',
            'green',
            'purple',
            'orange',
            'indigo',
            'red',
          ]);
          const links = Array.isArray(cardRec.links)
            ? cardRec.links
                .map((item) => {
                  const r = asRecord(item);
                  const label = typeof r?.label === 'string' ? r.label.trim() : '';
                  const linkUrl = typeof r?.url === 'string' ? r.url.trim() : '';
                  return label && linkUrl ? { label, url: linkUrl } : null;
                })
                .filter((x): x is { label: string; url: string } => x !== null)
            : undefined;
          card = {
            title,
            markdown,
            ...(validTemplates.has(tpl as FeishuReportCardTemplate)
              ? { template: tpl as FeishuReportCardTemplate }
              : {}),
            ...(links && links.length > 0 ? { links } : {}),
          };
        }
        const voiceText =
          typeof body.voiceText === 'string' && body.voiceText.trim().length > 0
            ? body.voiceText.trim()
            : undefined;
        const voiceEmotion =
          typeof body.voiceEmotion === 'string' && body.voiceEmotion.trim().length > 0
            ? body.voiceEmotion.trim()
            : undefined;
        if (!card && !voiceText) {
          sendJson(res, 400, { error: 'At least one of card or voiceText is required' });
          return true;
        }
        const delivery = await feishuAdapter.sendRichDelivery({
          ...(card ? { card } : {}),
          ...(voiceText ? { voiceText } : {}),
          ...(voiceEmotion ? { voiceEmotion } : {}),
        });
        sendJson(res, 200, { ok: true, ...delivery });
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
        intervalMinutes: parsePositiveNumberEnv(process.env.NEEKO_PATROL_INTERVAL_MINUTES, 60, 1),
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
    await telemetry.shutdown().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[gateway] Fatal startup error:', err);
  process.exit(1);
});
