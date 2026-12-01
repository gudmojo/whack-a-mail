import { vi } from 'vitest';
import {
  ok,
  type Account,
  type AppSnapshot,
  type EmailSummary,
  type InboxPage,
  type LabelEvent,
  type LabelJob,
  type OAuthClientConfig,
  type Result,
  type WhackApi,
} from '../../../shared/types';

export const ADA: Account = { id: 'ada@example.com', email: 'ada@example.com' };
export const BOB: Account = { id: 'bob@example.com', email: 'bob@example.com' };

let nextEmail = 1;

export function email(overrides: Partial<EmailSummary> = {}): EmailSummary {
  const n = nextEmail++;
  return {
    id: `m${n}`,
    threadId: `t${n}`,
    from: { name: `Sender ${n}`, email: `sender${n}@example.com` },
    subject: `Subject ${n}`,
    snippet: `Preview ${n}`,
    receivedAt: Date.UTC(2026, 10, 30, 12, 0) - n * 60_000,
    unread: false,
    ...overrides,
  };
}

export interface FakeApiOptions {
  accounts?: Account[];
  activeAccountId?: string | null;
  oauthClientConfigured?: boolean;
  /** What listInbox returns, per account id. Mutate it to change later responses. */
  inboxes?: Record<string, InboxPage>;
  pendingCounts?: Record<string, number>;
}

/**
 * An in-memory WhackApi for component tests: the stand-in for the preload bridge.
 * Every method is a vi.fn, and `emit` plays the part of the label worker reporting back.
 */
export function createFakeApi(options: FakeApiOptions = {}) {
  let accounts = [...(options.accounts ?? [])];
  let activeAccountId = options.activeAccountId ?? accounts[0]?.id ?? null;
  let oauthClientConfigured = options.oauthClientConfigured ?? true;
  const inboxes = options.inboxes ?? {};
  const eventListeners = new Set<(event: LabelEvent) => void>();
  const refreshListeners = new Set<() => void>();

  const snapshot = (): AppSnapshot => ({
    accounts: [...accounts],
    activeAccountId,
    oauthClientConfigured,
    pendingCounts: { ...(options.pendingCounts ?? {}) },
  });

  /** The account that the next addAccount() call signs in. */
  let nextSignIn: Account | undefined;

  const api = {
    getSnapshot: vi.fn(async () => snapshot()),
    saveOAuthClient: vi.fn(async (_client: OAuthClientConfig): Promise<Result<AppSnapshot>> => {
      oauthClientConfigured = true;
      return ok(snapshot());
    }),
    addAccount: vi.fn(async (_options?: { loginHint?: string }): Promise<Result<AppSnapshot>> => {
      const account = nextSignIn ?? ADA;
      if (!accounts.some((existing) => existing.id === account.id)) accounts.push(account);
      activeAccountId = account.id;
      return ok(snapshot());
    }),
    cancelAddAccount: vi.fn(async () => {}),
    removeAccount: vi.fn(async (accountId: string): Promise<Result<AppSnapshot>> => {
      accounts = accounts.filter((account) => account.id !== accountId);
      if (activeAccountId === accountId) activeAccountId = accounts[0]?.id ?? null;
      return ok(snapshot());
    }),
    setActiveAccount: vi.fn(async (accountId: string): Promise<Result<AppSnapshot>> => {
      activeAccountId = accountId;
      return ok(snapshot());
    }),
    listInbox: vi.fn(async (accountId: string): Promise<Result<InboxPage>> =>
      ok(inboxes[accountId] ?? { emails: [], hasMore: false }),
    ),
    applyLabelAction: vi.fn((_job: LabelJob) => {}),
    onLabelEvent: vi.fn((listener: (event: LabelEvent) => void) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    }),
    onRefreshRequested: vi.fn((listener: () => void) => {
      refreshListeners.add(listener);
      return () => refreshListeners.delete(listener);
    }),
  } satisfies WhackApi;

  return {
    api,
    inboxes,
    /** Pretend the label worker reported progress. */
    emit(event: LabelEvent): void {
      for (const listener of eventListeners) listener(event);
    },
    /** Pretend the user chose View → Refresh Inbox. */
    requestRefresh(): void {
      for (const listener of refreshListeners) listener();
    },
    signInAs(account: Account): void {
      nextSignIn = account;
    },
  };
}
