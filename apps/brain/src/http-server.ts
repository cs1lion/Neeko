import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  EmotionMomentTypeSchema,
  FastRecallRequestSchema,
  FastRecallResponseSchema,
  InboxEventSchema,
  SetLlmModelRequestSchema,
  SimulateEventRequestSchema,
  type LlmModelSelectionState,
  type SelfEvoTriggerInput,
} from '@neeko/protocol';
import { z } from 'zod';
import type { ModelPoolSnapshot } from '@neeko/model-pool';
import {
  DEFAULT_PROACTIVE_COOLDOWN_MS,
  DEFAULT_PROACTIVE_DAILY_CAP,
  QUIET_HOUR_END,
  QUIET_HOUR_START,
  computeMoodResidue,
  getProactiveGateStatus,
  groupSelfProfileEntriesByAxis,
  listProfileHistory,
  type MoodResidue,
  type ProactiveGateStatus,
  type ProfileHistoryEntry,
  type SelfProfileAxis,
  type SelfProfileEntry,
} from '@neeko/memory';
import type { GovernedBrain, SelfAwarenessView } from './governed-brain.js';
import type { SelfEvoOrchestrator } from './self-evo-orchestrator.js';
import type { HostInitSummary } from './host-registry.js';
import type {
  AlertRecordState,
  ApprovalForwardAlertsListResult,
  RetryApprovalForwardAlertResult,
  TrustedManualRetryAuthContext,
} from './remote-task-coordinator.js';
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  readJsonBody,
  sendJson,
  verifyInternalToken,
  verifyOwnerToken,
} from './http-utils.js';

export interface BrainHttpServerOptions {
  readonly brain: GovernedBrain;
  readonly downloadArtifact?: (jobId: string, file: string) => Promise<Buffer | null>;
  /** Root dir holding generated media artifacts (`<mediaArtifactsRoot>/<jobId>/<file>`). */
  readonly mediaArtifactsRoot?: string;
  readonly internalToken: string;
  /** T2 owner control-plane credential; when set, A+B mutation routes require it. */
  readonly ownerToken?: string;
  readonly host?: string;
  readonly port?: number;
  readonly onShutdown?: () => Promise<void> | void;
  /** Owner-operated self-evolution control plane; null when live ports are not wired. */
  readonly selfEvo?: SelfEvoOrchestrator | null;
  /** Optional secret-free quota-pool snapshot callback for `/internal/quota`. */
  readonly getQuotaSnapshot?: () => ModelPoolSnapshot | null | Promise<ModelPoolSnapshot | null>;
  /** Optional secret-free AI model selection view for `GET /internal/models`. */
  readonly getModelSelection?: () => LlmModelSelectionState | Promise<LlmModelSelectionState>;
  /** Optional owner setter for preferred AI model (`POST /internal/models`). */
  readonly setPreferredModel?: (
    model: string | null,
  ) => LlmModelSelectionState | Promise<LlmModelSelectionState>;
  /** Reconnect offline MCP hosts; `force: true` bypasses the retry throttle. */
  readonly onReconnectHosts?: (force: boolean) => Promise<readonly HostInitSummary[]>;
  /** REV-R2-02: read-only approval-forward alert inspection callback. */
  readonly listApprovalForwardAlerts?: (filter?: {
    readonly state?: AlertRecordState;
  }) => ApprovalForwardAlertsListResult | Promise<ApprovalForwardAlertsListResult>;
  /** REV-R2-02: authorized manual retry callback (caller receives fixed service identity). */
  readonly retryApprovalForwardAlert?: (
    approvalId: string,
    options: {
      readonly auth: TrustedManualRetryAuthContext;
      readonly reason?: string;
    },
  ) => RetryApprovalForwardAlertResult | Promise<RetryApprovalForwardAlertResult>;
}

const VALID_APPROVAL_ALERT_STATES = new Set<string>([
  'pending_delivery',
  'dispatching',
  'handed_off',
  'delivery_failed',
  'superseded',
  'legacy_unverified',
]);

const ApprovalAlertRetryBodySchema = z
  .object({
    reason: z.string().max(300).optional(),
  })
  .default({});

const DebugEmotionBodySchema = z.object({
  action: z.enum(['trigger_moment', 'fast_forward_decay', 'reset']),
  momentType: EmotionMomentTypeSchema.optional(),
});

