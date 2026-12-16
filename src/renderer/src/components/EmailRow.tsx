import type { MouseEvent } from 'react';
import type { EmailSummary } from '../../../shared/types';
import { formatFull, formatWhen } from '../lib/format';
import { StarIcon } from './icons';

export interface Point {
  x: number;
  y: number;
}

interface EmailRowProps {
  email: EmailSummary;
  now: number;
  onWhack(email: EmailSummary, at: Point): void;
  onStar(email: EmailSummary, at: Point): void;
}

/** Where the click landed; keyboard activation has no pointer position, so use the element's centre. */
export function clickPoint(event: MouseEvent<HTMLElement>): Point {
  if (event.detail > 0) return { x: event.clientX, y: event.clientY };
  const box = event.currentTarget.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/**
 * One email. The row is two buttons side by side: a small star, and everything else, which is
 * the whack target. A single click on either removes the row at once.
 */
export function EmailRow({ email, now, onWhack, onStar }: EmailRowProps) {
  const who = email.from.name;
  return (
    <li
      className={`email-row${email.unread ? ' is-unread' : ''}`}
      data-testid="email-row"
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
        <span className="email-text">
          <span className="email-subject">{email.subject}</span>
          {email.snippet && <span className="email-preview">{email.snippet}</span>}
        </span>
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
