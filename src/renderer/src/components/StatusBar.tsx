import { BoltIcon } from './icons';

interface StatusBarProps {
  visibleCount: number;
  hasMore: boolean;
  pendingCount: number;
  retryingReason?: string;
  score: { whacked: number; starred: number };
}

export function StatusBar({ visibleCount, hasMore, pendingCount, retryingReason, score }: StatusBarProps) {
  return (
    <footer className="status-bar">
      <span className="status-item" data-testid="visible-count">
        <span className="status-dot" aria-hidden="true" />
        {visibleCount}
        {hasMore ? '+' : ''} in view
      </span>
      {pendingCount > 0 && (
        <span
          className={`status-item status-pending${retryingReason ? ' is-retrying' : ''}`}
          data-testid="pending-count"
          title={retryingReason ? `Retrying: ${retryingReason}` : 'Label changes being sent to Gmail'}
        >
          <BoltIcon />
          {pendingCount} in flight{retryingReason ? ' · retrying' : ''}
        </span>
      )}
      <span className="status-spacer" />
      <span className="status-item status-score" data-testid="score-whacked">
        Whacked <strong>{score.whacked}</strong>
      </span>
      <span className="status-item status-score status-star" data-testid="score-starred">
        Starred <strong>{score.starred}</strong>
      </span>
    </footer>
  );
}
