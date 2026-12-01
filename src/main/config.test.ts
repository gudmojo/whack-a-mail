import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig } from './config';

describe('loadConfig', () => {
  it('uses the real Google endpoints by default', () => {
    expect(loadConfig({}, { allowTestOverrides: true })).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.gmailBaseUrl).toBe('https://gmail.googleapis.com');
    expect(DEFAULT_CONFIG.whackedLabelName).toBe('whacked');
  });

  it('reads an OAuth client from the environment, even in a packaged build', () => {
    const config = loadConfig(
      { WHACK_GOOGLE_CLIENT_ID: ' id ', WHACK_GOOGLE_CLIENT_SECRET: ' secret ' },
      { allowTestOverrides: false },
    );
    expect(config.envOAuthClient).toEqual({ clientId: 'id', clientSecret: 'secret' });
  });

  it('needs both halves of the OAuth client', () => {
    const config = loadConfig({ WHACK_GOOGLE_CLIENT_ID: 'id' }, { allowTestOverrides: false });
    expect(config.envOAuthClient).toBeUndefined();
  });

  const overrides = {
    WHACK_GMAIL_BASE_URL: 'http://127.0.0.1:9999/',
    WHACK_OAUTH_AUTH_URL: 'http://127.0.0.1:9999/auth',
    WHACK_OAUTH_TOKEN_URL: 'http://127.0.0.1:9999/token',
    WHACK_USER_DATA_DIR: '/tmp/whack',
    WHACK_INSECURE_STORAGE: '1',
    WHACK_HEADLESS_AUTH: '1',
    WHACK_INBOX_PAGE_SIZE: '7',
  };

  it('applies test overrides when they are allowed', () => {
    expect(loadConfig(overrides, { allowTestOverrides: true })).toMatchObject({
      gmailBaseUrl: 'http://127.0.0.1:9999',
      oauthAuthUrl: 'http://127.0.0.1:9999/auth',
      oauthTokenUrl: 'http://127.0.0.1:9999/token',
      userDataDir: '/tmp/whack',
      insecureStorage: true,
      headlessAuth: true,
      inboxPageSize: 7,
    });
  });

  it('ignores every test override in a packaged build', () => {
    expect(loadConfig(overrides, { allowTestOverrides: false })).toEqual(DEFAULT_CONFIG);
  });

  it('ignores a nonsensical page size', () => {
    const config = loadConfig({ WHACK_INBOX_PAGE_SIZE: '-3' }, { allowTestOverrides: true });
    expect(config.inboxPageSize).toBe(DEFAULT_CONFIG.inboxPageSize);
  });
});
