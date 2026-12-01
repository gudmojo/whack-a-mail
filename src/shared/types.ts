/**
 * Types shared by the main process, the label worker, the preload bridge and the renderer.
 * This file must stay free of Node, Electron and DOM imports so every side can use it.
 */

/** A connected Gmail account. The id is the lower-cased email address. */
export interface Account {
  id: string;
  email: string;
}

export interface EmailSummary {
  id: string;
  threadId: string;
  from: { name: string; email: string };
  subject: string;
  /** Short preview text supplied by Gmail. */
  snippet: string;
  /** When Gmail received the message, in epoch milliseconds. */
  receivedAt: number;
  unread: boolean;
}

/**
 * The two things a click can do to an email.
 * - `whack`: remove the INBOX label and add the "whacked" label.
 * - `star`: add the STARRED label (starred emails are hidden from the list).
 */
export type LabelAction = 'whack' | 'star';

/** One unit of work for the label worker. */
export interface LabelJob {
  accountId: string;
  messageId: string;
  action: LabelAction;
}

export function jobKey(job: LabelJob): string {
  return `${job.action}:${job.accountId}:${job.messageId}`;
}

/** Progress reports from the label worker. */
export type LabelEvent =
  | { type: 'done'; job: LabelJob }
  | { type: 'retrying'; job: LabelJob; attempt: number; delayMs: number; reason: string }
  | { type: 'failed'; job: LabelJob; reason: string };

export interface InboxPage {
  emails: EmailSummary[];
  /** True when Gmail has more inbox emails than this page holds. */
  hasMore: boolean;
}

export interface AppSnapshot {
  accounts: Account[];
  activeAccountId: string | null;
  /** Whether a Google OAuth client (id + secret) is available for signing in. */
  oauthClientConfigured: boolean;
  /** Label jobs still queued or in flight, per account id. */
  pendingCounts: Record<string, number>;
}

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
}

export type ApiErrorCode =
  | 'auth-required'
  | 'oauth-client-missing'
  | 'cancelled'
  | 'busy'
  | 'network'
  | 'gmail'
  | 'invalid-request'
  | 'unknown';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
}

/** Errors cross the IPC boundary as data, never as thrown exceptions. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: ApiErrorCode, message: string): Result<never> => ({
  ok: false,
  error: { code, message },
});

/** The API the preload script exposes to the renderer as `window.whack`. */
export interface WhackApi {
  getSnapshot(): Promise<AppSnapshot>;
  saveOAuthClient(client: OAuthClientConfig): Promise<Result<AppSnapshot>>;
  /** Runs Google sign-in in the system browser. `loginHint` pre-selects an address when re-authorising. */
  addAccount(options?: { loginHint?: string }): Promise<Result<AppSnapshot>>;
  cancelAddAccount(): Promise<void>;
  removeAccount(accountId: string): Promise<Result<AppSnapshot>>;
  setActiveAccount(accountId: string): Promise<Result<AppSnapshot>>;
  listInbox(accountId: string): Promise<Result<InboxPage>>;
  /** Fire-and-forget: the job is journalled and handed to the worker thread. */
  applyLabelAction(job: LabelJob): void;
  /** Subscribes to worker progress. Returns an unsubscribe function. */
  onLabelEvent(listener: (event: LabelEvent) => void): () => void;
  /** Fires when the user picks "Refresh Inbox" from the application menu. */
  onRefreshRequested(listener: () => void): () => void;
}
