import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Reads a JSON file. Returns undefined when the file is missing. A file that cannot be parsed
 * is moved aside (`<name>.corrupt-<timestamp>`) so the app can start clean without losing it.
 */
export function readJsonFile(path: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch {
    renameSync(path, `${path}.corrupt-${Date.now()}`);
    return undefined;
  }
}

/** Writes JSON through a temp file and a rename, so a crash never leaves a half-written file. */
export function writeJsonFileAtomic(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}
