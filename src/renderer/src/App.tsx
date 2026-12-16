import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties } from 'react';
import type { EmailSummary, LabelAction, OAuthClientConfig, WhackApi } from '../../shared/types';
import { AccountSwitcher } from './components/AccountSwitcher';
import type { Point } from './components/EmailRow';
import { RefreshIcon } from './components/icons';
import { InboxList } from './components/InboxList';
import { SetupScreen } from './components/SetupScreen';
import { StatusBar } from './components/StatusBar';
import { Toasts } from './components/Toasts';
import { ViewSwitcher } from './components/ViewSwitcher';
import { accountColor } from './lib/format';
import { readViewMode, saveViewMode, type ViewMode, type ViewModeStorage } from './lib/view-mode';
import { appReducer, initialState, type LoadMode } from './state/app-state';

/** Top the list up in the background once this few rows are left. */
const REFILL_THRESHOLD = 12;
const BURST_MS = 600;
const WHACK_WORDS = ['WHACK!', 'POW!', 'BONK!', 'ZAP!', 'BYE!'];

interface Burst {
  id: number;
  x: number;
  y: number;
  kind: LabelAction;
  word: string;
}

/** The current time, refreshed every half minute so "today" and the clock times stay right. */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

interface AppProps {
  api: WhackApi;
  /** Where the list/tiles choice is kept between launches. Without it the choice lasts for the session. */
  storage?: ViewModeStorage;
}

