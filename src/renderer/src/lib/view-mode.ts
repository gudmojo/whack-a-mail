/** How the inbox is laid out: one line per email, or a grid of tiles. */
export type ViewMode = 'list' | 'tiles';

/** The part of `localStorage` the view choice needs; tests pass an in-memory one. */
export type ViewModeStorage = Pick<Storage, 'getItem' | 'setItem'>;

const STORAGE_KEY = 'whack.viewMode';

// Storage access can throw (disabled, full). The layout choice is a nicety, so fall back to
// the list instead of failing the render or the click.

export function readViewMode(storage: ViewModeStorage | undefined): ViewMode {
  try {
    return storage?.getItem(STORAGE_KEY) === 'tiles' ? 'tiles' : 'list';
  } catch {
    return 'list';
  }
}

export function saveViewMode(storage: ViewModeStorage | undefined, mode: ViewMode): void {
  try {
    storage?.setItem(STORAGE_KEY, mode);
  } catch {
    // Not remembered; the view still switches.
  }
}
