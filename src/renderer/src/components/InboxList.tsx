import type { EmailSummary } from '../../../shared/types';
import type { InboxState } from '../state/app-state';
import type { ViewMode } from '../lib/view-mode';
import { EmailRow, type Point } from './EmailRow';
import { EmailTile } from './EmailTile';

interface InboxListProps {
  inbox: InboxState;
  view: ViewMode;
  now: number;
  onWhack(email: EmailSummary, at: Point): void;
  onStar(email: EmailSummary, at: Point): void;
  onRefresh(): void;
  onSignInAgain(): void;
}

export function InboxList({ inbox, view, now, onWhack, onStar, onRefresh, onSignInAgain }: InboxListProps) {
  if (inbox.status === 'idle' || inbox.status === 'loading') {
    return (
      <div className="inbox-state" role="status">
        <p className="neon-heading neon-pulse">Loading inbox…</p>
      </div>
    );
  }

  if (inbox.status === 'error') {
    const needsSignIn = inbox.error?.code === 'auth-required';
    return (
      <div className="inbox-state" role="alert">
        <p className="neon-heading neon-danger">Could not load the inbox</p>
        <p className="inbox-state-detail">{inbox.error?.message}</p>
        {needsSignIn ? (
          <button type="button" className="button button-primary" onClick={onSignInAgain}>
            Sign in again
          </button>
        ) : (
          <button type="button" className="button button-primary" onClick={onRefresh}>
            Try again
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      {inbox.newCount > 0 && (
        <button type="button" className="new-mail-pill" onClick={onRefresh}>
          ▲ {inbox.newCount} new — refresh
        </button>
      )}
      {inbox.emails.length === 0 ? (
        <div className="inbox-state" role="status">
          <p className="neon-heading neon-lime">Inbox zero</p>
          <p className="inbox-state-detail">
            {inbox.hasMore ? 'Fetching the next batch…' : 'Nothing left to whack.'}
          </p>
        </div>
      ) : view === 'tiles' ? (
        <ul className="inbox-tiles" aria-label="Inbox">
          {inbox.emails.map((email) => (
            <EmailTile key={email.id} email={email} now={now} onWhack={onWhack} onStar={onStar} />
          ))}
        </ul>
      ) : (
        <ul className="inbox-list" aria-label="Inbox">
          {inbox.emails.map((email) => (
            <EmailRow key={email.id} email={email} now={now} onWhack={onWhack} onStar={onStar} />
          ))}
        </ul>
      )}
    </>
  );
}
