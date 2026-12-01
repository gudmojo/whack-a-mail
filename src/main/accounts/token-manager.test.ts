import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGmailServer } from '../../../test-support/fake-gmail-server';
import { tempDir } from '../../../test-support/tmp';
import { createPlainCipher } from '../storage/cipher';
import { AccountStore } from './account-store';
import { AuthRequiredError, TokenManager } from './token-manager';

const EMAIL = 'ada@example.com';
const NOW = 1_000_000_000;

let server: FakeGmailServer;
let store: AccountStore;

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(EMAIL);
  store = new AccountStore(join(tempDir(), 'accounts.json'), createPlainCipher());
});

afterEach(async () => {
  await server.close();
});

function manager(options: { hasClient?: boolean } = {}): TokenManager {
  return new TokenManager({
    store,
    fetch,
    tokenUrl: server.tokenUrl,
    getOAuthClient: () =>
      options.hasClient === false ? undefined : { clientId: 'test-client', clientSecret: 'test-secret' },
    now: () => NOW,
  });
}

function connect(expiresAt: number): void {
  store.upsertAccount(EMAIL, {
    accessToken: 'stored-access-token',
    refreshToken: server.refreshTokenFor(EMAIL),
    expiresAt,
  });
}

const tokenRequests = (): number => server.requestsMatching({ path: /^\/token$/ }).length;

describe('TokenManager', () => {
  it('returns the stored token while it is still valid, without any network call', async () => {
    connect(NOW + 10 * 60_000);
    expect(await manager().getAccessToken(EMAIL)).toBe('stored-access-token');
    expect(tokenRequests()).toBe(0);
  });

  it('refreshes a token that has expired, or is about to, and saves the new one', async () => {
    connect(NOW + 30_000); // inside the one-minute safety margin
    const token = await manager().getAccessToken(EMAIL);

    expect(token).not.toBe('stored-access-token');
    expect(tokenRequests()).toBe(1);
    expect(store.getTokens(EMAIL)).toMatchObject({
      accessToken: token,
      refreshToken: server.refreshTokenFor(EMAIL),
      expiresAt: NOW + 3600 * 1000,
    });
  });

  it('refreshes on demand even if the stored token looks valid', async () => {
    connect(NOW + 10 * 60_000);
    const token = await manager().getAccessToken(EMAIL, { forceRefresh: true });
    expect(token).not.toBe('stored-access-token');
    expect(tokenRequests()).toBe(1);
  });

  it('shares one refresh between concurrent callers', async () => {
    connect(NOW - 1);
    const tokens = manager();
    const results = await Promise.all([
      tokens.getAccessToken(EMAIL),
      tokens.getAccessToken(EMAIL),
      tokens.getAccessToken(EMAIL),
    ]);
    expect(new Set(results).size).toBe(1);
    expect(tokenRequests()).toBe(1);
  });

  it('asks for a new sign-in when Google has revoked the grant', async () => {
    connect(NOW - 1);
    server.revokeRefreshToken(EMAIL);
    const failure = await manager()
      .getAccessToken(EMAIL)
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(AuthRequiredError);
    expect(failure).toMatchObject({ accountId: EMAIL, retryable: false });
  });

  it('keeps network trouble retryable instead of demanding a new sign-in', async () => {
    connect(NOW - 1);
    server.failNext({ path: /^\/token$/ }, 'drop');
    const tokens = manager();
    const failure = await tokens.getAccessToken(EMAIL).catch((err: unknown) => err);
    expect(failure).not.toBeInstanceOf(AuthRequiredError);
    expect(failure).toMatchObject({ retryable: true });

    // The failed attempt is not cached: the next call succeeds.
    expect(await tokens.getAccessToken(EMAIL)).toMatch(/^access-/);
  });

  it('requires sign-in for an unknown account or when no OAuth client is configured', async () => {
    await expect(manager().getAccessToken('nobody@example.com')).rejects.toBeInstanceOf(AuthRequiredError);

    connect(NOW - 1);
    await expect(manager({ hasClient: false }).getAccessToken(EMAIL)).rejects.toBeInstanceOf(
      AuthRequiredError,
    );
  });

  it('does not resurrect an account removed while its refresh was in flight', async () => {
    connect(NOW - 1);
    server.setDelay({ path: /^\/token$/ }, 40);
    const pending = manager().getAccessToken(EMAIL);
    store.removeAccount(EMAIL);
    await pending;
    expect(store.listAccounts()).toEqual([]);
  });
});
