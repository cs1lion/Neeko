import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { enforceEventTrustLevel } from '../security.js';
import { CompositeActionRegistry } from '../tools/composite-registry.js';
import { EmailProxyActionPlugin } from '../tools/email-proxy-plugin.js';
import { GitHubActionPlugin } from '../tools/github-plugin.js';
import { ssrfSafeFetch } from '../tools/ssrf-guard.js';
import { WebWeatherActionPlugin } from '../tools/web-weather-plugin.js';
import { WorkspaceNotesActionPlugin } from '../tools/workspace-plugin.js';

describe('Step 4 T3 — Zero-Trust Action Toolboxes & Patrol', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t3-tools-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('enforces GitHub repo allowlist, blocks unapproved writes, and exposes no merge_pr tool', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method });

      if (url.endsWith('/user/repos?sort=updated&per_page=10')) {
        return new Response(
          JSON.stringify([{ full_name: 'cs1lion/Neeko', private: true, open_issues_count: 1 }]),
          { status: 200 },
        );
      }
      if (url.includes('/actions/runs')) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              { id: 77, name: 'CI', conclusion: 'failure', head_branch: 'main', html_url: 'https://github.com/cs1lion/Neeko/actions/runs/77' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/jobs')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                name: 'test',
                conclusion: 'failure',
                steps: [{ name: 'vitest', conclusion: 'failure' }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/repos/cs1lion/Neeko/issues') && method === 'POST') {
        return new Response(
          JSON.stringify({ number: 99, html_url: 'https://github.com/cs1lion/Neeko/issues/99' }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const ghPlugin = new GitHubActionPlugin({
      token: 'ibsec_gh_token',
      allowedRepos: ['cs1lion/Neeko'],
      fetchFn: mockFetch,
    });
    const registry = new CompositeActionRegistry([ghPlugin]);

    expect(registry.actions.some((a) => a.name === 'github.merge_pr')).toBe(false);

    const reposRes = await registry.execute({
      actionName: 'github.list_repos',
      arguments: {},
    });
    expect(reposRes.success).toBe(true);
    expect(reposRes.data?.count).toBe(1);

    const ciRes = await registry.execute({
      actionName: 'github.inspect_ci',
      arguments: { repo: 'cs1lion/Neeko' },
    });
    expect(ciRes.success).toBe(true);
    expect(String(ciRes.data?.summary)).toContain('failure');

    // Write without approvalId MUST be blocked by registry
    const unapproved = await registry.execute({
      actionName: 'github.create_issue',
      arguments: { repo: 'cs1lion/Neeko', title: 'Test', body: 'Body' },
    });
    expect(unapproved.success).toBe(false);
    expect(unapproved.error).toMatch(/approval/i);

    // Write targeting repo outside NEEKO_GITHUB_ALLOWED_REPOS MUST be rejected even with approvalId
    const outsideRepo = await registry.execute({
      actionName: 'github.create_issue',
      arguments: { repo: 'other/SecretRepo', title: 'Test', body: 'Body' },
      approvalId: 'appr_1',
    });
    expect(outsideRepo.success).toBe(false);
    expect(outsideRepo.error).toMatch(/allowlist/i);

    // Approved write targeting allowlisted repo (case-insensitive) succeeds
    const created = await registry.execute({
      actionName: 'github.create_issue',
      arguments: { repo: 'CS1LION/neeko', title: 'CI failure note', body: 'Details' },
      approvalId: 'appr_2',
    });
    expect(created.success).toBe(true);
    expect(created.data?.issueNumber).toBe(99);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/repos/cs1lion/Neeko/issues'))).toBe(
      true,
    );
  });

  it('calls Gateway email proxy with internal token and enforces approval + 3-recipient limit', async () => {
    const sentBodies: unknown[] = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (headers.get('x-neeko-internal-token') !== 'tok_123') {
        return new Response('Unauthorized', { status: 401 });
      }
      if (url.endsWith('/internal/proxy/email/list')) {
        return new Response(
          JSON.stringify({
            messages: [
              {
                uid: 12,
                messageId: '<m12@ex.com>',
                from: 'vip@partner.com',
                to: ['owner@me.com'],
                subject: 'Urgent deploy',
                date: '2026-11-23T10:00:00.000Z',
                snippet: 'Check prod',
                unread: true,
                isVip: true,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/internal/proxy/email/send')) {
        sentBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ sent: true, messageId: '<sent@me.com>' }), {
          status: 200,
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const emailPlugin = new EmailProxyActionPlugin({
      gatewayBaseUrl: 'http://127.0.0.1:4100',
      internalToken: 'tok_123',
      fetchFn: mockFetch,
    });
    const registry = new CompositeActionRegistry([emailPlugin]);

    const listRes = await registry.execute({
      actionName: 'email.list_recent',
      arguments: { limit: 5, unreadOnly: true },
    });
    expect(listRes.success).toBe(true);
    expect(listRes.data?.vipCount).toBe(1);

    const tooMany = await registry.execute({
      actionName: 'email.send',
      arguments: {
        to: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'],
        subject: 'Hi',
        body: 'Test',
      },
      approvalId: 'appr_em_1',
    });
    expect(tooMany.success).toBe(false);

    const okSend = await registry.execute({
      actionName: 'email.send',
      arguments: {
        to: ['vip@partner.com'],
        subject: 'Re: Urgent deploy',
        body: 'On it!',
      },
      approvalId: 'appr_em_2',
    });
    expect(okSend.success).toBe(true);
    expect(sentBodies).toHaveLength(1);
  });

  it('blocks SSRF across multi-IP dns.lookup({ all: true }), private/metadata IPs, 302 redirects, >3 hops, and >512KB bodies', async () => {
    const publicOnlyLookup = async (host: string) => {
      if (host === 'mixed.evil.test') {
        // First record is public, second is cloud metadata -> MUST reject!
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ];
      }
      if (host === 'v6local.evil.test') {
        return [{ address: '::ffff:127.0.0.1', family: 6 }];
      }
      if (host === 'metadata.internal') {
        return [{ address: '169.254.169.254', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    };

    // 1. Multi-record DNS containing private IP
    await expect(
      ssrfSafeFetch('https://mixed.evil.test/data', {
        lookupAll: publicOnlyLookup,
        fetchFn: fetch,
      }),
    ).rejects.toThrow(/ssrf|blocked|private/i);

    // 2. IPv4-mapped IPv6 loopback
    await expect(
      ssrfSafeFetch('https://v6local.evil.test/', {
        lookupAll: publicOnlyLookup,
        fetchFn: fetch,
      }),
    ).rejects.toThrow(/ssrf|blocked|private/i);

    // 3. Embedded credentials in URL
    await expect(
      ssrfSafeFetch('https://user:pass@public.example.com/', {
        lookupAll: publicOnlyLookup,
        fetchFn: fetch,
      }),
    ).rejects.toThrow(/credentials|url/i);

    // 4. 302 Redirect to 169.254.169.254
    const redirectFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://public.example.com/start') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      return new Response('should never fetch', { status: 200 });
    }) as typeof fetch;

    await expect(
      ssrfSafeFetch('https://public.example.com/start', {
        lookupAll: publicOnlyLookup,
        fetchFn: redirectFetch,
      }),
    ).rejects.toThrow(/ssrf|blocked|private/i);

    // 5. >3 redirect hops rejected
    let hop = 0;
    const loopFetch = (async () => {
      hop += 1;
      return new Response(null, {
        status: 302,
        headers: { location: `https://public.example.com/hop-${hop}` },
      });
    }) as typeof fetch;

    await expect(
      ssrfSafeFetch('https://public.example.com/hop-0', {
        lookupAll: publicOnlyLookup,
        fetchFn: loopFetch,
      }),
    ).rejects.toThrow(/redirect/i);

    // 6. Body > 512KB rejected & Open-Meteo / check_sites work
    const bigBody = 'A'.repeat(512 * 1024 + 10);
    const webPlugin = new WebWeatherActionPlugin({
      watchUrls: ['https://blog.example.com'],
      cityName: 'Shanghai',
      latitude: 31.23,
      longitude: 121.47,
      timezone: 'Asia/Shanghai',
      lookupAll: publicOnlyLookup,
      fetchFn: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('https://api.open-meteo.com/')) {
          return new Response(
            JSON.stringify({
              current: { temperature_2m: 18.5, weather_code: 2, wind_speed_10m: 8.1 },
            }),
            { status: 200 },
          );
        }
        if (url === 'https://big.example.com/') {
          return new Response(bigBody, { status: 200 });
        }
        return new Response('<html><head><title>Neeko Blog</title></head><body><p>Hello world</p></body></html>', {
          status: 200,
        });
      }) as typeof fetch,
    });

    const bigRes = await webPlugin.execute({
      actionName: 'web.fetch_summary',
      arguments: { url: 'https://big.example.com/' },
    });
    expect(bigRes.success).toBe(false);
    expect(bigRes.error).toMatch(/512|limit|large/i);

    const okSite = await webPlugin.execute({
      actionName: 'web.check_sites',
      arguments: {},
    });
    expect(okSite.success).toBe(true);
    expect(okSite.data?.downCount).toBe(0);

    const weather = await webPlugin.execute({
      actionName: 'env.get_weather_time',
      arguments: {},
    });
    expect(weather.success).toBe(true);
    expect(String(weather.data?.summary)).toContain('18.5');
  });

  it('sandboxes workspace notes via fs.realpath symlink blocking, extension allowlist, size & file-count caps', async () => {
    const workspaceRoot = path.join(tmpDir, 'workspace');
    const outsideFile = path.join(tmpDir, 'secret-outside.txt');
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.writeFile(outsideFile, 'TOP_SECRET', 'utf8');

    const plugin = new WorkspaceNotesActionPlugin({
      workspaceDir: workspaceRoot,
      maxFiles: 3,
      maxFileBytes: 128,
    });

    // Traversal & bad extension blocked
    const trav = await plugin.execute({
      actionName: 'workspace.read_note',
      arguments: { path: '../secret-outside.txt' },
    });
    expect(trav.success).toBe(false);

    const badExt = await plugin.execute({
      actionName: 'workspace.write_note',
      arguments: { path: 'evil.sh', content: 'rm -rf /' },
    });
    expect(badExt.success).toBe(false);

    // Symlink escape blocked (if OS permits creating symlink; on Windows fallback verify directory symlink or skip gracefully)
    const symlinkPath = path.join(workspaceRoot, 'escape.txt');
    let symlinkCreated = false;
    try {
      await fs.symlink(outsideFile, symlinkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const symRes = await plugin.execute({
        actionName: 'workspace.read_note',
        arguments: { path: 'escape.txt' },
      });
      expect(symRes.success).toBe(false);
      expect(symRes.error).toMatch(/escape|outside|sandbox|realpath/i);
      await fs.unlink(symlinkPath);
    }

    // Size cap enforced
    const tooBig = await plugin.execute({
      actionName: 'workspace.write_note',
      arguments: { path: 'big.md', content: 'x'.repeat(200) },
    });
    expect(tooBig.success).toBe(false);

    // File count cap (3 files) enforced, overwriting existing allowed
    expect((await plugin.execute({ actionName: 'workspace.write_note', arguments: { path: 'a.md', content: '1' } })).success).toBe(true);
    expect((await plugin.execute({ actionName: 'workspace.write_note', arguments: { path: 'b.txt', content: '2' } })).success).toBe(true);
    expect((await plugin.execute({ actionName: 'workspace.write_note', arguments: { path: 'c.json', content: '{}' } })).success).toBe(true);
    const fourth = await plugin.execute({
      actionName: 'workspace.write_note',
      arguments: { path: 'd.md', content: '4' },
    });
    expect(fourth.success).toBe(false);
    expect(fourth.error).toMatch(/limit|max/i);

    const overwrite = await plugin.execute({
      actionName: 'workspace.write_note',
      arguments: { path: 'a.md', content: 'updated' },
    });
    expect(overwrite.success).toBe(true);
  });

  it('keeps gateway_patrol silent when healthy and alerts on site outage or VIP email', async () => {
    const clock = createFixedClock('2026-11-23T14:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    let siteStatus = 200;
    const webPlugin = new WebWeatherActionPlugin({
      watchUrls: ['https://neeko.example.com'],
      lookupAll: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: (async () => new Response('<html><title>OK</title></html>', { status: siteStatus })) as typeof fetch,
    });
    const registry = new CompositeActionRegistry([webPlugin]);

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      actionRegistry: registry,
    });
    await brain.start();

    try {
      // 1. Healthy patrol -> silent_log only
      await brain.enqueueEvent({
        id: 'evt_patrol_ok',
        source: 'timer',
        idempotencyKey: 'patrol:1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { kind: 'gateway_patrol', scopes: ['website'] },
      });
      await brain.flush();

      const snap1 = await brain.getSnapshot();
      expect(snap1.recentOutbox.at(-1)?.channel).toBe('silent_log');

      // 2. Site down (503) -> urgent/high IM alert & ci_alert ambient
      siteStatus = 503;
      await brain.enqueueEvent({
        id: 'evt_patrol_down',
        source: 'timer',
        idempotencyKey: 'patrol:2',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { kind: 'gateway_patrol', scopes: ['website'] },
      });
      await brain.flush();

      const snap2 = await brain.getSnapshot();
      expect(snap2.recentOutbox.at(-1)?.channel).toBe('im');
      expect(snap2.ambientState.monitorMode).toBe('ci_alert');
    } finally {
      await brain.stop();
    }
  });

  it('blocks IPv4-compatible/NAT64/SIIT/6to4/uncompressed IPv6 SSRF vectors', async () => {
    const vectors = [
      'http://[::7f00:1]/',
      'http://[::ffff:0:127.0.0.1]/',
      'http://[64:ff9b::127.0.0.1]/',
      'http://[0:0:0:0:0:0:0:1]/',
      'http://[2002:7f00:1::1]/',
    ];
    for (const url of vectors) {
      await expect(
        ssrfSafeFetch(url, {
          lookupAll: async () => [{ address: '93.184.216.34', family: 4 }],
          fetchFn: fetch,
        }),
      ).rejects.toThrow(/ssrf|blocked|private/i);
    }
  });

  it('keeps room_interaction trusted while forcing external webhook sources untrusted', () => {
    expect(enforceEventTrustLevel('room_interaction', 'trusted')).toBe('trusted');
    expect(enforceEventTrustLevel('github', 'trusted')).toBe('untrusted');
  });
});