const SelfEvoProposeTriggerSchema = z
  .object({
    source: z.enum(['owner_instruction', 'telemetry_aggregate']).optional(),
    summary: z.string().min(1).max(4_000),
    metricKey: z.string().min(1).max(200).optional(),
  })
  .strict();

const SelfEvoProposeBodySchema = z
  .object({
    trigger: SelfEvoProposeTriggerSchema,
    title: z.string().min(1).max(256),
    summary: z.string().min(1).max(4_000),
    targetPaths: z.array(z.string().min(1)).min(1).max(20),
  })
  .strict();

function deriveSelfEvoTrigger(
  trigger: z.infer<typeof SelfEvoProposeTriggerSchema>,
): SelfEvoTriggerInput {
  const source = trigger.source ?? 'owner_instruction';
  const metricKeyField = trigger.metricKey !== undefined ? { metricKey: trigger.metricKey } : {};
  if (source === 'owner_instruction') {
    return {
      source,
      trustLevel: 'owner_trusted',
      tainted: false,
      summary: trigger.summary,
      ...metricKeyField,
    };
  }
  return {
    source: 'telemetry_aggregate',
    trustLevel: 'system_aggregate',
    tainted: false,
    anonymized: true,
    summary: trigger.summary,
    ...metricKeyField,
  };
}

const SelfEvoStartBodySchema = z
  .object({
    approvalId: z.string().min(1).optional(),
  })
  .strict()
  .default({});

const SelfEvoOpenPrBodySchema = z.object({
  changedPaths: z.array(z.string().min(1)).max(100).optional(),
  deterministicVerifyPassed: z.boolean().optional(),
  worktreeIsolated: z.boolean(),
  targetBranch: z.string().min(1),
  costUsdMicros: z.number().int().min(0),
  body: z.string().max(60_000).optional(),
  verificationGates: z
    .object({
      passed: z.number().int().min(0),
      total: z.number().int().min(0),
    })
    .optional(),
});

const SelfEvoAbortBodySchema = z.object({
  reason: z.string().min(1).max(500).default('owner_aborted'),
  recordCooldown: z.boolean().optional(),
});

const SelfEvoMarkMergedBodySchema = z.object({
  prNumber: z.number().int().positive(),
  prUrl: z.string().min(1).max(2_000),
});

const SelfEvoMarkDeployedVerifiedBodySchema = z.object({
  postDeployVerifyPassed: z.boolean(),
});

function safeDecodePathParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
}

/**
 * T2 owner-credential gate: exactly the approved A-class self-evo writes and
 * B-class Brain control-plane writes. Data-plane POSTs (fast-recall, tick,
 * inbox, inbox cancel) and all GET routes are intentionally absent.
 */
function isOwnerProtectedMutationRoute(method: string, pathname: string): boolean {
  if (method !== 'POST') {
    return false;
  }
  if (pathname === '/internal/self-evo/propose') {
    return true;
  }
  if (
    /^\/internal\/self-evo\/runs\/[^/]+\/(?:start|open-pr|mark-merged|mark-deployed-verified|abort)$/.test(
      pathname,
    )
  ) {
    return true;
  }
  if (
    pathname === '/internal/models' ||
    pathname === '/internal/simulate' ||
    pathname === '/internal/debug/emotion' ||
    pathname === '/internal/debug/dreaming' ||
    pathname === '/internal/hosts/reconnect' ||
    pathname === '/internal/shutdown'
  ) {
    return true;
  }
  return /^\/internal\/approval-forward-alerts\/[^/]+\/retry$/.test(pathname);
}

export interface SelfAwarenessHttpResponse extends SelfAwarenessView {
  readonly entriesByAxis: Readonly<Record<SelfProfileAxis, readonly SelfProfileEntry[]>>;
  readonly residue: MoodResidue | null;
  readonly gateStatus: ProactiveGateStatus;
  readonly profileHistory: readonly ProfileHistoryEntry[];
}

