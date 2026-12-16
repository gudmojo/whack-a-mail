import type { ViewMode } from '../lib/view-mode';
import { ListIcon, TilesIcon } from './icons';

interface ViewSwitcherProps {
  mode: ViewMode;
  onChange(mode: ViewMode): void;
}

const VIEWS = [
  { mode: 'list', label: 'List view', Icon: ListIcon },
  { mode: 'tiles', label: 'Tile view', Icon: TilesIcon },
] as const;

export function ViewSwitcher({ mode, onChange }: ViewSwitcherProps) {
  return (
    <div className="view-switcher" role="group" aria-label="View">
      {VIEWS.map(({ mode: view, label, Icon }) => (
        <button
          key={view}
          type="button"
          className={`icon-button${view === mode ? ' is-active' : ''}`}
          aria-label={label}
          aria-pressed={view === mode}
          title={label}
          onClick={() => onChange(view)}
        >
          <Icon />
        </button>
      ))}
    </div>
  );
}
