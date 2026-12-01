import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGmailServer } from '../../test-support/fake-gmail-server';
import { tempDir } from '../../test-support/tmp';
import type { AppSnapshot, InboxPage, Result } from '../shared/types';
import { AccountStore } from './accounts/account-store';
import { TokenManager } from './accounts/token-manager';
import { AppController, type AppControllerDeps } from './app-controller';
import { DEFAULT_CONFIG, type AppConfig } from './config';
import { createPlainCipher } from './storage/cipher';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const oauthClient = { clientId: 'test-client', clientSecret: 'test-secret' };

let server: FakeGmailServer;
let store: AccountStore;
let labels: {
  enqueue: ReturnType<typeof vi.fn>;
  forgetAccount: ReturnType<typeof vi.fn>;
  pendingMessageIds: ReturnType<typeof vi.fn>;
  pendingCounts: ReturnType<typeof vi.fn>;
};

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(ADA);
  server.addAccount(BOB);
  store = new AccountStore(join(tempDir(), 'accounts.json'), createPlainCipher());
  labels = {
    enqueue: vi.fn(),
    forgetAccount: vi.fn(),
    pendingMessageIds: vi.fn(() => new Set<string>()),
    pendingCounts: vi.fn(() => ({})),
  };
});

afterEach(async () => {
  await server.close();
});

function controller(
  overrides: Partial<AppControllerDeps> = {},
  config: Partial<AppConfig> = {},
): AppController {
  const fullConfig: AppConfig = {
    ...DEFAULT_CONFIG,
    gmailBaseUrl: server.url,
    oauthAuthUrl: server.authUrl,
    oauthTokenUrl: server.tokenUrl,
    ...config,
  };
  const ref: { current?: AppController } = {};
  const tokens = new TokenManager({
    store,
    fetch,
    tokenUrl: fullConfig.oauthTokenUrl,
    getOAuthClient: () => ref.current?.oauthClient(),
  });
  ref.current = new AppController({
    config: fullConfig,
    store,
    tokens,
    labels: labels as unknown as AppControllerDeps['labels'],
    fetch,
    openBrowser: (url) => fetch(url), // a "browser" that completes the redirect by itself
    ...overrides,
  });
  return ref.current;
}

