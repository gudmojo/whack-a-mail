/**
 * Writes an `accounts.json` into a user-data directory so the app starts already signed in to
 * accounts that live on a FakeGmailServer. Used by the end-to-end tests and `npm run demo`.
 *
 * Tokens are written with the plain-text cipher, so the app must be started with
 * WHACK_INSECURE_STORAGE=1. Self-contained on purpose — see the note in fake-gmail-server.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeGmailServer } from './fake-gmail-server';

export function seedUserData(server: FakeGmailServer, userDataDir: string, emails: string[]): void {
  mkdirSync(userDataDir, { recursive: true });
  const accounts = emails.map((email) => ({
    id: email.toLowerCase(),
    email,
    addedAt: Date.now(),
    tokens: `plain:${JSON.stringify({
      accessToken: server.accessTokenFor(email),
      refreshToken: server.refreshTokenFor(email),
      expiresAt: Date.now() + 3_600_000,
    })}`,
  }));
  const state = {
    version: 1,
    activeAccountId: accounts[0]?.id ?? null,
    oauthClient: `plain:${JSON.stringify({ clientId: 'fake-client-id', clientSecret: 'fake-client-secret' })}`,
    accounts,
  };
  writeFileSync(join(userDataDir, 'accounts.json'), JSON.stringify(state, null, 2));
}

/** Environment variables that point the app at the fake server instead of Google. */
export function fakeGmailEnv(server: FakeGmailServer, userDataDir: string): Record<string, string> {
  return {
    WHACK_GMAIL_BASE_URL: server.url,
    WHACK_OAUTH_AUTH_URL: server.authUrl,
    WHACK_OAUTH_TOKEN_URL: server.tokenUrl,
    WHACK_USER_DATA_DIR: userDataDir,
    WHACK_INSECURE_STORAGE: '1',
    WHACK_HEADLESS_AUTH: '1',
  };
}
