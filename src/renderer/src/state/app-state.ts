import type {
  Account,
  ApiError,
  AppSnapshot,
  EmailSummary,
  InboxPage,
  LabelAction,
  LabelEvent,
} from '../../../shared/types';

/**
 * How a freshly loaded page is merged into the list.
 * - `replace`: the user asked for it (first load, refresh). The list becomes the page.
 * - `refill`: a background top-up. Rows are only ever appended below the ones on screen, so
 *   nothing moves under the cursor. Newer emails are counted in `newCount` instead of shown.
 */
export type LoadMode = 'replace' | 'refill';

export interface Toast {
  id: number;
  kind: 'error' | 'info';
  message: string;
}

/** An email removed from view whose label job has not been confirmed yet. */
export interface LimboEntry {
  email: EmailSummary;
  action: LabelAction;
}

export interface InboxState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  emails: EmailSummary[];
  hasMore: boolean;
  /** Emails newer than the top row that a background refill saw but did not insert. */
  newCount: number;
  /** A load is in flight. */
  busy: boolean;
  error?: ApiError;
  limbo: Record<string, LimboEntry>;
}

export interface AppState {
  booted: boolean;
  oauthClientConfigured: boolean;
  accounts: Account[];
  activeAccountId: string | null;
  inboxes: Record<string, InboxState>;
  /** Label jobs queued or in flight, per account. */
  pendingCounts: Record<string, number>;
  /** Why the worker is currently retrying, per account. */
  retrying: Record<string, string>;
  addingAccount: boolean;
  toasts: Toast[];
  nextToastId: number;
  /** Clicks this session. */
  score: { whacked: number; starred: number };
}

export type AppAction =
  | { type: 'snapshot'; snapshot: AppSnapshot }
  | { type: 'account/switched'; accountId: string }
  | { type: 'account/adding'; adding: boolean }
  | { type: 'inbox/loading'; accountId: string }
  | { type: 'inbox/loaded'; accountId: string; page: InboxPage; mode: LoadMode }
  | { type: 'inbox/failed'; accountId: string; error: ApiError; mode: LoadMode }
  | { type: 'email/removed'; accountId: string; messageId: string; action: LabelAction }
  | { type: 'label/event'; event: LabelEvent }
  | { type: 'toast/push'; kind: Toast['kind']; message: string }
  | { type: 'toast/dismiss'; id: number };

export const emptyInbox = (): InboxState => ({
  status: 'idle',
  emails: [],
  hasMore: false,
  newCount: 0,
  busy: false,
  limbo: {},
});

export const initialState: AppState = {
  booted: false,
  oauthClientConfigured: false,
  accounts: [],
  activeAccountId: null,
  inboxes: {},
  pendingCounts: {},
  retrying: {},
  addingAccount: false,
  toasts: [],
  nextToastId: 1,
  score: { whacked: 0, starred: 0 },
};

const newestFirst = (a: EmailSummary, b: EmailSummary): number => b.receivedAt - a.receivedAt;

const ACTION_VERB: Record<LabelAction, string> = { whack: 'whack', star: 'star' };

function withInbox(state: AppState, accountId: string, update: (inbox: InboxState) => InboxState): AppState {
  const inbox = state.inboxes[accountId];
  if (!inbox) return state;
  return { ...state, inboxes: { ...state.inboxes, [accountId]: update(inbox) } };
}

function pushToast(state: AppState, kind: Toast['kind'], message: string): AppState {
  return {
    ...state,
    toasts: [...state.toasts, { id: state.nextToastId, kind, message }].slice(-4),
    nextToastId: state.nextToastId + 1,
  };
}

