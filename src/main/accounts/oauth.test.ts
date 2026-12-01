import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGmailServer } from '../../../test-support/fake-gmail-server';
import {
  buildAuthUrl,
  createPkcePair,
  exchangeCode,
  GMAIL_SCOPE,
  OAuthError,
  refreshAccessToken,
  runLoopbackSignIn,
  type SignInOptions,
} from './oauth';

const client = { clientId: 'test-client', clientSecret: 'test-secret' };
const EMAIL = 'ada@example.com';

let server: FakeGmailServer;

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(EMAIL);
});

afterEach(async () => {
  await server.close();
});

/** A "browser" that follows the consent redirect straight back to the loopback server. */
const headlessBrowser = (url: string): Promise<unknown> => fetch(url);

function signInOptions(overrides: Partial<SignInOptions> = {}): SignInOptions {
  return {
    client,
    endpoints: { authUrl: server.authUrl, tokenUrl: server.tokenUrl },
    openBrowser: headlessBrowser,
    fetch,
    ...overrides,
  };
}

describe('createPkcePair', () => {
  it('derives the challenge from the verifier with SHA-256', () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(createPkcePair().verifier).not.toBe(verifier);
  });
});

describe('buildAuthUrl', () => {
  const base = {
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    clientId: 'client-id',
    redirectUri: 'http://127.0.0.1:5000/oauth/callback',
    state: 'state-1',
    codeChallenge: 'challenge-1',
  };

  it('asks for offline access to the gmail.modify scope with PKCE', () => {
    const url = new URL(buildAuthUrl(base));
    expect(url.origin + url.pathname).toBe(base.authUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-id',
      redirect_uri: base.redirectUri,
      response_type: 'code',
      scope: GMAIL_SCOPE,
      state: 'state-1',
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent select_account',
    });
  });

  it('pre-selects the account when re-authorising', () => {
    const url = new URL(buildAuthUrl({ ...base, loginHint: 'ada@example.com' }));
    expect(url.searchParams.get('login_hint')).toBe('ada@example.com');
    expect(url.searchParams.get('prompt')).toBe('consent');
  });
});

describe('runLoopbackSignIn', () => {
  it('completes the browser round trip and returns tokens', async () => {
    server.queueSignIn(EMAIL);
    const now = () => 1_000_000;
    const tokens = await runLoopbackSignIn(signInOptions({ now }));

    expect(tokens.refreshToken).toBe(server.refreshTokenFor(EMAIL));
    expect(tokens.expiresAt).toBe(1_000_000 + 3600 * 1000);

    // The token request carried the PKCE verifier and the client credentials.
    const [tokenRequest] = server.requestsMatching({ path: /^\/token$/ });
    expect(tokenRequest?.body).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'test-client',
      client_secret: 'test-secret',
    });
    expect((tokenRequest?.body as Record<string, string>).code_verifier).toBeTruthy();
    expect((tokenRequest?.body as Record<string, string>).redirect_uri).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/,
    );
  });

  it('fails when the user denies access', async () => {
    // No sign-in queued: the fake consent page redirects back with error=access_denied.
    await expect(runLoopbackSignIn(signInOptions())).rejects.toMatchObject({
      name: 'OAuthError',
      code: 'access_denied',
    });
  });

  it('ignores a callback with the wrong state and keeps waiting for the real one', async () => {
    server.queueSignIn(EMAIL);
    const openBrowser = async (url: string): Promise<void> => {
      const redirectUri = new URL(url).searchParams.get('redirect_uri') as string;
      const forged = await fetch(`${redirectUri}?code=stolen&state=wrong`);
      expect(forged.status).toBe(400);
      const stray = await fetch(new URL('/somewhere-else', redirectUri));
      expect(stray.status).toBe(404);
      await fetch(url);
    };
    const tokens = await runLoopbackSignIn(signInOptions({ openBrowser }));
    expect(tokens.refreshToken).toBe(server.refreshTokenFor(EMAIL));
  });

  it('times out when the browser never comes back', async () => {
    await expect(
      runLoopbackSignIn(signInOptions({ openBrowser: async () => {}, timeoutMs: 30 })),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('can be cancelled', async () => {
    const abort = new AbortController();
    const pending = runLoopbackSignIn(signInOptions({ openBrowser: async () => {}, signal: abort.signal }));
    abort.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('fails if the browser cannot be opened', async () => {
    const openBrowser = vi.fn().mockRejectedValue(new Error('no browser'));
    await expect(runLoopbackSignIn(signInOptions({ openBrowser }))).rejects.toThrow('no browser');
  });
});

describe('exchangeCode', () => {
  it('rejects a response without a refresh token', async () => {
    const fetchStub = (async () =>
      new Response(JSON.stringify({ access_token: 'a', expires_in: 60 }), { status: 200 })) as typeof fetch;
    await expect(
      exchangeCode({
        fetch: fetchStub,
        tokenUrl: 'http://unused',
        client,
        code: 'c',
        codeVerifier: 'v',
        redirectUri: 'http://127.0.0.1:1/oauth/callback',
      }),
    ).rejects.toMatchObject({ code: 'no_refresh_token' });
  });
});

describe('refreshAccessToken', () => {
  it('returns a new access token and keeps the refresh token', async () => {
    const tokens = await refreshAccessToken({
      fetch,
      tokenUrl: server.tokenUrl,
      client,
      refreshToken: server.refreshTokenFor(EMAIL),
      now: () => 5_000,
    });
    expect(tokens.refreshToken).toBe(server.refreshTokenFor(EMAIL));
    expect(tokens.expiresAt).toBe(5_000 + 3600 * 1000);
    expect(tokens.accessToken).toMatch(/^access-/);
  });

  it('reports a revoked grant as a permanent failure', async () => {
    server.revokeRefreshToken(EMAIL);
    const failure = await refreshAccessToken({
      fetch,
      tokenUrl: server.tokenUrl,
      client,
      refreshToken: server.refreshTokenFor(EMAIL),
    }).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(OAuthError);
    expect(failure).toMatchObject({ code: 'invalid_grant', retryable: false });
  });

  it('reports network trouble and server errors as retryable', async () => {
    server.failNext({ path: /^\/token$/ }, 'drop');
    await expect(
      refreshAccessToken({ fetch, tokenUrl: server.tokenUrl, client, refreshToken: 'x' }),
    ).rejects.toMatchObject({ code: 'network', retryable: true });

    server.failNext({ path: /^\/token$/ }, { status: 503 });
    await expect(
      refreshAccessToken({ fetch, tokenUrl: server.tokenUrl, client, refreshToken: 'x' }),
    ).rejects.toMatchObject({ retryable: true });
  });
});
