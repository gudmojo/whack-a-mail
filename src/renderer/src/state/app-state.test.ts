import { describe, expect, it } from 'vitest';
import type { AppSnapshot, EmailSummary, LabelJob } from '../../../shared/types';
import { appReducer, initialState, type AppAction, type AppState } from './app-state';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';

function mail(id: string, receivedAt: number): EmailSummary {
  return {
    id,
    threadId: `t-${id}`,
    from: { name: 'Sender', email: 'sender@example.com' },
    subject: `Subject ${id}`,
    snippet: 'Preview',
    receivedAt,
    unread: false,
  };
}

const snapshot = (overrides: Partial<AppSnapshot> = {}): AppSnapshot => ({
  accounts: [
    { id: ADA, email: ADA },
    { id: BOB, email: BOB },
  ],
  activeAccountId: ADA,
  oauthClientConfigured: true,
  pendingCounts: {},
  ...overrides,
});

const run = (state: AppState, ...actions: AppAction[]): AppState => actions.reduce(appReducer, state);

/** Two accounts; Ada's inbox shows c (newest), b, a. */
function loaded(): AppState {
  return run(
    initialState,
    { type: 'snapshot', snapshot: snapshot() },
    { type: 'inbox/loading', accountId: ADA },
    {
      type: 'inbox/loaded',
      accountId: ADA,
      mode: 'replace',
      page: { emails: [mail('a', 100), mail('c', 300), mail('b', 200)], hasMore: true },
    },
  );
}

const ids = (state: AppState, accountId = ADA): string[] =>
  state.inboxes[accountId]?.emails.map((email) => email.id) ?? [];

const job = (messageId: string, action: LabelJob['action'] = 'whack', accountId = ADA): LabelJob => ({
  accountId,
  messageId,
  action,
});