export class BrainHttpServer {
  private readonly brain: GovernedBrain;
  private readonly downloadArtifact: BrainHttpServerOptions['downloadArtifact'];
  private readonly mediaArtifactsRoot: string | null;
  private readonly internalToken: string;
  private readonly ownerToken: string | null;
  private readonly host: string;
  private readonly port: number;
  private readonly onShutdown?: () => Promise<void> | void;
  private readonly selfEvo: SelfEvoOrchestrator | null;
  private readonly getQuotaSnapshot?: () => ModelPoolSnapshot | null | Promise<ModelPoolSnapshot | null>;
  private readonly getModelSelection?: () => LlmModelSelectionState | Promise<LlmModelSelectionState>;
  private readonly setPreferredModel?: (
    model: string | null,
  ) => LlmModelSelectionState | Promise<LlmModelSelectionState>;
  private readonly onReconnectHosts?: (force: boolean) => Promise<readonly HostInitSummary[]>;
  private readonly listApprovalForwardAlerts?: BrainHttpServerOptions['listApprovalForwardAlerts'];
  private readonly retryApprovalForwardAlert?: BrainHttpServerOptions['retryApprovalForwardAlert'];
  private server: http.Server | null = null;

  constructor(options: BrainHttpServerOptions) {
    this.brain = options.brain;
    this.downloadArtifact = options.downloadArtifact;
    this.mediaArtifactsRoot = options.mediaArtifactsRoot
      ? path.resolve(options.mediaArtifactsRoot)
      : null;
    this.internalToken = options.internalToken;
    this.ownerToken =
      typeof options.ownerToken === 'string' && options.ownerToken.length > 0
        ? options.ownerToken
        : null;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 4101;
    this.onShutdown = options.onShutdown;
    this.selfEvo = options.selfEvo ?? null;
    this.getQuotaSnapshot = options.getQuotaSnapshot;
    this.getModelSelection = options.getModelSelection;
    this.setPreferredModel = options.setPreferredModel;
    this.onReconnectHosts = options.onReconnectHosts;
    this.listApprovalForwardAlerts = options.listApprovalForwardAlerts;
    this.retryApprovalForwardAlert = options.retryApprovalForwardAlert;
  }