export function App({ api, storage }: AppProps) {
  const [state, dispatch] = useReducer(appReducer, initialState);
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode(storage));
  const [bursts, setBursts] = useState<Burst[]>([]);
  const nextBurstId = useRef(1);
  const now = useNow();

  const activeId = state.activeAccountId;
  const activeAccount = state.accounts.find((account) => account.id === activeId);
  const inbox = activeId ? state.inboxes[activeId] : undefined;

  const loadInbox = useCallback(
    async (accountId: string, mode: LoadMode): Promise<void> => {
      dispatch({ type: 'inbox/loading', accountId });
      const result = await api.listInbox(accountId);
      if (result.ok) dispatch({ type: 'inbox/loaded', accountId, page: result.value, mode });
      else dispatch({ type: 'inbox/failed', accountId, error: result.error, mode });
    },
    [api],
  );

  // Boot: fetch accounts and start listening to the label worker.
  useEffect(() => {
    let cancelled = false;
    void api.getSnapshot().then((snapshot) => {
      if (!cancelled) dispatch({ type: 'snapshot', snapshot });
    });
    const unsubscribe = api.onLabelEvent((event) => dispatch({ type: 'label/event', event }));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [api]);

  // Whenever the active account has never been loaded, load it.
  const activeStatus = inbox?.status;
  useEffect(() => {
    if (activeId && activeStatus === 'idle') void loadInbox(activeId, 'replace');
  }, [activeId, activeStatus, loadInbox]);

  const refresh = useCallback(() => {
    if (activeId) void loadInbox(activeId, 'replace');
  }, [activeId, loadInbox]);

  useEffect(() => api.onRefreshRequested(refresh), [api, refresh]);

  const switchAccount = useCallback(
    (accountId: string) => {
      if (accountId === activeId) return;
      dispatch({ type: 'account/switched', accountId });
      void api.setActiveAccount(accountId);
      // Already on screen from earlier: top it up without moving rows around.
      if (state.inboxes[accountId]?.status === 'ready') void loadInbox(accountId, 'refill');
    },
    [activeId, api, loadInbox, state.inboxes],
  );

  // ⌘1…⌘9 jump straight to an account.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.metaKey || event.altKey || event.shiftKey || event.ctrlKey) return;
      const index = Number(event.key) - 1;
      const account = Number.isInteger(index) ? state.accounts[index] : undefined;
      if (!account) return;
      event.preventDefault();
      switchAccount(account.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.accounts, switchAccount]);

  const addAccount = useCallback(
    async (loginHint?: string): Promise<void> => {
      dispatch({ type: 'account/adding', adding: true });
      const result = await api.addAccount(loginHint ? { loginHint } : undefined);
      dispatch({ type: 'account/adding', adding: false });
      if (result.ok) {
        dispatch({ type: 'snapshot', snapshot: result.value });
        if (result.value.activeAccountId) void loadInbox(result.value.activeAccountId, 'replace');
      } else if (result.error.code !== 'cancelled') {
        dispatch({ type: 'toast/push', kind: 'error', message: `Sign-in failed: ${result.error.message}` });
      }
    },
    [api, loadInbox],
  );

  const removeAccount = useCallback(
    async (accountId: string): Promise<void> => {
      const result = await api.removeAccount(accountId);
      if (result.ok) dispatch({ type: 'snapshot', snapshot: result.value });
      else dispatch({ type: 'toast/push', kind: 'error', message: result.error.message });
    },
    [api],
  );

  const saveClient = useCallback(
    async (client: OAuthClientConfig): Promise<void> => {
      const result = await api.saveOAuthClient(client);
      if (result.ok) dispatch({ type: 'snapshot', snapshot: result.value });
      else dispatch({ type: 'toast/push', kind: 'error', message: result.error.message });
    },
    [api],
  );

  /** A click on a row or its star: the row goes now, Gmail hears about it from the worker. */
  const act = useCallback(
    (email: EmailSummary, action: LabelAction, at: Point) => {
      if (!activeId || !inbox) return;
      dispatch({ type: 'email/removed', accountId: activeId, messageId: email.id, action });
      api.applyLabelAction({ accountId: activeId, messageId: email.id, action });

      const id = nextBurstId.current++;
      const word =
        action === 'star' ? '★' : (WHACK_WORDS[Math.floor(Math.random() * WHACK_WORDS.length)] as string);
      setBursts((current) => [...current, { id, x: at.x, y: at.y, kind: action, word }]);
      setTimeout(() => setBursts((current) => current.filter((burst) => burst.id !== id)), BURST_MS);

      if (inbox.hasMore && !inbox.busy && inbox.emails.length - 1 <= REFILL_THRESHOLD) {
        void loadInbox(activeId, 'refill');
      }
    },
    [activeId, api, inbox, loadInbox],
  );

  const whack = useCallback((email: EmailSummary, at: Point) => act(email, 'whack', at), [act]);
  const star = useCallback((email: EmailSummary, at: Point) => act(email, 'star', at), [act]);
  const dismissToast = useCallback((id: number) => dispatch({ type: 'toast/dismiss', id }), []);

  const changeView = useCallback(
    (mode: ViewMode) => {
      setViewMode(mode);
      saveViewMode(storage, mode);
    },
    [storage],
  );

  if (!state.booted) {
    return (
      <div className="app">
        <header className="title-bar" />
        <div className="inbox-state" role="status">
          <p className="neon-heading neon-pulse">Booting…</p>
        </div>
      </div>
    );
  }

  const hasAccounts = state.accounts.length > 0;
  const appStyle = activeAccount
    ? ({ '--account-color': accountColor(activeAccount.id) } as CSSProperties)
    : undefined;

  return (
    <div className="app" style={appStyle}>
      <header className="title-bar">
        {hasAccounts && (
          <>
            <h1 className="logo">
              Whack<span className="logo-dash">-a-</span>Mail
            </h1>
            <div className="title-bar-actions">
              <button
                type="button"
                className={`icon-button${inbox?.busy ? ' is-spinning' : ''}`}
                aria-label="Refresh inbox"
                title="Refresh inbox (⌘R)"
                onClick={refresh}
              >
                <RefreshIcon />
              </button>
              <ViewSwitcher mode={viewMode} onChange={changeView} />
              <AccountSwitcher
                accounts={state.accounts}
                activeAccountId={activeId}
                pendingCounts={state.pendingCounts}
                onSwitch={switchAccount}
                onAdd={() => void addAccount()}
                onRemove={(accountId) => void removeAccount(accountId)}
              />
            </div>
          </>
        )}
      </header>

      {hasAccounts ? (
        <main className="inbox">
          {inbox && (
            <InboxList
              inbox={inbox}
              view={viewMode}
              now={now}
              onWhack={whack}
              onStar={star}
              onRefresh={refresh}
              onSignInAgain={() => void addAccount(activeAccount?.email)}
            />
          )}
        </main>
      ) : (
        <SetupScreen
          oauthClientConfigured={state.oauthClientConfigured}
          onSaveClient={(client) => void saveClient(client)}
          onConnect={() => void addAccount()}
        />
      )}

      {hasAccounts && inbox && activeId && (
        <StatusBar
          visibleCount={inbox.emails.length}
          hasMore={inbox.hasMore}
          pendingCount={state.pendingCounts[activeId] ?? 0}
          retryingReason={state.retrying[activeId]}
          score={state.score}
        />
      )}

      <Toasts toasts={state.toasts} onDismiss={dismissToast} />

      {state.addingAccount && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Signing in">
          <div className="overlay-card">
            <p className="neon-heading neon-pulse">Waiting for Google…</p>
            <p>Finish signing in in your browser, then come back here.</p>
            <button type="button" className="button button-ghost" onClick={() => void api.cancelAddAccount()}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="burst-layer" aria-hidden="true">
        {bursts.map((burst) => (
          <span
            key={burst.id}
            className={`burst burst-${burst.kind}`}
            style={{ left: burst.x, top: burst.y }}
          >
            {burst.word}
          </span>
        ))}
      </div>
    </div>
  );
}
