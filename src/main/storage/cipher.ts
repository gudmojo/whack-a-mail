/** Encrypts secrets before they are written to disk. */
export interface Cipher {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
}

/** The slice of Electron's `safeStorage` this module needs (backed by the macOS Keychain). */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

const SAFE_PREFIX = 'safe:';
const PLAIN_PREFIX = 'plain:';

export function createSafeStorageCipher(safeStorage: SafeStorageLike): Cipher {
  return {
    encrypt(plain) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('The macOS Keychain is not available, so secrets cannot be stored safely.');
      }
      return SAFE_PREFIX + safeStorage.encryptString(plain).toString('base64');
    },
    decrypt(stored) {
      if (!stored.startsWith(SAFE_PREFIX)) {
        throw new Error('Stored secret was not written by the Keychain cipher.');
      }
      return safeStorage.decryptString(Buffer.from(stored.slice(SAFE_PREFIX.length), 'base64'));
    },
  };
}

/** Stores secrets as plain text. For automated tests only. */
export function createPlainCipher(): Cipher {
  return {
    encrypt: (plain) => PLAIN_PREFIX + plain,
    decrypt(stored) {
      if (!stored.startsWith(PLAIN_PREFIX)) {
        throw new Error('Stored secret was not written by the plain-text cipher.');
      }
      return stored.slice(PLAIN_PREFIX.length);
    },
  };
}
