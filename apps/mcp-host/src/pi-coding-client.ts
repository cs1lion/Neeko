import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PI_CODING_TOOLS = ['read', 'edit', 'write', 'grep', 'find', 'ls'] as const;
export const RESEARCH_MCP_TOOL = 'mcp__neeko__research' as const;

export interface PiCodingOptions {
  readonly cwd: string;
  readonly stateDir: string;
  readonly modelId: string;
  readonly baseUrl: string;
  readonly researchUrl?: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
  readonly tools?: readonly string[];
  readonly onReady: (steer: (text: string) => Promise<boolean>) => void;
  readonly onProgress: (summary: string) => void;
}

const READY_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const MAX_STDERR_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 4_000;
const MAX_PROGRESS_CHARS = 1_000;
const WINDOWS = process.platform === 'win32';

function resolvePiCliEntry(): string {
  // Vitest SSR stubs `import.meta` without `.resolve`, so fall back to walking
  // parent directories for the workspace-installed package entrypoint.
  const meta = import.meta as ImportMeta & { resolve?: (specifier: string) => string };
  if (typeof meta.resolve === 'function') {
    const rpcEntry = fileURLToPath(meta.resolve('@earendil-works/pi-coding-agent/rpc-entry'));
    return path.join(path.dirname(rpcEntry), 'cli.js');
  }
  const rel = path.join('node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js');
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = path.join(dir, rel);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Unable to locate @earendil-works/pi-coding-agent/dist/bundle/cli.js');
}

