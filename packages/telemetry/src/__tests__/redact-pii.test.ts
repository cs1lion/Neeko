import { describe, expect, it } from 'vitest';
import { redactString } from '../redact.js';

describe('redactString — basic PII rules (#77)', () => {
  it('redacts email / mainland phone / 18-char id card / Luhn-valid bank card', () => {
    expect(redactString('联系 owner@example.com 谢谢')).toBe('联系 [REDACTED_EMAIL] 谢谢');
    expect(redactString('手机 13800138000')).toBe('手机 [REDACTED_PHONE]');
    expect(redactString('手机 +86 138-0013-8000')).toBe('手机 [REDACTED_PHONE]');
    expect(redactString('证件 11010519900307887X')).toBe('证件 [REDACTED_ID_CARD]');
    expect(redactString('卡号 4111111111111111')).toBe('卡号 [REDACTED_BANK_CARD]');
    expect(redactString('卡号 4111 1111 1111 1111')).toBe('卡号 [REDACTED_BANK_CARD]');
    expect(redactString('卡号 6222021234567890128')).toBe('卡号 [REDACTED_BANK_CARD]');
  });

  it('keeps the existing credential rules intact', () => {
    expect(redactString('Bearer abc.def.ghi')).toBe('Bearer [REDACTED]');
    expect(redactString('sk-proj-abcdef1234567890')).toBe('[REDACTED]');
  });

  it('never mis-redacts long non-card numeric ids', () => {
    // 19-digit Snowflake id, 18-digit numeric id, nanosecond timestamp.
    for (const id of ['1858829401928374650', '123456789012345678', '1730673600000000000']) {
      expect(redactString(id)).toBe(id);
      expect(redactString(`id=${id} end`)).toBe(`id=${id} end`);
    }
  });

  it('keeps card-length numbers that fail Luhn or lack a known IIN prefix', () => {
    expect(redactString('4111111111111112')).toBe('4111111111111112'); // Luhn fails
    expect(redactString('9999999999999999')).toBe('9999999999999999'); // unknown prefix
  });

  it('redacts multi-box tokens, OAuth tokens, and takeoverUrl sensitive query params without altering safe params', () => {
    const raw =
      'daytona=dtn_live_9876543210abcdef instabox=ibp_private_port_12345678 key=ibk_api_secret_87654321 ' +
      'oauth=ya29.a0ARrdaM8_secret_oauth_token_12345 refresh=1//0gRefreshSecretToken123456789012 ' +
      'url=https://box.simular.ai/live/sbx-42?token=sim_live_secret_999&sig=hmac_abc123&view=interactive';
    const redacted = redactString(raw);
    expect(redacted).not.toContain('dtn_live_9876543210abcdef');
    expect(redacted).not.toContain('ibp_private_port_12345678');
    expect(redacted).not.toContain('ibk_api_secret_87654321');
    expect(redacted).not.toContain('ya29.a0ARrdaM8_secret_oauth_token_12345');
    expect(redacted).not.toContain('1//0gRefreshSecretToken123456789012');
    expect(redacted).not.toContain('sim_live_secret_999');
    expect(redacted).not.toContain('hmac_abc123');
    expect(redacted).toContain('https://box.simular.ai/live/sbx-42?token=[REDACTED]&sig=[REDACTED]&view=interactive');
    // Idempotent on second pass
    expect(redactString(redacted)).toBe(redacted);
  });
});
