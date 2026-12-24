import { describe, expect, it } from 'vitest';
import { assertBrowserSelectorSafe, assertBrowserUrlSafe } from '../browser-policy.js';

describe('AUD-23 path normalization guard', () => {
  it('rejects sensitive paths hidden in url.hash (including percent-encoded forms)', () => {
    for (const url of [
      'https://x.com/home#/settings/password',
      'https://x.com/#/settings/password',
      'https://x.com/home#%2Fsettings%2Fpassword',
      'https://x.com/home#/account/%73ecurity',
      'https://x.com/home#%252Fsettings%252Fpassword',
    ]) {
      expect(() => assertBrowserUrlSafe(url), url).toThrow(/account-security path/i);
    }
  });

  it('rejects percent-encoded sensitive pathnames including multi-encoding', () => {
    for (const url of [
      'https://x.com/%73ettings/password',
      'https://x.com/%2573ettings/password',
      'https://x.com/%252573ettings/password',
      'https://x.com/settings/%70assword',
      'https://x.com/%64eactivate',
      'https://github.com/settings/%73ecurity',
    ]) {
      expect(() => assertBrowserUrlSafe(url), url).toThrow(/account-security path/i);
    }
  });

  it('fails closed on invalid percent sequences in pathname or hash', () => {
    for (const url of [
      'https://x.com/%zz/settings',
      'https://x.com/%E0%A4%A',
      'https://x.com/home#100%',
      'https://x.com/home#/%zz',
    ]) {
      expect(() => assertBrowserUrlSafe(url), url).toThrow(/invalid percent-encoding/i);
    }
  });

  it('rejects decoded ASCII control characters in pathname or hash (fail-closed)', () => {
    for (const url of [
      'https://x.com/settings%00/password',
      'https://x.com/settings/%00password',
      'https://x.com/settings/pass%00word',
      'https://x.com/home#/settings/p%00assword',
      'https://x.com/settings%2500/password',
      'https://x.com/settings/%2500password',
      'https://x.com/settings%0d/password',
      'https://x.com/settings%0a/password',
      'https://x.com/home#/settings/%7fpassword',
    ]) {
      expect(() => assertBrowserUrlSafe(url), url).toThrow(/control character/i);
    }
  });

  it('still allows normal public paths with encoded query strings', () => {
    expect(assertBrowserUrlSafe('https://x.com/home').pathname).toBe('/home');
    expect(assertBrowserUrlSafe('https://x.com/search?q=%E4%BD%A0%E5%A5%BD').hostname).toBe(
      'x.com',
    );
    expect(assertBrowserUrlSafe('https://x.com/status/123#top').hash).toBe('#top');
    expect(assertBrowserUrlSafe('https://x.com/settings').pathname).toBe('/settings');
    expect(assertBrowserUrlSafe('https://x.com/home#/feed').hash).toBe('#/feed');
  });
});

describe('AUD-23 high-risk selector guard', () => {
  it('rejects credential/password-reading selectors for extract_text', () => {
    for (const selector of [
      'input[type="password"]',
      "input[type='password']",
      'input[type=password]',
      'input[autocomplete="current-password"]',
      '[name="password"]',
      '[id*=password]',
      'form input[type = "PASSWORD"]',
    ]) {
      expect(() => assertBrowserSelectorSafe(selector, 'extract'), selector).toThrow(
        /selector blocked by policy/i,
      );
    }
  });

  it('rejects high-risk account-security selectors for mutating clicks', () => {
    for (const selector of [
      '#account-delete',
      'button.delete-account',
      '[data-testid="deactivate"]',
      '#change-password',
      '#disable-2fa',
      '[aria-label="Two-factor"]',
      '#logout',
    ]) {
      expect(() => assertBrowserSelectorSafe(selector, 'mutate'), selector).toThrow(
        /selector blocked by policy/i,
      );
    }
  });

  it('keeps ordinary site selectors and submit buttons working', () => {
    for (const selector of [
      '[data-neeko-submit]',
      '#reply-submit',
      '.submit-btn',
      '[data-testid="tweetButton"]',
      'article main .tweet-text',
      'textarea[name="text"]',
      '#composer',
    ]) {
      expect(() => assertBrowserSelectorSafe(selector, 'mutate'), selector).not.toThrow();
      expect(() => assertBrowserSelectorSafe(selector, 'extract'), selector).not.toThrow();
    }
  });
});