function normalizeLoopbackUrl(value: string, label: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${label} must use http or https`);
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)) throw new Error(`${label} must be loopback`);
  if (url.username || url.password || url.search || url.hash) throw new Error(`${label} must not contain credentials or query`);
  return url.toString().replace(/\/$/, '');
}

function normalizeTools(tools: readonly string[] | undefined, enableResearch: boolean): string[] {
  const defaults = enableResearch ? [...DEFAULT_PI_CODING_TOOLS, RESEARCH_MCP_TOOL] : [...DEFAULT_PI_CODING_TOOLS];
  const list = tools ? [...tools] : defaults;
  if (list.length === 0 || list.some((t) => !/^[a-z][a-z0-9_-]*$/i.test(t))) {
    throw new Error('tools must be a non-empty list of valid tool identifiers');
  }
  return list;
}

function buildMinimalEnv(stateDir: string, tmpDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: stateDir, USERPROFILE: stateDir, TEMP: tmpDir, TMP: tmpDir,
    LANG: process.env.LANG || 'C.UTF-8', LC_ALL: process.env.LC_ALL || 'C.UTF-8',
    TZ: process.env.TZ || 'UTC', NODE_ENV: 'production',
    PI_CODING_AGENT_DIR: stateDir, PI_OFFLINE: '1',
  };
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  if (WINDOWS) {
    if (process.env.SystemRoot !== undefined) env.SystemRoot = process.env.SystemRoot;
    if (process.env.WINDIR !== undefined) env.WINDIR = process.env.WINDIR;
  }
  return env;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractAssistantText(message: Record<string, unknown>): string {
  const content = message.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((item): item is Record<string, unknown> => isRecord(item) && item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text as string)
    .join('');
}

function killProcessTree(child: ChildProcessByStdio<Writable, Readable, Readable>): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null || child.signalCode !== null) return;
  if (WINDOWS) {
    const killer = spawn(
      path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/T', '/F', '/PID', String(pid)],
      { windowsHide: true, stdio: 'ignore', env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {} },
    );
    killer.once('error', () => { try { child.kill('SIGKILL'); } catch { /* exited */ } });
    killer.once('close', (code) => { if (code && child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* exited */ } } });
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* exited */ } }
}

function attachLfJsonlReader(stream: Readable, onLine: (line: string) => void): () => void {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  const emit = (line: string): void => {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (clean.length > 0) onLine(clean);
  };
  const onData = (chunk: Buffer | string): void => {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let start = 0;
    for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
      emit(buffer + text.slice(start, nl));
      buffer = '';
      start = nl + 1;
    }
    buffer += text.slice(start);
  };
  const onEnd = (): void => {
    const tail = buffer + decoder.end();
    buffer = '';
    if (tail.length > 0) emit(tail);
  };
  stream.on('data', onData);
  stream.on('end', onEnd);
  return () => { stream.off('data', onData); stream.off('end', onEnd); };
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/**
 * Spawn `@earendil-works/pi-coding-agent` in isolated headless RPC mode against
 * the loopback `coding-meter` proxy. Uses strict LF-only JSONL framing and
 * rejects error/aborted/length assistant turns even when the CLI exits 0.
 */
export async function runPiCoding(o: PiCodingOptions): Promise<string> {
  if (!path.isAbsolute(o.cwd) || !path.isAbsolute(o.stateDir)) {
    throw new Error('cwd and stateDir must be absolute paths');
  }
  const baseUrl = normalizeLoopbackUrl(o.baseUrl, 'baseUrl');
  const researchUrl = o.researchUrl === undefined ? undefined : normalizeLoopbackUrl(o.researchUrl, 'researchUrl');
  const modelId = o.modelId.trim();
  if (!modelId || modelId.includes('#') || /\s/.test(modelId)) {
    throw new Error('modelId must identify one local model');
  }
  const tools = normalizeTools(o.tools, researchUrl !== undefined);
  const piCliEntry = resolvePiCliEntry();
  const tmpDir = path.join(o.stateDir, 'tmp');
  await mkdir(tmpDir, { recursive: true });
  await writeFile(
    path.join(o.stateDir, 'settings.json'),
    JSON.stringify({ defaultProjectTrust: 'never' }, null, 2),
    'utf8',
  );
  await writeFile(
    path.join(o.stateDir, 'models.json'),
    JSON.stringify({
      providers: {
        neeko: {
          baseUrl,
          api: 'openai-completions',
          apiKey: 'loopback-placeholder',
          authHeader: true,
          models: [{
            id: modelId,
            name: modelId,
            reasoning: false,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 16_384,
          }],
        },
      },
    }, null, 2),
    'utf8',
  );
  if (researchUrl !== undefined) {
    // Verified with pi-coding-agent@1.10.0: --no-extensions disables builtin:mcp
    // unless re-enabled via `-e builtin:mcp`, and exposure must be "direct" so
    // `mcp__neeko__research` reaches the model without enabling codemode.
    await writeFile(
      path.join(o.stateDir, 'mcp.json'),
      JSON.stringify({
        autoEnableCodemode: false,
        mcpServers: {
          neeko: {
            type: 'http',
            url: researchUrl,
            exposure: 'direct',
            protocol: 'auto',
          },
        },
      }, null, 2),
      'utf8',
    );
  }
  o.signal.throwIfAborted();

  const mcpFlags = researchUrl !== undefined ? ['-e', 'builtin:mcp'] : ['--no-mcp'];
  const args = [
    piCliEntry, '--mode', 'rpc',
    '--provider', 'neeko', '--model', modelId,
    '--no-approve', '--no-extensions', ...mcpFlags,
    '--no-skills', '--no-prompt-templates', '--no-themes',
    '--no-context-files', '--no-session',
    '--tools', tools.join(','),
  ];
  const child = spawn(process.execPath, args, {
    cwd: o.cwd,
    env: buildMinimalEnv(o.stateDir, tmpDir),
    shell: false,
    detached: !WINDOWS,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let spawnError: Error | undefined;
  let stderrTail = '';
  let closed = false;
  let stopping = false;
  let acceptSteer = false;
  let steerSeq = 0;
  let lastProgress = '';
  let lastAssistantText = '';
  let lastStopReason: string | undefined;
  let fatalError: string | undefined;
  const pendingTools = new Set<string>();
  const pendingResponses = new Map<string, {
    resolve: (record: Record<string, unknown>) => void;
    reject: (err: Error) => void;
  }>();

  let resolveSettled: ((reason: string) => void) | undefined;
  const settledPromise = new Promise<string>((resolve) => { resolveSettled = resolve; });
  const markSettled = (reason: string): void => {
    resolveSettled?.(reason);
    resolveSettled = undefined;
  };
  const rejectAllPending = (err: Error): void => {
    for (const waiter of pendingResponses.values()) waiter.reject(err);
    pendingResponses.clear();
  };

  child.once('error', (err) => {
    spawnError = err;
    fatalError ??= `spawn_error: ${err.message}`;
    rejectAllPending(err);
    markSettled('spawn_error');
  });
  child.stdin.on('error', () => { /* handled via exit/close */ });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-MAX_STDERR_CHARS);
  });

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('close', (code, signal) => {
      closed = true;
      acceptSteer = false;
      rejectAllPending(new Error(`pi_coding exited (${code ?? signal ?? 'unknown'})`));
      markSettled('closed');
      resolve({ code, signal });
    });
  });

  const stop = async (graceful: boolean): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => {
    acceptSteer = false;
    if (closed) return exited;
    if (!stopping) {
      stopping = true;
      if (graceful && child.stdin.writable) {
        child.stdin.end();
        const timer = setTimeout(() => killProcessTree(child), SHUTDOWN_TIMEOUT_MS);
        const result = await exited;
        clearTimeout(timer);
        return result;
      }
      if (child.stdin.writable) child.stdin.destroy();
      killProcessTree(child);
    }
    return exited;
  };

  const onAbort = (): void => {
    fatalError ??= o.signal.reason ? String(o.signal.reason) : 'cancelled';
    killProcessTree(child);
    markSettled('aborted');
  };
  o.signal.addEventListener('abort', onAbort, { once: true });

  const sendCommand = (record: Record<string, unknown>): boolean => {
    if (closed || stopping || !child.stdin.writable) return false;
    child.stdin.write(`${JSON.stringify(record)}\n`);
    return true;
  };

  const sendAndWait = (id: string, record: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closed || !child.stdin.writable) {
        reject(new Error('pi_coding stdin closed'));
        return;
      }
      const timer = setTimeout(() => {
        pendingResponses.delete(id);
        reject(new Error(`pi_coding RPC timeout waiting for ${String(record.type)}`));
      }, timeoutMs);
      pendingResponses.set(id, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      if (!sendCommand({ id, ...record })) {
        clearTimeout(timer);
        pendingResponses.delete(id);
        reject(new Error('pi_coding stdin unavailable'));
      }
    });

  const detachStdout = attachLfJsonlReader(child.stdout, (line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      fatalError ??= `pi_coding malformed JSONL: ${errorMessage(err)}`;
      killProcessTree(child);
      markSettled('malformed_jsonl');
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      fatalError ??= 'pi_coding emitted invalid RPC record';
      killProcessTree(child);
      markSettled('invalid_record');
      return;
    }
    if (parsed.type === 'response' && typeof parsed.id === 'string') {
      const waiter = pendingResponses.get(parsed.id);
      if (waiter) {
        pendingResponses.delete(parsed.id);
        waiter.resolve(parsed);
      }
      return;
    }
    if (parsed.type === 'tool_execution_start' && typeof parsed.toolCallId === 'string') {
      pendingTools.add(parsed.toolCallId);
      return;
    }
    if (parsed.type === 'tool_execution_end' && typeof parsed.toolCallId === 'string') {
      pendingTools.delete(parsed.toolCallId);
      return;
    }
    if (parsed.type === 'message_end' && isRecord(parsed.message) && parsed.message.role === 'assistant') {
      const stopReason = typeof parsed.message.stopReason === 'string' ? parsed.message.stopReason : undefined;
      lastStopReason = stopReason;
      if (stopReason === 'error' || stopReason === 'aborted' || stopReason === 'length') {
        const detail = typeof parsed.message.errorMessage === 'string' && parsed.message.errorMessage.trim()
          ? parsed.message.errorMessage.trim()
          : `assistant turn stopReason=${stopReason}`;
        fatalError ??= detail;
      }
      const text = extractAssistantText(parsed.message).trim();
      if (text) {
        lastAssistantText = text;
        if (text !== lastProgress) {
          lastProgress = text;
          o.onProgress(text.slice(-MAX_PROGRESS_CHARS));
        }
      }
      return;
    }
    if (parsed.type === 'agent_settled') {
      if (parsed.aborted === true) fatalError ??= 'pi_coding_aborted';
      acceptSteer = false;
      markSettled('settled');
    }
  });

  try {
    const ready = await sendAndWait('init-state', { type: 'get_state' }, READY_TIMEOUT_MS);
    if (ready.success !== true) {
      throw new Error(typeof ready.error === 'string' ? ready.error : 'pi_coding get_state failed');
    }
    o.signal.throwIfAborted();

    acceptSteer = true;
    const steer = async (text: string): Promise<boolean> => {
      if (!acceptSteer || closed || stopping || o.signal.aborted || !text.trim()) return false;
      const id = `steer-${++steerSeq}`;
      try {
        const resp = await sendAndWait(id, { type: 'steer', message: text }, READY_TIMEOUT_MS);
        return resp.success === true;
      } catch {
        return false;
      }
    };
    o.onReady(steer);

    const promptResp = await sendAndWait('prompt-1', { type: 'prompt', message: o.prompt }, READY_TIMEOUT_MS);
    if (promptResp.success !== true) {
      throw new Error(typeof promptResp.error === 'string' ? promptResp.error : 'pi_coding prompt rejected');
    }
    if (isRecord(promptResp.data) && promptResp.data.disposition === 'handled') {
      throw new Error('pi_coding prompt was handled without starting a run');
    }

    const settleReason = await settledPromise;
    if (o.signal.aborted) {
      throw new Error(o.signal.reason ? String(o.signal.reason) : 'cancelled');
    }

    let rpcLastText = '';
    if (settleReason === 'settled' && !closed && !stopping) {
      try {
        const lastResp = await sendAndWait('final-last', { type: 'get_last_assistant_text' }, SHUTDOWN_TIMEOUT_MS);
        // Runtime may omit `text` (returning `{}`) on error turns; guard both undefined and null.
        if (lastResp.success === true && isRecord(lastResp.data) && typeof lastResp.data.text === 'string') {
          rpcLastText = lastResp.data.text.trim();
        }
      } catch {
        // Fall through to tracked assistant message text and exit checks.
      }
    }

    const exit = await stop(settleReason === 'settled' && !fatalError);
    if (spawnError) throw spawnError;
    if (fatalError) throw new Error(fatalError);
    if (settleReason !== 'settled') {
      throw new Error(`pi_coding terminated early (${settleReason}): ${stderrTail.slice(-500)}`);
    }
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error(`pi_coding exited with ${exit.code ?? exit.signal}: ${stderrTail.slice(-500)}`);
    }
    if (pendingTools.size > 0) {
      throw new Error(`incomplete pi_coding tool call(s): ${[...pendingTools].join(',')}`);
    }
    if (lastStopReason !== 'stop') {
      throw new Error(`incomplete pi_coding response (stopReason=${lastStopReason ?? 'none'})`);
    }
    const summary = rpcLastText || lastAssistantText;
    if (!summary.trim()) {
      throw new Error('pi_coding succeeded without a final summary');
    }
    return summary.slice(-MAX_SUMMARY_CHARS);
  } catch (error) {
    await stop(false);
    throw new Error(`pi_coding task failed: ${errorMessage(error)}`);
  } finally {
    o.signal.removeEventListener('abort', onAbort);
    await stop(false);
    detachStdout();
  }
}
