import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../test-support/tmp';
import { createPlainCipher, type Cipher } from '../storage/cipher';
import { AccountStore, type StoredTokens } from './account-store';

const tokens = (suffix: string): StoredTokens => ({
  accessToken: `access-${suffix}`,
  refreshToken: `refresh-${suffix}`,
  expiresAt: 1_900_000_000_000,
});

/** Reversible but unreadable, so a test can prove secrets are passed through the cipher. */
const scramblingCipher: Cipher = {
  encrypt: (plain) => Buffer.from(plain, 'utf8').toString('hex'),
  decrypt: (stored) => Buffer.from(stored, 'hex').toString('utf8'),
};

function newStore(cipher: Cipher = createPlainCipher()): { store: AccountStore; path: string } {
  const path = join(tempDir(), 'accounts.json');
  return { store: new AccountStore(path, cipher), path };
}

describe('AccountStore', () => {
  it('starts empty', () => {
    const { store } = newStore();
    expect(store.listAccounts()).toEqual([]);
    expect(store.getActiveAccountId()).toBeNull();
    expect(store.getOAuthClient()).toBeUndefined();
  });

  it('adds accounts, keyed by lower-cased address, and activates the newest', () => {
    const { store } = newStore();
    const ada = store.upsertAccount('Ada@Example.com', tokens('ada'));
    expect(ada).toEqual({ id: 'ada@example.com', email: 'Ada@Example.com' });
    store.upsertAccount('bob@example.com', tokens('bob'));

    expect(store.listAccounts().map((a) => a.id)).toEqual(['ada@example.com', 'bob@example.com']);
    expect(store.getActiveAccountId()).toBe('bob@example.com');
    expect(store.getTokens('ada@example.com')).toEqual(tokens('ada'));
  });

  it('replaces the tokens of an account that signs in again instead of duplicating it', () => {
    const { store } = newStore();
    store.upsertAccount('ada@example.com', tokens('old'));
    store.upsertAccount('ADA@example.com', tokens('new'));
    expect(store.listAccounts()).toHaveLength(1);
    expect(store.getTokens('ada@example.com')).toEqual(tokens('new'));
  });

  it('switches the active account and rejects unknown ones', () => {
    const { store } = newStore();
    store.upsertAccount('ada@example.com', tokens('ada'));
    store.upsertAccount('bob@example.com', tokens('bob'));
    store.setActiveAccount('ada@example.com');
    expect(store.getActiveAccountId()).toBe('ada@example.com');
    expect(() => store.setActiveAccount('nobody@example.com')).toThrow(/Unknown account/);
  });

  it('removes an account and hands the active slot to a remaining one', () => {
    const { store } = newStore();
    store.upsertAccount('ada@example.com', tokens('ada'));
    store.upsertAccount('bob@example.com', tokens('bob'));
    store.removeAccount('bob@example.com');
    expect(store.listAccounts().map((a) => a.id)).toEqual(['ada@example.com']);
    expect(store.getActiveAccountId()).toBe('ada@example.com');
    expect(store.getTokens('bob@example.com')).toBeUndefined();

    store.removeAccount('ada@example.com');
    expect(store.getActiveAccountId()).toBeNull();
  });

  it('updates tokens after a refresh', () => {
    const { store } = newStore();
    store.upsertAccount('ada@example.com', tokens('ada'));
    store.setTokens('ada@example.com', tokens('fresh'));
    expect(store.getTokens('ada@example.com')).toEqual(tokens('fresh'));
    expect(() => store.setTokens('nobody@example.com', tokens('x'))).toThrow(/Unknown account/);
  });

  it('persists everything across restarts', () => {
    const { store, path } = newStore();
    store.setOAuthClient({ clientId: 'client-id', clientSecret: 'client-secret' });
    store.upsertAccount('ada@example.com', tokens('ada'));
    store.upsertAccount('bob@example.com', tokens('bob'));
    store.setActiveAccount('ada@example.com');

    const reopened = new AccountStore(path, createPlainCipher());
    expect(reopened.listAccounts().map((a) => a.id)).toEqual(['ada@example.com', 'bob@example.com']);
    expect(reopened.getActiveAccountId()).toBe('ada@example.com');
    expect(reopened.getTokens('bob@example.com')).toEqual(tokens('bob'));
    expect(reopened.getOAuthClient()).toEqual({ clientId: 'client-id', clientSecret: 'client-secret' });
  });

  it('never writes tokens or the client secret to disk unencrypted', () => {
    const { store, path } = newStore(scramblingCipher);
    store.setOAuthClient({ clientId: 'client-id', clientSecret: 'client-secret' });
    store.upsertAccount('ada@example.com', tokens('ada'));

    const onDisk = readFileSync(path, 'utf8');
    expect(onDisk).not.toContain('access-ada');
    expect(onDisk).not.toContain('refresh-ada');
    expect(onDisk).not.toContain('client-secret');
    expect(onDisk).toContain('ada@example.com'); // addresses are not secret
  });

  it('starts clean when the file is unreadable or from an unknown version', () => {
    const dir = tempDir();
    const corrupt = join(dir, 'corrupt.json');
    writeFileSync(corrupt, 'garbage');
    expect(new AccountStore(corrupt, createPlainCipher()).listAccounts()).toEqual([]);

    const future = join(dir, 'future.json');
    writeFileSync(future, JSON.stringify({ version: 99, accounts: [{ id: 'x' }] }));
    expect(new AccountStore(future, createPlainCipher()).listAccounts()).toEqual([]);
  });

  it('repairs an active account id that points at nothing', () => {
    const { store, path } = newStore();
    store.upsertAccount('ada@example.com', tokens('ada'));
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { activeAccountId: string };
    raw.activeAccountId = 'ghost@example.com';
    writeFileSync(path, JSON.stringify(raw));

    expect(new AccountStore(path, createPlainCipher()).getActiveAccountId()).toBe('ada@example.com');
  });
});