/** Connects an account directly, skipping the browser. */
function connect(email: string, options: { expired?: boolean } = {}): void {
  store.upsertAccount(email, {
    accessToken: options.expired ? 'expired-token' : server.accessTokenFor(email),
    refreshToken: server.refreshTokenFor(email),
    expiresAt: options.expired ? 0 : Date.now() + 3_600_000,
  });
}

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`Expected success, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

describe('AppController', () => {
  describe('snapshot and OAuth client', () => {
    it('starts with no accounts and no OAuth client', () => {
      expect(controller().getSnapshot()).toEqual<AppSnapshot>({
        accounts: [],
        activeAccountId: null,
        oauthClientConfigured: false,
        pendingCounts: {},
      });
    });

    it('saves a trimmed OAuth client', () => {
      const app = controller();
      const snapshot = value(app.saveOAuthClient({ clientId: ' id ', clientSecret: ' secret ' }));
      expect(snapshot.oauthClientConfigured).toBe(true);
      expect(store.getOAuthClient()).toEqual({ clientId: 'id', clientSecret: 'secret' });
    });

    it('rejects an incomplete OAuth client', () => {
      const result = controller().saveOAuthClient({ clientId: 'id', clientSecret: '  ' });
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
      expect(store.getOAuthClient()).toBeUndefined();
    });

    it('prefers an OAuth client from the environment over the saved one', () => {
      store.setOAuthClient({ clientId: 'saved', clientSecret: 'saved' });
      const app = controller({}, { envOAuthClient: { clientId: 'env', clientSecret: 'env' } });
      expect(app.oauthClient()).toEqual({ clientId: 'env', clientSecret: 'env' });
    });

    it('includes pending label jobs in the snapshot', () => {
      labels.pendingCounts.mockReturnValue({ [ADA]: 3 });
      expect(controller().getSnapshot().pendingCounts).toEqual({ [ADA]: 3 });
    });
  });

  describe('adding accounts', () => {
    it('signs an account in through the browser and makes it active', async () => {
      store.setOAuthClient(oauthClient);
      server.queueSignIn(ADA);

      const snapshot = value(await controller().addAccount());

      expect(snapshot.accounts).toEqual([{ id: ADA, email: ADA }]);
      expect(snapshot.activeAccountId).toBe(ADA);
      expect(store.getTokens(ADA)?.refreshToken).toBe(server.refreshTokenFor(ADA));
    });

    it('supports several accounts side by side', async () => {
      store.setOAuthClient(oauthClient);
      const app = controller();
      server.queueSignIn(ADA);
      await app.addAccount();
      server.queueSignIn(BOB);
      const snapshot = value(await app.addAccount());

      expect(snapshot.accounts.map((account) => account.id)).toEqual([ADA, BOB]);
      expect(snapshot.activeAccountId).toBe(BOB);
    });

    it('passes the login hint on to Google when re-authorising', async () => {
      store.setOAuthClient(oauthClient);
      server.queueSignIn(ADA);
      await controller().addAccount({ loginHint: ADA });
      const [authorize] = server.requestsMatching({ path: /\/auth$/ });
      expect(authorize?.query.get('login_hint')).toBe(ADA);
    });

    it('refuses without an OAuth client', async () => {
      expect(await controller().addAccount()).toMatchObject({
        ok: false,
        error: { code: 'oauth-client-missing' },
      });
    });

    it('reports a denied consent screen', async () => {
      store.setOAuthClient(oauthClient);
      const result = await controller().addAccount(); // nobody queued: the fake denies access
      expect(result).toMatchObject({ ok: false, error: { message: 'Access was denied in the browser.' } });
      expect(store.listAccounts()).toEqual([]);
    });

    it('can be cancelled while the browser is open, and then started again', async () => {
      store.setOAuthClient(oauthClient);
      const app = controller({ openBrowser: async () => {} }); // the user never finishes
      const pending = app.addAccount();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(await app.addAccount()).toMatchObject({ ok: false, error: { code: 'busy' } });

      app.cancelAddAccount();
      expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });

      // The lock is released.
      expect(
        await controller({ openBrowser: async () => {}, signInTimeoutMs: 20 }).addAccount(),
      ).toMatchObject({
        ok: false,
        error: { code: 'unknown' },
      });
    });
  });

  describe('switching and removing accounts', () => {
    beforeEach(() => {
      connect(ADA);
      connect(BOB);
    });

    it('switches the active account', () => {
      const app = controller();
      expect(value(app.setActiveAccount(ADA)).activeAccountId).toBe(ADA);
      expect(store.getActiveAccountId()).toBe(ADA);
      expect(app.setActiveAccount('nobody@example.com')).toMatchObject({
        ok: false,
        error: { code: 'invalid-request' },
      });
    });

    it('removes an account together with its pending jobs', () => {
      const app = controller();
      const snapshot = value(app.removeAccount(BOB));
      expect(snapshot.accounts.map((account) => account.id)).toEqual([ADA]);
      expect(snapshot.activeAccountId).toBe(ADA);
      expect(labels.forgetAccount).toHaveBeenCalledWith(BOB);
      expect(store.getTokens(BOB)).toBeUndefined();

      expect(app.removeAccount(BOB)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    });
  });

  describe('listing the inbox', () => {
    it('lists each account’s own inbox, newest first, without starred emails', async () => {
      connect(ADA);
      connect(BOB);
      server.addMessage(ADA, { id: 'a-old', date: 1_000 });
      server.addMessage(ADA, { id: 'a-new', date: 2_000 });
      server.addMessage(ADA, { id: 'a-starred', date: 3_000, labelIds: ['INBOX', 'STARRED'] });
      server.addMessage(BOB, { id: 'b-only' });
      const app = controller();

      const ada = value(await app.listInbox(ADA));
      expect(ada.emails.map((email) => email.id)).toEqual(['a-new', 'a-old']);
      expect(ada.hasMore).toBe(false);
      expect(value(await app.listInbox(BOB)).emails.map((email) => email.id)).toEqual(['b-only']);
    });

    it('hides emails that have a label job pending', async () => {
      connect(ADA);
      server.addMessage(ADA, { id: 'keep' });
      server.addMessage(ADA, { id: 'whacked-just-now' });
      labels.pendingMessageIds.mockImplementation((accountId: string) =>
        accountId === ADA ? new Set(['whacked-just-now']) : new Set(),
      );

      const page: InboxPage = value(await controller().listInbox(ADA));
      expect(page.emails.map((email) => email.id)).toEqual(['keep']);
    });

    it('honours the configured page size', async () => {
      connect(ADA);
      for (let i = 0; i < 5; i++) server.addMessage(ADA);
      const page = value(await controller({}, { inboxPageSize: 2 }).listInbox(ADA));
      expect(page.emails).toHaveLength(2);
      expect(page.hasMore).toBe(true);
    });

    it('refreshes an expired access token transparently', async () => {
      store.setOAuthClient(oauthClient);
      connect(ADA, { expired: true });
      server.addMessage(ADA, { id: 'm1' });

      const page = value(await controller().listInbox(ADA));
      expect(page.emails.map((email) => email.id)).toEqual(['m1']);
      expect(store.getTokens(ADA)?.accessToken).not.toBe('expired-token');
    });

    it('says so when the account has to sign in again', async () => {
      store.setOAuthClient(oauthClient);
      connect(ADA, { expired: true });
      server.revokeRefreshToken(ADA);
      expect(await controller().listInbox(ADA)).toMatchObject({
        ok: false,
        error: { code: 'auth-required' },
      });
    });

    it('distinguishes being offline from Gmail errors', async () => {
      connect(ADA);
      const app = controller();

      server.failNext({ path: /\/messages$/ }, 'drop');
      expect(await app.listInbox(ADA)).toMatchObject({ ok: false, error: { code: 'network' } });

      server.failNext({ path: /\/messages$/ }, { status: 400, message: 'Bad query' });
      expect(await app.listInbox(ADA)).toMatchObject({
        ok: false,
        error: { code: 'gmail', message: 'Bad query' },
      });
    });

    it('rejects an unknown account', async () => {
      expect(await controller().listInbox('nobody@example.com')).toMatchObject({
        ok: false,
        error: { code: 'invalid-request' },
      });
    });
  });

  describe('label actions', () => {
    it('queues whacks and stars for a connected account', () => {
      connect(ADA);
      const app = controller();
      app.applyLabelAction({ accountId: ADA, messageId: 'm1', action: 'whack' });
      app.applyLabelAction({ accountId: ADA, messageId: 'm2', action: 'star' });
      expect(labels.enqueue.mock.calls).toEqual([
        [{ accountId: ADA, messageId: 'm1', action: 'whack' }],
        [{ accountId: ADA, messageId: 'm2', action: 'star' }],
      ]);
    });

    it('ignores actions for accounts that are not connected', () => {
      controller().applyLabelAction({ accountId: 'nobody@example.com', messageId: 'm1', action: 'whack' });
      expect(labels.enqueue).not.toHaveBeenCalled();
    });
  });
});
