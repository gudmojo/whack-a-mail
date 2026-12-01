import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { OAuthClientConfig } from '../../shared/types';
import { errorMessage } from '../util/errors';
import type { StoredTokens } from './account-store';

/** Read mail, change labels, create labels. Nothing in this app sends or permanently deletes mail. */
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

export const CALLBACK_PATH = '/oauth/callback';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export interface OAuthEndpoints {
  authUrl: string;
  tokenUrl: string;
}

export class OAuthError extends Error {
  readonly retryable: boolean;

  constructor(
    readonly code: string,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'OAuthError';
    this.retryable = options.retryable ?? false;
  }
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildAuthUrl(params: {
  authUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  loginHint?: string;
}): string {
  const url = new URL(params.authUrl);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GMAIL_SCOPE);
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  // "offline" + "consent" make Google return a refresh token every time.
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', params.loginHint ? 'consent' : 'consent select_account');
  if (params.loginHint) url.searchParams.set('login_hint', params.loginHint);
  return url.toString();
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function postTokenRequest(
  fetchImpl: typeof fetch,
  tokenUrl: string,
  params: Record<string, string>,
): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
  } catch (cause) {
    throw new OAuthError('network', `Could not reach Google sign-in: ${errorMessage(cause)}`, {
      retryable: true,
      cause,
    });
  }
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) {
    throw new OAuthError(
      body.error ?? `http_${res.status}`,
      body.error_description ?? body.error ?? `Google sign-in failed (HTTP ${res.status}).`,
      { retryable: res.status >= 500 || res.status === 429 },
    );
  }
  if (!body.access_token) {
    throw new OAuthError('invalid_response', 'Google sign-in returned no access token.');
  }
  return body;
}

function expiresAt(now: number, expiresInSeconds: number | undefined): number {
  return now + (expiresInSeconds ?? 3600) * 1000;
}

export async function exchangeCode(options: {
  fetch: typeof fetch;
  tokenUrl: string;
  client: OAuthClientConfig;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  now?: () => number;
}): Promise<StoredTokens> {
  const body = await postTokenRequest(options.fetch, options.tokenUrl, {
    grant_type: 'authorization_code',
    code: options.code,
    code_verifier: options.codeVerifier,
    redirect_uri: options.redirectUri,
    client_id: options.client.clientId,
    client_secret: options.client.clientSecret,
  });
  if (!body.refresh_token) {
    throw new OAuthError('no_refresh_token', 'Google did not return a refresh token. Try signing in again.');
  }
  return {
    accessToken: body.access_token as string,
    refreshToken: body.refresh_token,
    expiresAt: expiresAt((options.now ?? Date.now)(), body.expires_in),
  };
}

export async function refreshAccessToken(options: {
  fetch: typeof fetch;
  tokenUrl: string;
  client: OAuthClientConfig;
  refreshToken: string;
  now?: () => number;
}): Promise<StoredTokens> {
  const body = await postTokenRequest(options.fetch, options.tokenUrl, {
    grant_type: 'refresh_token',
    refresh_token: options.refreshToken,
    client_id: options.client.clientId,
    client_secret: options.client.clientSecret,
  });
  return {
    accessToken: body.access_token as string,
    // Google normally keeps the same refresh token; honour a rotated one if it sends it.
    refreshToken: body.refresh_token ?? options.refreshToken,
    expiresAt: expiresAt((options.now ?? Date.now)(), body.expires_in),
  };
}

export interface SignInOptions {
  client: OAuthClientConfig;
  endpoints: OAuthEndpoints;
  /** Opens the Google consent page, normally in the system browser. */
  openBrowser(url: string): Promise<unknown>;
  fetch: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  loginHint?: string;
  now?: () => number;
}

/**
 * OAuth 2.0 for installed apps: authorization code + PKCE with a loopback redirect.
 * Starts a one-shot HTTP server on 127.0.0.1, sends the user to Google in their browser,
 * waits for the redirect carrying the code, and exchanges it for tokens.
 */
export async function runLoopbackSignIn(options: SignInOptions): Promise<StoredTokens> {
  const { verifier, challenge } = createPkcePair();
  const state = randomBytes(16).toString('base64url');
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK_PATH}`;
  const waiter = waitForCode(server, state, options.signal, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const authUrl = buildAuthUrl({
      authUrl: options.endpoints.authUrl,
      clientId: options.client.clientId,
      redirectUri,
      state,
      codeChallenge: challenge,
      loginHint: options.loginHint,
    });
    const [code] = await Promise.all([waiter.code, options.openBrowser(authUrl)]);
    return await exchangeCode({
      fetch: options.fetch,
      tokenUrl: options.endpoints.tokenUrl,
      client: options.client,
      code,
      codeVerifier: verifier,
      redirectUri,
      now: options.now,
    });
  } finally {
    waiter.dispose();
    server.close();
    server.closeAllConnections();
  }
}

function waitForCode(
  server: Server,
  expectedState: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { code: Promise<string>; dispose(): void } {
  let dispose = (): void => {};
  const code = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new OAuthError('timeout', 'Sign-in timed out. Try again.')),
      timeoutMs,
    );
    const onAbort = (): void => reject(new OAuthError('cancelled', 'Sign-in was cancelled.'));
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort);
    dispose = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
        return;
      }
      const respond = (status: number, title: string, detail: string): void => {
        res
          .writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
          .end(callbackPage(title, detail));
      };
      if (url.searchParams.get('state') !== expectedState) {
        // Not our sign-in attempt. Keep waiting for the real redirect.
        respond(400, 'Sign-in mismatch', 'This sign-in link does not belong to the current attempt.');
        return;
      }
      const error = url.searchParams.get('error');
      const authCode = url.searchParams.get('code');
      if (error || !authCode) {
        respond(400, 'Sign-in not completed', 'You can close this tab and try again in Whack-a-Mail.');
        reject(
          new OAuthError(
            error ?? 'missing_code',
            error === 'access_denied'
              ? 'Access was denied in the browser.'
              : 'Google sign-in did not complete.',
          ),
        );
        return;
      }
      respond(200, 'Account connected', 'You can close this tab and go back to Whack-a-Mail.');
      resolve(authCode);
    });
  });
  return { code, dispose: () => dispose() };
}

/** Static page shown in the browser after the redirect. No request data is echoed into it. */
function callbackPage(title: string, detail: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Whack-a-Mail</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #07060d;
         color: #e9e6ff; font: 16px/1.5 ui-monospace, "SF Mono", Menlo, monospace; text-align: center; }
  h1 { font-size: 28px; letter-spacing: 0.08em; text-transform: uppercase; color: #19f0ff;
       text-shadow: 0 0 12px #19f0ff, 0 0 32px #ff2bd6; margin: 0 0 12px; }
  p { color: #8d88b5; margin: 0; }
</style>
</head>
<body><main><h1>${title}</h1><p>${detail}</p></main></body>
</html>`;
}