function adjustPending(state: AppState, accountId: string, delta: number): Record<string, number> {
  const next = Math.max(0, (state.pendingCounts[accountId] ?? 0) + delta);
  return { ...state.pendingCounts, [accountId]: next };
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

function mergePage(inbox: InboxState, page: InboxPage, mode: LoadMode): InboxState {
  // Emails the user already clicked away must not come back while their job is still pending.
  const incoming = page.emails.filter((email) => !(email.id in inbox.limbo));
  const base = { ...inbox, status: 'ready' as const, busy: false, error: undefined, hasMore: page.hasMore };

  if (mode === 'replace' || inbox.emails.length === 0) {
    return { ...base, emails: [...incoming].sort(newestFirst), newCount: 0 };
  }

  const shown = new Set(inbox.emails.map((email) => email.id));
  const oldestShown = inbox.emails[inbox.emails.length - 1]?.receivedAt ?? 0;
  const unseen = incoming.filter((email) => !shown.has(email.id));
  const older = unseen.filter((email) => email.receivedAt <= oldestShown).sort(newestFirst);
  return {
    ...base,
    emails: [...inbox.emails, ...older],
    newCount: unseen.length - older.length,
  };
}

function applyLabelEvent(state: AppState, event: LabelEvent): AppState {
  const { accountId, messageId, action } = event.job;
  const inbox = state.inboxes[accountId];
  if (!inbox) return state; // The account was removed in the meantime.

  if (event.type === 'retrying') {
    return { ...state, retrying: { ...state.retrying, [accountId]: event.reason } };
  }

  const settled: AppState = {
    ...state,
    pendingCounts: adjustPending(state, accountId, -1),
    retrying: omit(state.retrying, accountId),
  };
  const entry = inbox.limbo[messageId];

  if (event.type === 'done') {
    return withInbox(settled, accountId, (current) => ({
      ...current,
      limbo: omit(current.limbo, messageId),
    }));
  }

  // Failed for good.
  if (!entry) {
    // Queued in an earlier session, so there is no row to put back; point at the refresh instead.
    const next = withInbox(settled, accountId, (current) => ({ ...current, newCount: current.newCount + 1 }));
    return pushToast(
      next,
      'error',
      `A queued ${ACTION_VERB[action]} failed: ${event.reason} Refresh to see the email again.`,
    );
  }

  const restored = withInbox(settled, accountId, (current) => ({
    ...current,
    limbo: omit(current.limbo, messageId),
    emails: current.emails.some((email) => email.id === messageId)
      ? current.emails
      : [...current.emails, entry.email].sort(newestFirst),
  }));
  const scoreKey = entry.action === 'whack' ? 'whacked' : 'starred';
  return pushToast(
    { ...restored, score: { ...restored.score, [scoreKey]: Math.max(0, restored.score[scoreKey] - 1) } },
    'error',
    `Could not ${ACTION_VERB[entry.action]} “${entry.email.subject}”, so it is back in the list. ${event.reason}`,
  );
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'snapshot': {
      const { snapshot } = action;
      const inboxes: Record<string, InboxState> = {};
      for (const account of snapshot.accounts) {
        inboxes[account.id] = state.inboxes[account.id] ?? emptyInbox();
      }
      return {
        ...state,
        booted: true,
        oauthClientConfigured: snapshot.oauthClientConfigured,
        accounts: snapshot.accounts,
        activeAccountId: snapshot.activeAccountId,
        inboxes,
        pendingCounts: snapshot.pendingCounts,
      };
    }

    case 'account/switched':
      return action.accountId in state.inboxes ? { ...state, activeAccountId: action.accountId } : state;

    case 'account/adding':
      return { ...state, addingAccount: action.adding };

    case 'inbox/loading':
      return withInbox(state, action.accountId, (inbox) => ({
        ...inbox,
        busy: true,
        status: inbox.status === 'ready' ? 'ready' : 'loading',
      }));

    case 'inbox/loaded':
      return withInbox(state, action.accountId, (inbox) => mergePage(inbox, action.page, action.mode));

    case 'inbox/failed': {
      const inbox = state.inboxes[action.accountId];
      if (!inbox) return state;
      // A failed background refill leaves the list alone; a failed load or refresh replaces it.
      if (action.mode === 'refill' && inbox.status === 'ready') {
        return withInbox(state, action.accountId, (current) => ({ ...current, busy: false }));
      }
      return withInbox(state, action.accountId, (current) => ({
        ...current,
        busy: false,
        status: 'error',
        error: action.error,
      }));
    }

    case 'email/removed': {
      const inbox = state.inboxes[action.accountId];
      const email = inbox?.emails.find((candidate) => candidate.id === action.messageId);
      if (!inbox || !email) return state;
      const scoreKey = action.action === 'whack' ? 'whacked' : 'starred';
      return {
        ...withInbox(state, action.accountId, (current) => ({
          ...current,
          emails: current.emails.filter((candidate) => candidate.id !== action.messageId),
          limbo: { ...current.limbo, [action.messageId]: { email, action: action.action } },
        })),
        pendingCounts: adjustPending(state, action.accountId, +1),
        score: { ...state.score, [scoreKey]: state.score[scoreKey] + 1 },
      };
    }

    case 'label/event':
      return applyLabelEvent(state, action.event);

    case 'toast/push':
      return pushToast(state, action.kind, action.message);

    case 'toast/dismiss':
      return { ...state, toasts: state.toasts.filter((toast) => toast.id !== action.id) };
  }
}