  public async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.server) {
      const addr = this.server.address() as AddressInfo;
      return { host: this.host, port: addr.port, url: `http://${this.host}:${addr.port}` };
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const addr = server.address() as AddressInfo;
    return {
      host: this.host,
      port: addr.port,
      url: `http://${this.host}:${addr.port}`,
    };
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    srv.closeIdleConnections?.();
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';

      if (!verifyInternalToken(req.headers['x-neeko-internal-token'], this.internalToken)) {
        console.warn(
          `[brain][http] unauthorized internal request method=${method} path=${url.pathname}`,
        );
        sendJson(res, 401, { error: 'Unauthorized internal request' });
        return;
      }

      if (
        this.ownerToken &&
        isOwnerProtectedMutationRoute(method, url.pathname) &&
        !verifyOwnerToken(req.headers['x-neeko-owner-token'], this.ownerToken)
      ) {
        // Never log the received or expected owner token value.
        console.warn(
          `[brain][http] unauthorized owner control-plane request method=${method} path=${url.pathname}`,
        );
        sendJson(res, 401, { error: 'Unauthorized owner credential' });
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/health') {
        const health = await this.brain.getHealthStatus();
        sendJson(res, 200, health);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/quota') {
        const snapshot = (await this.getQuotaSnapshot?.()) ?? null;
        sendJson(res, 200, {
          enabled: snapshot !== null,
          snapshot,
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/models') {
        const state: LlmModelSelectionState = (await this.getModelSelection?.()) ?? {
          poolEnabled: false,
          selectedModel: null,
          activeModel: null,
          fallbackActive: false,
          models: [],
        };
        sendJson(res, 200, state);
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/models') {
        if (!this.setPreferredModel) {
          sendJson(res, 409, { error: 'Model pool is not enabled' });
          return;
        }
        const parsed = SetLlmModelRequestSchema.parse(await readJsonBody(req));
        try {
          const state = await this.setPreferredModel(parsed.model);
          sendJson(res, 200, state);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : 'Invalid model selection',
          });
        }
        return;
      }

      const artifact = /^\/internal\/artifacts\/(job_\d+_[a-f0-9]{8})\/(changes\.patch|verification\.json)$/.exec(url.pathname);
      if (method === 'GET' && artifact) {
        const bytes = await this.downloadArtifact?.(artifact[1]!, artifact[2]!).catch(() => null);
        if (!bytes) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'content-length': bytes.length,
        }).end(bytes);
        return;
      }

      const mediaArtifact =
        /^\/internal\/artifacts\/media\/(job_\d+_[a-f0-9]{8})\/([a-zA-Z0-9._-]+\.(?:mp4|webm|png|jpg|jpeg|webp))$/.exec(
          url.pathname,
        );
      if (method === 'GET' && mediaArtifact) {
        const jobId = mediaArtifact[1]!;
        const fileName = mediaArtifact[2]!;
        if (!this.mediaArtifactsRoot || fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
          res.writeHead(404).end();
          return;
        }
        try {
          const rootReal = await fsPromises.realpath(this.mediaArtifactsRoot);
          const candidate = path.join(rootReal, jobId, fileName);
          const stat = await fsPromises.lstat(candidate);
          const maxBytes = 100 * 1024 * 1024;
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > maxBytes) {
            res.writeHead(404).end();
            return;
          }
          const fileReal = await fsPromises.realpath(candidate);
          if (!fileReal.startsWith(`${rootReal}${path.sep}`)) {
            res.writeHead(404).end();
            return;
          }
          const ext = path.extname(fileName).toLowerCase();
          const contentType =
            ext === '.mp4'
              ? 'video/mp4'
              : ext === '.webm'
                ? 'video/webm'
                : ext === '.png'
                  ? 'image/png'
                  : ext === '.webp'
                    ? 'image/webp'
                    : 'image/jpeg';
          res.writeHead(200, {
            'content-type': contentType,
            'content-length': String(stat.size),
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, no-store',
          });
          const stream = fs.createReadStream(fileReal);
          stream.on('error', () => {
            if (!res.headersSent) {
              res.writeHead(500).end();
            } else if (!res.writableEnded) {
              res.end();
            }
          });
          res.once('close', () => {
            stream.destroy();
          });
          stream.pipe(res);
        } catch {
          res.writeHead(404).end();
        }
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/snapshot') {
        const snapshot = await this.brain.getSnapshot();
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/desk-brief') {
        const brief = await this.brain.getDeskBrief();
        sendJson(res, 200, brief);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/voice/context') {
        const ctx = await this.brain.getVoiceContext();
        sendJson(res, 200, ctx);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/self-awareness') {
        const view = await this.buildSelfAwarenessResponse();
        sendJson(res, 200, view);
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/mind/fast-recall') {
        const body = FastRecallRequestSchema.parse(await readJsonBody(req));
        const result = await this.brain.fastRecall(body);
        sendJson(res, 200, FastRecallResponseSchema.parse(result));
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/inbox') {
        const body = await readJsonBody(req);
        const event = InboxEventSchema.parse(body);
        const result = await this.brain.enqueueEvent(event, { scheduleFlush: true });
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (
        method === 'POST' &&
        url.pathname.startsWith('/internal/inbox/') &&
        url.pathname.endsWith('/cancel')
      ) {
        const rawId = url.pathname.slice('/internal/inbox/'.length, -'/cancel'.length);
        const eventId = safeDecodePathParam(rawId);
        if (!eventId || eventId.includes('/')) {
          sendJson(res, 400, { error: 'Invalid inbox event id' });
          return;
        }
        const result = this.brain.cancelEvent(eventId);
        sendJson(res, 200, { ok: true, eventId, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/simulate') {
        const body = await readJsonBody(req);
        const simReq = SimulateEventRequestSchema.parse(body);
        const result = await this.brain.simulateScenario(simReq, { scheduleFlush: true });
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/debug/emotion') {
        const body = await readJsonBody(req);
        const parsed = DebugEmotionBodySchema.parse(body);
        const result = await this.brain.applyEmotionDebug(parsed);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/debug/dreaming') {
        await readJsonBody(req);
        const result = await this.brain.simulateScenario(
          { scenario: 'nightly_dreaming' },
          { scheduleFlush: true },
        );
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/hosts/reconnect') {
        const hosts = (await this.onReconnectHosts?.(true)) ?? [];
        sendJson(res, 200, { ok: true, hosts });
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/approval-forward-alerts') {
        const stateParam = url.searchParams.get('state');
        if (stateParam !== null && !VALID_APPROVAL_ALERT_STATES.has(stateParam)) {
          sendJson(res, 400, { error: 'Invalid alert state filter' });
          return;
        }
        if (!this.listApprovalForwardAlerts) {
          sendJson(res, 503, {
            ledgerStatus: 'storage_error',
            errorCategory: 'existence_check_unavailable',
          });
          return;
        }
        try {
          const result = await this.listApprovalForwardAlerts(
            stateParam ? { state: stateParam as AlertRecordState } : undefined,
          );
          switch (result.ledgerStatus) {
            case 'ok':
            case 'missing':
              sendJson(res, 200, {
                ledgerStatus: result.ledgerStatus,
                alerts: result.alerts,
              });
              return;
            case 'corrupt_ledger':
            case 'storage_error':
              sendJson(res, 503, {
                ledgerStatus: result.ledgerStatus,
                errorCategory: result.errorCategory,
              });
              return;
          }
        } catch {
          sendJson(res, 503, {
            ledgerStatus: 'storage_error',
            errorCategory: 'ledger_storage_error',
          });
        }
        return;
      }

      if (
        method === 'POST' &&
        url.pathname.startsWith('/internal/approval-forward-alerts/') &&
        url.pathname.endsWith('/retry')
      ) {
        const rawId = url.pathname.slice(
          '/internal/approval-forward-alerts/'.length,
          -'/retry'.length,
        );
        const approvalId = safeDecodePathParam(rawId);
        if (!approvalId || approvalId.includes('/') || /[\x00-\x1f\x7f]/.test(approvalId)) {
          sendJson(res, 400, { error: 'Invalid approval id' });
          return;
        }
        const body = ApprovalAlertRetryBodySchema.parse(await readJsonBody(req));
        if (!this.retryApprovalForwardAlert) {
          sendJson(res, 503, {
            ok: false,
            status: 'storage_error',
            approvalId,
            errorCategory: 'existence_check_unavailable',
          });
          return;
        }
        // RR-R3-02: shared internal token cannot identify individual human operators.
        // Never trust `operator` from request body; always bind fixed service identity.
        const auth: TrustedManualRetryAuthContext = {
          actorId: 'internal_service_token',
          authSource: 'x-neeko-internal-token',
        };
        try {
          const result = await this.retryApprovalForwardAlert(approvalId, {
            auth,
            ...(body.reason !== undefined ? { reason: body.reason } : {}),
          });
          if (result.status === 'rearmed') {
            sendJson(res, 200, {
              ok: true,
              ...result,
              deliveryBoundary: 'pending_delivery_only_not_user_visible',
            });
            return;
          }
          if (result.status === 'not_found') {
            sendJson(res, 404, { ok: false, ...result });
            return;
          }
          if (result.status === 'not_retryable' || result.status === 'conflict') {
            sendJson(res, 409, { ok: false, ...result });
            return;
          }
          sendJson(res, 503, {
            ok: false,
            status: result.status,
            approvalId: result.approvalId,
            errorCategory: result.errorCategory,
          });
        } catch {
          sendJson(res, 503, {
            ok: false,
            status: 'storage_error',
            approvalId,
            errorCategory: 'ledger_storage_error',
          });
        }
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/tick') {
        await this.onReconnectHosts?.(false);
        await this.brain.tick();
        await this.brain.flush();
        sendJson(res, 200, { ok: true, id: crypto.randomUUID() });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/shutdown') {
        sendJson(res, 202, { ok: true, shuttingDown: true });
        if (this.onShutdown) {
          queueMicrotask(() => {
            void this.onShutdown?.();
          });
        }
        return;
      }

      if (url.pathname === '/internal/self-evo' || url.pathname.startsWith('/internal/self-evo/')) {
        const selfEvo = this.selfEvo;
        if (!selfEvo) {
          sendJson(res, 503, { error: 'self_evo_not_wired' });
          return;
        }

        if (method === 'GET' && url.pathname === '/internal/self-evo/runs') {
          sendJson(res, 200, { runs: selfEvo.listRuns() });
          return;
        }

        if (method === 'POST' && url.pathname === '/internal/self-evo/propose') {
          const body = SelfEvoProposeBodySchema.parse(await readJsonBody(req));
          try {
            const result = selfEvo.detectAndPropose({
              trigger: deriveSelfEvoTrigger(body.trigger),
              title: body.title,
              summary: body.summary,
              targetPaths: body.targetPaths,
            });
            sendJson(res, result.accepted ? 202 : 200, result);
          } catch (err) {
            sendJson(res, 409, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        const runPrefix = '/internal/self-evo/runs/';
        if (url.pathname.startsWith(runPrefix)) {
          const rest = url.pathname.slice(runPrefix.length);
          const slash = rest.indexOf('/');
          const runId = safeDecodePathParam(slash === -1 ? rest : rest.slice(0, slash));
          const action = slash === -1 ? '' : rest.slice(slash + 1);
          if (!runId || runId.includes('/')) {
            sendJson(res, 400, { error: 'Invalid self-evo run id' });
            return;
          }

          try {
            if (method === 'GET' && action === '') {
              const run = selfEvo.getRun(runId);
              if (!run) {
                sendJson(res, 404, { error: 'self_evo_run_not_found' });
                return;
              }
              sendJson(res, 200, run);
              return;
            }

            if (method === 'POST' && action === 'start') {
              const body = SelfEvoStartBodySchema.parse(await readJsonBody(req));
              const run = await selfEvo.startDevRun(
                runId,
                body.approvalId !== undefined ? { approvalId: body.approvalId } : undefined,
              );
              sendJson(res, 202, run);
              return;
            }

            if (method === 'POST' && action === 'open-pr') {
              const body = SelfEvoOpenPrBodySchema.parse(await readJsonBody(req));
              const run = await selfEvo.openPullRequest(runId, body);
              sendJson(res, 201, run);
              return;
            }

            if (method === 'POST' && action === 'mark-merged') {
              const body = SelfEvoMarkMergedBodySchema.parse(await readJsonBody(req));
              const run = selfEvo.markMerged(runId, body);
              sendJson(res, 200, run);
              return;
            }

            if (method === 'POST' && action === 'mark-deployed-verified') {
              const body = SelfEvoMarkDeployedVerifiedBodySchema.parse(await readJsonBody(req));
              const run = selfEvo.markDeployedVerified(runId, body);
              sendJson(res, 200, run);
              return;
            }

            if (method === 'POST' && action === 'abort') {
              const body = SelfEvoAbortBodySchema.parse(await readJsonBody(req));
              const run = selfEvo.abortRun(runId, body.reason, {
                recordCooldown: body.recordCooldown,
              });
              sendJson(res, 200, run);
              return;
            }
          } catch (err) {
            if (err instanceof PayloadTooLargeError || err instanceof InvalidJsonBodyError || err instanceof z.ZodError) {
              throw err;
            }
            sendJson(res, 409, { error: err instanceof Error ? err.message : String(err) });
            return;
          }
        }

        sendJson(res, 404, { error: 'Not Found' });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof InvalidJsonBodyError || err instanceof z.ZodError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
  }

  private async buildSelfAwarenessResponse(): Promise<SelfAwarenessHttpResponse> {
    const view = await this.brain.getSelfAwarenessView();
    const entriesByAxis = groupSelfProfileEntriesByAxis(view.profile.entries);
    const store = typeof this.brain.getStore === 'function' ? this.brain.getStore() : null;

    let residue: MoodResidue | null = view.introspection.mood.residue ?? null;
    if (residue === null && typeof this.brain.getSnapshot === 'function') {
      const snapshot = await this.brain.getSnapshot();
      residue = computeMoodResidue(snapshot.emotionState);
    }

    const profileHistory: readonly ProfileHistoryEntry[] = store
      ? listProfileHistory({
          repository: store,
          characterId: view.profile.characterId,
        })
      : [];

    const rawGateStatus = store
      ? getProactiveGateStatus({
          repository: store,
          nowIso: view.generatedAt,
        })
      : null;

    const gateStatus: ProactiveGateStatus = rawGateStatus
      ? {
          ...rawGateStatus,
          allowed: view.gate.allowed,
          reason: view.gate.reason,
          ...(view.gate.nextAllowedAtIso
            ? { nextAllowedAtIso: view.gate.nextAllowedAtIso }
            : {}),
          quietHours: {
            ...rawGateStatus.quietHours,
            active: view.gate.reason === 'quiet_hours' || rawGateStatus.quietHours.active,
          },
        }
      : {
          allowed: view.gate.allowed,
          reason: view.gate.reason,
          ...(view.gate.nextAllowedAtIso
            ? { nextAllowedAtIso: view.gate.nextAllowedAtIso }
            : {}),
          usedToday: 0,
          dailyCap: DEFAULT_PROACTIVE_DAILY_CAP,
          remainingToday: DEFAULT_PROACTIVE_DAILY_CAP,
          cooldownMs: DEFAULT_PROACTIVE_COOLDOWN_MS,
          quietHours: {
            startHour: QUIET_HOUR_START,
            endHour: QUIET_HOUR_END,
            active: view.gate.reason === 'quiet_hours',
            timezone: 'Asia/Shanghai',
          },
          lastProactiveAtIso: null,
        };

    return {
      ...view,
      entriesByAxis,
      residue,
      gateStatus,
      profileHistory,
    };
  }
}
