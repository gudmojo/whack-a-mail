import {
  fail,
  ok,
  type ApiErrorCode,
  type AppSnapshot,
  type InboxPage,
  type LabelJob,
  type OAuthClientConfig,
  type Result,
} from '../shared/types';
import type { AccountStore } from './accounts/account-store';
import { OAuthError, runLoopbackSignIn } from './accounts/oauth';
import { AuthRequiredError, type TokenManager } from './accounts/token-manager';
import type { AppConfig } from './config';
import { GmailClient, GmailError, GmailNetworkError } from './gmail/gmail-client';
import { fetchInbox } from './gmail/inbox';
import type { LabelService } from './labels/label-service';
import { errorMessage, isRetryable } from './util/errors';

export interface AppControllerDeps {
  config: AppConfig;
  store: AccountStore;
  tokens: TokenManager;
  labels: Pick<LabelService, 'enqueue' | 'forgetAccount' | 'pendingMessageIds' | 'pendingCounts'>;
  fetch: typeof fetch;
  /** Opens the Google consent page for sign-in. */
  openBrowser(url: string): Promise<unknown>;
  signInTimeoutMs?: number;
}

function toFailure(err: unknown): Result<never> {
  let code: ApiErrorCode = 'unknown';
  if (err instanceof AuthRequiredError) code = 'auth-required';
  else if (err instanceof OAuthError && err.code === 'cancelled') code = 'cancelled';
  else if (err instanceof GmailNetworkError || isRetryable(err)) code = 'network';
  else if (err instanceof GmailError) code = 'gmail';
  return fail(code, errorMessage(err));
}

/**
 * Everything the renderer can ask the main process to do, free of Electron APIs so it can be
 * tested against a fake Gmail server. `ipc.ts` exposes these methods over IPC.
 */
export class AppController {
  private signIn: AbortController | undefined;

  constructor(private readonly deps: AppControllerDeps) {}

  /** The OAuth client from the environment if set, otherwise the one saved in the app. */
  oauthClient(): OAuthClientConfig | undefined {
    return this.deps.config.envOAuthClient ?? this.deps.store.getOAuthClient();
  }

  getSnapshot(): AppSnapshot {
    return {
      accounts: this.deps.store.listAccounts(),
      activeAccountId: this.deps.store.getActiveAccountId(),
      oauthClientConfigured: Boolean(this.oauthClient()),
      pendingCounts: this.deps.labels.pendingCounts(),
    };
  }

  saveOAuthClient(client: OAuthClientConfig): Result<AppSnapshot> {
    const clientId = client.clientId.trim();
    const clientSecret = client.clientSecret.trim();
    if (!clientId || !clientSecret) {
      return fail('invalid-request', 'Both the client ID and the client secret are required.');
    }
    try {
      this.deps.store.setOAuthClient({ clientId, clientSecret });
    } catch (err) {
      return toFailure(err);
    }
    return ok(this.getSnapshot());
  }

  /** Signs a Gmail account in through the browser and makes it the active account. */
  async addAccount(options: { loginHint?: string } = {}): Promise<Result<AppSnapshot>> {
    const client = this.oauthClient();
    if (!client) return fail('oauth-client-missing', 'Add a Google OAuth client first.');
    if (this.signIn) return fail('busy', 'A sign-in is already in progress.');

    const abort = new AbortController();
    this.signIn = abort;
    try {
      const tokens = await runLoopbackSignIn({
        client,
        endpoints: { authUrl: this.deps.config.oauthAuthUrl, tokenUrl: this.deps.config.oauthTokenUrl },
        openBrowser: this.deps.openBrowser,
        fetch: this.deps.fetch,
        signal: abort.signal,
        timeoutMs: this.deps.signInTimeoutMs,
        loginHint: options.loginHint,
      });
      // Ask Gmail whose mailbox this is; the address is the account's identity.
      const gmail = new GmailClient({
        baseUrl: this.deps.config.gmailBaseUrl,
        fetch: this.deps.fetch,
        getAccessToken: async () => tokens.accessToken,
      });
      const profile = await gmail.getProfile();
      this.deps.store.upsertAccount(profile.emailAddress, tokens);
      return ok(this.getSnapshot());
    } catch (err) {
      return toFailure(err);
    } finally {
      this.signIn = undefined;
    }
  }

  cancelAddAccount(): void {
    this.signIn?.abort();
  }

  /** Forgets an account: its tokens and any label jobs still pending for it. */
  removeAccount(accountId: string): Result<AppSnapshot> {
    if (!this.deps.store.hasAccount(accountId)) return fail('invalid-request', 'Unknown account.');
    this.deps.labels.forgetAccount(accountId);
    this.deps.store.removeAccount(accountId);
    return ok(this.getSnapshot());
  }

  setActiveAccount(accountId: string): Result<AppSnapshot> {
    if (!this.deps.store.hasAccount(accountId)) return fail('invalid-request', 'Unknown account.');
    this.deps.store.setActiveAccount(accountId);
    return ok(this.getSnapshot());
  }

  async listInbox(accountId: string): Promise<Result<InboxPage>> {
    if (!this.deps.store.hasAccount(accountId)) return fail('invalid-request', 'Unknown account.');
    const gmail = new GmailClient({
      baseUrl: this.deps.config.gmailBaseUrl,
      fetch: this.deps.fetch,
      getAccessToken: (options) => this.deps.tokens.getAccessToken(accountId, options),
    });
    try {
      const page = await fetchInbox(gmail, {
        pageSize: this.deps.config.inboxPageSize,
        hiddenIds: this.deps.labels.pendingMessageIds(accountId),
      });
      return ok(page);
    } catch (err) {
      return toFailure(err);
    }
  }

  /** Queues a whack or star. Returns immediately; the worker thread does the Gmail call. */
  applyLabelAction(job: LabelJob): void {
    if (!this.deps.store.hasAccount(job.accountId)) return;
    this.deps.labels.enqueue(job);
  }
}
