import { describe, expect, it } from 'vitest';
import { readViewMode, saveViewMode, type ViewModeStorage } from './view-mode';

function memoryStorage(): ViewModeStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

const brokenStorage: ViewModeStorage = {
  getItem: () => {
    throw new Error('storage is disabled');
  },
  setItem: () => {
    throw new Error('storage is full');
  },
};

describe('view mode storage', () => {
  it('starts with the list when nothing is stored', () => {
    expect(readViewMode(memoryStorage())).toBe('list');
    expect(readViewMode(undefined)).toBe('list');
  });

  it('reads back what was saved', () => {
    const storage = memoryStorage();
    saveViewMode(storage, 'tiles');
    expect(readViewMode(storage)).toBe('tiles');
    saveViewMode(storage, 'list');
    expect(readViewMode(storage)).toBe('list');
  });

  it('falls back to the list for a value it does not know', () => {
    const storage = memoryStorage();
    storage.data.set('whack.viewMode', 'carousel');
    expect(readViewMode(storage)).toBe('list');
  });

  it('survives storage that throws', () => {
    expect(readViewMode(brokenStorage)).toBe('list');
    expect(() => saveViewMode(brokenStorage, 'tiles')).not.toThrow();
  });
});
