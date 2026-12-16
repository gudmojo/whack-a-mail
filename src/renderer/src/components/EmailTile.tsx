import type { EmailSummary } from '../../../shared/types';
import { formatFull, formatWhen } from '../lib/format';
import { clickPoint, type Point } from './EmailRow';
import { StarIcon } from './icons';

interface EmailTileProps {
  email: EmailSummary;
  now: number;
  onWhack(email: EmailSummary, at: Point): void;
  onStar(email: EmailSummary, at: Point): void;
}

/**
 * One email as a tile: the same two buttons as a row, with the star in the corner and the
 * rest of the tile as the whack target. The subject wraps instead of being cut at one line;
 * there is no preview text.
 */
export function EmailTile({ email, now, onWhack, onStar }: EmailTileProps) {
  const who = email.from.name;
  return (
    <li
      className={`email-tile${email.unread ? ' is-unread' : ''}`}
      data-testid="email-tile"
      data-message-id={email.id}
    >
      <button
        type="button"
        className="star-button"
        aria-label={`Star email from ${who}: ${email.subject}`}
        title="Star and hide from this list"
        onClick={(event) => onStar(email, clickPoint(event))}
      >
        <StarIcon />
      </button>
      <button
        type="button"
        className="whack-target"
        aria-label={`Whack email from ${who}: ${email.subject}`}
        onClick={(event) => onWhack(email, clickPoint(event))}
      >
        <span className="email-sender" title={email.from.email}>
          {who}
        </span>
        <span className="email-subject">{email.subject}</span>
        <time
          className="email-date"
          dateTime={new Date(email.receivedAt).toISOString()}
          title={formatFull(email.receivedAt)}
        >
          {formatWhen(email.receivedAt, now)}
        </time>
        <span className="whack-chip" aria-hidden="true">
          Whack
        </span>
      </button>
    </li>
  );
}