describe('appReducer', () => {
  describe('snapshot', () => {
    it('boots with an idle inbox per account', () => {
      const state = run(initialState, {
        type: 'snapshot',
        snapshot: snapshot({ pendingCounts: { [ADA]: 2 } }),
      });
      expect(state.booted).toBe(true);
      expect(state.activeAccountId).toBe(ADA);
      expect(state.inboxes[ADA]?.status).toBe('idle');
      expect(state.inboxes[BOB]?.status).toBe('idle');
      expect(state.pendingCounts).toEqual({ [ADA]: 2 });
    });

    it('keeps inboxes that are already loaded and drops those of removed accounts', () => {
      const state = run(loaded(), {
        type: 'snapshot',
        snapshot: snapshot({ accounts: [{ id: ADA, email: ADA }] }),
      });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
      expect(state.inboxes[BOB]).toBeUndefined();
    });
  });

  describe('loading', () => {
    it('shows a loading state the first time, then the emails newest first', () => {
      const loading = run(
        initialState,
        { type: 'snapshot', snapshot: snapshot() },
        { type: 'inbox/loading', accountId: ADA },
      );
      expect(loading.inboxes[ADA]).toMatchObject({ status: 'loading', busy: true });

      const state = loaded();
      expect(state.inboxes[ADA]).toMatchObject({ status: 'ready', busy: false, hasMore: true });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
    });

    it('keeps showing the list while it refreshes', () => {
      const state = run(loaded(), { type: 'inbox/loading', accountId: ADA });
      expect(state.inboxes[ADA]).toMatchObject({ status: 'ready', busy: true });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
    });

    it('shows an error when a load fails', () => {
      const state = run(
        initialState,
        { type: 'snapshot', snapshot: snapshot() },
        { type: 'inbox/loading', accountId: ADA },
        {
          type: 'inbox/failed',
          accountId: ADA,
          mode: 'replace',
          error: { code: 'network', message: 'Offline' },
        },
      );
      expect(state.inboxes[ADA]).toMatchObject({
        status: 'error',
        busy: false,
        error: { code: 'network', message: 'Offline' },
      });
    });

    it('clears the error on the next successful load', () => {
      const state = run(
        loaded(),
        {
          type: 'inbox/failed',
          accountId: ADA,
          mode: 'replace',
          error: { code: 'network', message: 'Offline' },
        },
        {
          type: 'inbox/loaded',
          accountId: ADA,
          mode: 'replace',
          page: { emails: [mail('z', 1)], hasMore: false },
        },
      );
      expect(state.inboxes[ADA]).toMatchObject({ status: 'ready', error: undefined });
      expect(ids(state)).toEqual(['z']);
    });

    it('leaves the list alone when a background refill fails', () => {
      const state = run(
        loaded(),
        { type: 'inbox/loading', accountId: ADA },
        {
          type: 'inbox/failed',
          accountId: ADA,
          mode: 'refill',
          error: { code: 'network', message: 'Offline' },
        },
      );
      expect(state.inboxes[ADA]).toMatchObject({ status: 'ready', busy: false });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
    });

    it('ignores results for an account that is gone', () => {
      const state = loaded();
      const next = run(state, {
        type: 'inbox/loaded',
        accountId: 'gone@example.com',
        mode: 'replace',
        page: { emails: [mail('x', 1)], hasMore: false },
      });
      expect(next).toBe(state);
    });
  });

  describe('clicking an email away', () => {
    it('removes the row at once and remembers it until Gmail confirms', () => {
      const state = run(loaded(), { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'whack' });
      expect(ids(state)).toEqual(['c', 'a']);
      expect(state.inboxes[ADA]?.limbo.b).toMatchObject({ action: 'whack', email: { id: 'b' } });
      expect(state.pendingCounts[ADA]).toBe(1);
      expect(state.score).toEqual({ whacked: 1, starred: 0 });
    });

    it('counts stars separately', () => {
      const state = run(
        loaded(),
        { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'star' },
        { type: 'email/removed', accountId: ADA, messageId: 'c', action: 'whack' },
      );
      expect(ids(state)).toEqual(['a']);
      expect(state.score).toEqual({ whacked: 1, starred: 1 });
      expect(state.pendingCounts[ADA]).toBe(2);
    });

    it('ignores an email that is not in the list (a double click, say)', () => {
      const once = run(loaded(), { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'whack' });
      const twice = run(once, { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'whack' });
      expect(twice).toBe(once);
    });

    it('does not let a refresh bring back an email whose job is still pending', () => {
      const state = run(
        loaded(),
        { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'whack' },
        {
          type: 'inbox/loaded',
          accountId: ADA,
          mode: 'replace',
          // Gmail has not processed the whack yet, so it still lists b.
          page: { emails: [mail('c', 300), mail('b', 200), mail('a', 100)], hasMore: false },
        },
      );
      expect(ids(state)).toEqual(['c', 'a']);
    });
  });

  describe('worker reports', () => {
    const whackB = (): AppState =>
      run(loaded(), { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'whack' });

    it('done: the email stays gone and the job is no longer pending', () => {
      const state = run(whackB(), { type: 'label/event', event: { type: 'done', job: job('b') } });
      expect(ids(state)).toEqual(['c', 'a']);
      expect(state.inboxes[ADA]?.limbo).toEqual({});
      expect(state.pendingCounts[ADA]).toBe(0);
      expect(state.score.whacked).toBe(1);
      expect(state.toasts).toEqual([]);
    });

    it('retrying: remembers why, until a job settles', () => {
      const retrying = run(whackB(), {
        type: 'label/event',
        event: {
          type: 'retrying',
          job: job('b'),
          attempt: 1,
          delayMs: 1000,
          reason: 'Could not reach Gmail',
        },
      });
      expect(retrying.retrying[ADA]).toBe('Could not reach Gmail');
      expect(retrying.pendingCounts[ADA]).toBe(1);
      expect(ids(retrying)).toEqual(['c', 'a']);

      const done = run(retrying, { type: 'label/event', event: { type: 'done', job: job('b') } });
      expect(done.retrying[ADA]).toBeUndefined();
    });

    it('failed: puts the email back where it was and says why', () => {
      const state = run(whackB(), {
        type: 'label/event',
        event: { type: 'failed', job: job('b'), reason: 'Insufficient Permission' },
      });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
      expect(state.inboxes[ADA]?.limbo).toEqual({});
      expect(state.pendingCounts[ADA]).toBe(0);
      expect(state.score.whacked).toBe(0);
      expect(state.toasts).toHaveLength(1);
      expect(state.toasts[0]).toMatchObject({ kind: 'error' });
      expect(state.toasts[0]?.message).toContain('Could not whack “Subject b”');
      expect(state.toasts[0]?.message).toContain('Insufficient Permission');
    });

    it('failed star: restores the row and the star count', () => {
      const state = run(
        loaded(),
        { type: 'email/removed', accountId: ADA, messageId: 'a', action: 'star' },
        { type: 'label/event', event: { type: 'failed', job: job('a', 'star'), reason: 'Nope' } },
      );
      expect(ids(state)).toEqual(['c', 'b', 'a']);
      expect(state.score.starred).toBe(0);
      expect(state.toasts[0]?.message).toContain('Could not star');
    });

    it('failed job from an earlier session: nothing to restore, so it points at refresh', () => {
      const state = run(loaded(), {
        type: 'label/event',
        event: { type: 'failed', job: job('from-last-week'), reason: 'Nope' },
      });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
      expect(state.inboxes[ADA]?.newCount).toBe(1);
      expect(state.toasts[0]?.message).toContain('Refresh');
    });

    it('applies to the right account when another one is on screen', () => {
      const state = run(
        whackB(),
        { type: 'account/switched', accountId: BOB },
        { type: 'label/event', event: { type: 'failed', job: job('b'), reason: 'Nope' } },
      );
      expect(state.activeAccountId).toBe(BOB);
      expect(ids(state, ADA)).toEqual(['c', 'b', 'a']);
    });

    it('ignores reports for an account that was removed', () => {
      const state = loaded();
      const next = run(state, {
        type: 'label/event',
        event: { type: 'done', job: job('x', 'whack', 'gone@example.com') },
      });
      expect(next).toBe(state);
    });

    it('never lets the pending count go negative', () => {
      const state = run(loaded(), { type: 'label/event', event: { type: 'done', job: job('unknown') } });
      expect(state.pendingCounts[ADA]).toBe(0);
    });
  });

  describe('background refill never moves rows under the cursor', () => {
    it('appends older emails below the list', () => {
      const state = run(loaded(), {
        type: 'inbox/loaded',
        accountId: ADA,
        mode: 'refill',
        page: {
          emails: [mail('c', 300), mail('b', 200), mail('a', 100), mail('y', 50), mail('z', 60)],
          hasMore: false,
        },
      });
      expect(ids(state)).toEqual(['c', 'b', 'a', 'z', 'y']);
      expect(state.inboxes[ADA]).toMatchObject({ newCount: 0, hasMore: false });
    });

    it('holds newer emails back and counts them instead of inserting them', () => {
      const state = run(loaded(), {
        type: 'inbox/loaded',
        accountId: ADA,
        mode: 'refill',
        page: {
          emails: [mail('brand-new', 999), mail('in-between', 250), mail('c', 300), mail('z', 60)],
          hasMore: true,
        },
      });
      // Existing rows keep their exact positions.
      expect(ids(state).slice(0, 3)).toEqual(['c', 'b', 'a']);
      expect(ids(state)).toEqual(['c', 'b', 'a', 'z']);
      expect(state.inboxes[ADA]?.newCount).toBe(2);
    });

    it('keeps rows that the page no longer contains', () => {
      const state = run(loaded(), {
        type: 'inbox/loaded',
        accountId: ADA,
        mode: 'refill',
        page: { emails: [mail('c', 300)], hasMore: false },
      });
      expect(ids(state)).toEqual(['c', 'b', 'a']);
    });

    it('simply shows the page when the list is empty', () => {
      const emptied = run(
        loaded(),
        { type: 'email/removed', accountId: ADA, messageId: 'a', action: 'whack' },
        { type: 'email/removed', accountId: ADA, messageId: 'b', action: 'whack' },
        { type: 'email/removed', accountId: ADA, messageId: 'c', action: 'whack' },
      );
      const state = run(emptied, {
        type: 'inbox/loaded',
        accountId: ADA,
        mode: 'refill',
        page: { emails: [mail('c', 300), mail('y', 50), mail('z', 60)], hasMore: false },
      });
      expect(ids(state)).toEqual(['z', 'y']); // c is still pending
    });

    it('a user-requested refresh shows everything and resets the new-mail count', () => {
      const state = run(
        loaded(),
        {
          type: 'inbox/loaded',
          accountId: ADA,
          mode: 'refill',
          page: { emails: [mail('brand-new', 999)], hasMore: false },
        },
        {
          type: 'inbox/loaded',
          accountId: ADA,
          mode: 'replace',
          page: { emails: [mail('brand-new', 999), mail('c', 300)], hasMore: false },
        },
      );
      expect(ids(state)).toEqual(['brand-new', 'c']);
      expect(state.inboxes[ADA]?.newCount).toBe(0);
    });
  });

  describe('accounts', () => {
    it('switches to a known account only', () => {
      const state = loaded();
      expect(run(state, { type: 'account/switched', accountId: BOB }).activeAccountId).toBe(BOB);
      expect(run(state, { type: 'account/switched', accountId: 'nobody@example.com' })).toBe(state);
    });

    it('tracks an in-progress sign-in', () => {
      expect(run(loaded(), { type: 'account/adding', adding: true }).addingAccount).toBe(true);
    });
  });

  describe('toasts', () => {
    it('adds, numbers and dismisses toasts, keeping only the latest four', () => {
      let state = loaded();
      for (let i = 1; i <= 6; i++) {
        state = run(state, { type: 'toast/push', kind: 'info', message: `Toast ${i}` });
      }
      expect(state.toasts.map((toast) => toast.message)).toEqual([
        'Toast 3',
        'Toast 4',
        'Toast 5',
        'Toast 6',
      ]);
      expect(new Set(state.toasts.map((toast) => toast.id)).size).toBe(4);

      const dismissed = run(state, { type: 'toast/dismiss', id: state.toasts[0]!.id });
      expect(dismissed.toasts.map((toast) => toast.message)).toEqual(['Toast 4', 'Toast 5', 'Toast 6']);
    });
  });
});
