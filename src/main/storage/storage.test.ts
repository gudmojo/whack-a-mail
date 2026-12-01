import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../test-support/tmp';
import { createPlainCipher, createSafeStorageCipher, type SafeStorageLike } from './cipher';
import { readJsonFile, writeJsonFileAtomic } from './json-file';

/** Stands in for Electron's safeStorage: "encrypts" by XOR so the output is unreadable. */
function fakeSafeStorage(available = true): SafeStorageLike {
  const xor = (input: Buffer): Buffer => Buffer.from(input.map((byte) => byte ^ 0x5a));
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => xor(Buffer.from(plain, 'utf8')),
    decryptString: (encrypted) => xor(encrypted).toString('utf8'),
  };
}

describe('safe-storage cipher', () => {
  it('round-trips a secret without leaving it readable', () => {
    const cipher = createSafeStorageCipher(fakeSafeStorage());
    const stored = cipher.encrypt('refresh-token-123');
    expect(stored).not.toContain('refresh-token-123');
    expect(cipher.decrypt(stored)).toBe('refresh-token-123');
  });

  it('refuses to store secrets when the Keychain is unavailable', () => {
    const cipher = createSafeStorageCipher(fakeSafeStorage(false));
    expect(() => cipher.encrypt('secret')).toThrow(/Keychain/);
  });

  it('rejects values written by another cipher', () => {
    const cipher = createSafeStorageCipher(fakeSafeStorage());
    expect(() => cipher.decrypt(createPlainCipher().encrypt('secret'))).toThrow();
  });
});

describe('plain cipher (tests only)', () => {
  it('round-trips and rejects foreign values', () => {
    const cipher = createPlainCipher();
    expect(cipher.decrypt(cipher.encrypt('abc'))).toBe('abc');
    expect(() => cipher.decrypt('safe:AAAA')).toThrow();
  });
});

describe('json files', () => {
  it('returns undefined for a missing file', () => {
    expect(readJsonFile(join(tempDir(), 'nope.json'))).toBeUndefined();
  });

  it('writes atomically, creating directories, readable only by the user', () => {
    const path = join(tempDir(), 'nested', 'data.json');
    writeJsonFileAtomic(path, { hello: 'world' });
    expect(readJsonFile(path)).toEqual({ hello: 'world' });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(path, '..'))).toEqual(['data.json']); // no temp file left behind
  });

  it('moves a corrupt file aside instead of crashing or deleting it', () => {
    const dir = tempDir();
    const path = join(dir, 'data.json');
    writeFileSync(path, '{ not json');
    expect(readJsonFile(path)).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    const [moved] = readdirSync(dir);
    expect(moved).toMatch(/^data\.json\.corrupt-\d+$/);
    expect(readFileSync(join(dir, moved as string), 'utf8')).toBe('{ not json');
  });
});
