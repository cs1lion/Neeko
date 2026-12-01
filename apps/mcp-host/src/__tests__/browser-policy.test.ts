import { describe, expect, it } from 'vitest';
import {
  assertBrowserUrlSafe,
  buildBrowserApprovalPreview,
  classifyBrowserAction,
} from '../browser-policy.js';

describe('classifyBrowserAction (3-tier, fail-closed)', () => {
  it('maps Tier 0 read-only actions', () => {
    for (const action of ['navigate', 'extract_text', 'snapshot', 'screenshot', 'scroll', 'read_feed']) {
      expect(classifyBrowserAction(action)).toBe('read_only');
    }
  });

  it('maps Tier 1 outward social mutations', () => {
    for (const action of ['post', 'reply', 'comment', 'like', 'follow', 'send_dm', 'submit_form', 'upload_file', 'click_mutating']) {
      expect(classifyBrowserAction(action)).toBe('requires_approval');
    }
  });

  it('maps Tier 2 forbidden actions and fail-closes unknown ones', () => {
    expect(classifyBrowserAction('export_cookies')).toBe('blocked');
    expect(classifyBrowserAction('change_account_security')).toBe('blocked');
    expect(classifyBrowserAction('download_wallet_keys')).toBe('blocked');
    expect(classifyBrowserAction('')).toBe('blocked');
    expect(classifyBrowserAction('Navigate')).toBe('blocked'); // case-sensitive on purpose
  });
});

describe('assertBrowserUrlSafe (intranet / metadata / scheme hard block)', () => {
  it('accepts plain public http(s) URLs', () => {
    expect(assertBrowserUrlSafe('https://x.com/neeko').hostname).toBe('x.com');
    expect(assertBrowserUrlSafe('http://example.com/feed').protocol).toBe('http:');
  });

  it('rejects pseudo schemes and embedded credentials', () => {
    expect(() => assertBrowserUrlSafe('file:///etc/passwd')).toThrow(/scheme/i);
    expect(() => assertBrowserUrlSafe('chrome://settings')).toThrow(/scheme/i);
    expect(() => assertBrowserUrlSafe('javascript:alert(1)')).toThrow(/scheme/i);
    expect(() => assertBrowserUrlSafe('https://user:pass@x.com/')).toThrow(/credentials/i);
    expect(() => assertBrowserUrlSafe('not a url')).toThrow(/parseable/i);
  });

  it('rejects loopback, RFC1918, CGNAT, link-local, metadata and IPv6-local hosts', () => {
    expect(() => assertBrowserUrlSafe('http://127.0.0.1:4200/mcp')).toThrow(/private\/non-public IP/i);
    expect(() => assertBrowserUrlSafe('http://localhost:4200/mcp')).toThrow(/local host/i);
    expect(() => assertBrowserUrlSafe('http://10.1.2.3/')).toThrow(/private\/non-public IP/i);
    expect(() => assertBrowserUrlSafe('http://172.16.0.9/')).toThrow(/private\/non-public IP/i);
    expect(() => assertBrowserUrlSafe('http://192.168.1.1/')).toThrow(/private\/non-public IP/i);
    expect(() => assertBrowserUrlSafe('http://100.64.0.1/')).toThrow(/private\/non-public IP/i); // Tailscale
    expect(() => assertBrowserUrlSafe('http://169.254.169.254/latest/meta-data')).toThrow(
      /private\/non-public IP/i,
    );
    expect(() => assertBrowserUrlSafe('http://[::1]:4200/')).toThrow(/private\/non-public IPv6/i);
    expect(() => assertBrowserUrlSafe('http://[fd00::1234]/')).toThrow(/private\/non-public IPv6/i);
    expect(() => assertBrowserUrlSafe('http://[::ffff:127.0.0.1]/')).toThrow(/private\/non-public IPv6/i);
    expect(() => assertBrowserUrlSafe('http://metadata.google.internal/')).toThrow(/local host/i);
  });

  it('rejects account-security paths even on public hosts', () => {
    expect(() => assertBrowserUrlSafe('https://x.com/settings/password')).toThrow(
      /account-security path/i,
    );
    expect(() => assertBrowserUrlSafe('https://github.com/settings/security')).toThrow(
      /account-security path/i,
    );
    expect(() => assertBrowserUrlSafe('https://x.com/settings/deactivate')).toThrow(
      /account-security path/i,
    );
    expect(() => assertBrowserUrlSafe('https://x.com/logout')).toThrow(/account-security path/i);
    // Plain profile pages stay allowed.
    expect(assertBrowserUrlSafe('https://x.com/neeko').hostname).toBe('x.com');
  });

  it('honors an optional domain allowlist: exact + subdomain yes, lookalikes no', () => {
    const allowedDomains = new Set(['x.com', 'bilibili.com']);
    expect(assertBrowserUrlSafe('https://x.com/home', { allowedDomains }).hostname).toBe('x.com');
    expect(
      assertBrowserUrlSafe('https://api.x.com/ping', { allowedDomains }).hostname,
    ).toBe('api.x.com');
    expect(() => assertBrowserUrlSafe('https://evil-x.com/x', { allowedDomains })).toThrow(
      /not in NEEKO_BROWSER_ALLOWED_DOMAINS/i,
    );
    expect(() => assertBrowserUrlSafe('https://x.com.evil.net/', { allowedDomains })).toThrow(
      /not in NEEKO_BROWSER_ALLOWED_DOMAINS/i,
    );
    expect(() => assertBrowserUrlSafe('https://github.com/', { allowedDomains })).toThrow(
      /not in NEEKO_BROWSER_ALLOWED_DOMAINS/i,
    );
  });
});

describe('buildBrowserApprovalPreview (Tier 1 owner-facing payload)', () => {
  it('includes draft text preview, platform target and high risk', () => {
    const preview = buildBrowserApprovalPreview({
      action: 'post',
      currentUrl: 'https://x.com/compose/post',
      text: '这是一条准备公开发布的长内容'.repeat(30),
    });
    expect(preview.actionType).toBe('browser.post');
    expect(preview.riskLevel).toBe('high');
    expect(preview.target).toBe('https://x.com/compose/post');
    expect(preview.payload.textPreview).toHaveLength(300);
    expect(preview.summary).toContain('post');
  });

  it('prefers targetLabel and tolerates a null current URL', () => {
    const preview = buildBrowserApprovalPreview({
      action: 'send_dm',
      currentUrl: null,
      targetLabel: 'DM to @alice',
    });
    expect(preview.target).toBe('DM to @alice');
    expect(preview.payload.url).toBeNull();
    expect(preview.payload.textPreview).toBeNull();
  });
});
