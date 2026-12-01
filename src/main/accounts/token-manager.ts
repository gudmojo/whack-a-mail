import type { OAuthClientConfig } from '../../shared/types';
import type { AccountStore, StoredTokens } from './account-store';
import { OAuthError, refreshAccessToken } from './oauth';

/** Refresh a little early so a token never expires mid-request. */
const EXPIRY_SKEW_MS = 60_000;

/** The account must go through Google sign-in again before it can be used. */
export class AuthRequiredError extends Error {
  readonly retryable = false;

  constructor(
    readonly accountId: string,
    message = 'Google sign-in has expired for this account. Sign in again.',
  ) {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export interface TokenManagerDeps {
  store: AccountStore;
  fetch: typeof fetch;
  tokenUrl: string;
  getOAuthClient(): OAuthClientConfig | undefined;
  now?: () => number;
}

/**
 * Hands out valid access tokens per account, refreshing them when they are about to expire.
 * This is the only place tokens are refreshed: the label worker asks for tokens over its
 * message port instead of holding refresh tokens itself.
 */
export class TokenManager {
  private readonly inflight = new Map<string, Promise<string>>();

  constructor(private readonly deps: TokenManagerDeps) {}

  async getAccessToken(accountId: string, options: { forceRefresh?: boolean } = {}): Promise<string> {
    const tokens = this.deps.store.getTokens(accountId);
    if (!tokens) throw new AuthRequiredError(accountId, 'This account is not connected.');

    const now = (this.deps.now ?? Date.now)();
    if (!options.forceRefresh && tokens.expiresAt - EXPIRY_SKEW_MS > now) {
      return tokens.accessToken;
    }

    // Concurrent callers share one refresh round trip.
    let pending = this.inflight.get(accountId);
    if (!pending) {
      pending = this.refresh(accountId, tokens).finally(() => this.inflight.delete(accountId));
      this.inflight.set(accountId, pending);
    }
    return pending;
  }

  private async refresh(accountId: string, tokens: StoredTokens): Promise<string> {
    const client = this.deps.getOAuthClient();
    if (!client) throw new AuthRequiredError(accountId, 'No Google OAuth client is configured.');

    let fresh: StoredTokens;
    try {
      fresh = await refreshAccessToken({
        fetch: this.deps.fetch,
        tokenUrl: this.deps.tokenUrl,
        client,
        refreshToken: tokens.refreshToken,
        now: this.deps.now,
      });
    } catch (err) {
      // Network trouble and server errors stay retryable; anything else means the grant is dead.
      if (err instanceof OAuthError && !err.retryable) throw new AuthRequiredError(accountId);
      throw err;
    }

    // The account may have been removed while the refresh was in flight.
    if (this.deps.store.hasAccount(accountId)) this.deps.store.setTokens(accountId, fresh);
    return fresh.accessToken;
  }
}
