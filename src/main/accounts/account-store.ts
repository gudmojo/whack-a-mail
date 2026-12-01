import type { Account, OAuthClientConfig } from '../../shared/types';
import type { Cipher } from '../storage/cipher';
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file';

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds at which the access token stops working. */
  expiresAt: number;
}

interface PersistedAccount {
  id: string;
  email: string;
  addedAt: number;
  /** Encrypted JSON of StoredTokens. */
  tokens: string;
}

interface PersistedState {
  version: 1;
  activeAccountId: string | null;
  /** Encrypted JSON of OAuthClientConfig. */
  oauthClient?: string;
  accounts: PersistedAccount[];
}

const EMPTY: PersistedState = { version: 1, activeAccountId: null, accounts: [] };

/**
 * The connected Gmail accounts, which one is active, and their OAuth tokens.
 * Everything lives in one JSON file; secrets inside it are encrypted with the given cipher.
 */
export class AccountStore {
  private state: PersistedState;

  constructor(
    private readonly filePath: string,
    private readonly cipher: Cipher,
  ) {
    this.state = this.load();
  }

  listAccounts(): Account[] {
    return this.state.accounts.map(({ id, email }) => ({ id, email }));
  }

  hasAccount(accountId: string): boolean {
    return this.state.accounts.some((a) => a.id === accountId);
  }

  getActiveAccountId(): string | null {
    return this.state.activeAccountId;
  }

  setActiveAccount(accountId: string): void {
    if (!this.hasAccount(accountId)) throw new Error(`Unknown account: ${accountId}`);
    this.state.activeAccountId = accountId;
    this.save();
  }

  /** Adds an account, or replaces the tokens of an existing one. The account becomes active. */
  upsertAccount(email: string, tokens: StoredTokens): Account {
    const id = email.trim().toLowerCase();
    const encrypted = this.cipher.encrypt(JSON.stringify(tokens));
    const existing = this.state.accounts.find((a) => a.id === id);
    if (existing) {
      existing.tokens = encrypted;
    } else {
      this.state.accounts.push({ id, email: email.trim(), addedAt: Date.now(), tokens: encrypted });
    }
    this.state.activeAccountId = id;
    this.save();
    return { id, email: existing?.email ?? email.trim() };
  }

  /** Removes an account and its tokens. If it was active, the first remaining account takes over. */
  removeAccount(accountId: string): void {
    this.state.accounts = this.state.accounts.filter((a) => a.id !== accountId);
    if (this.state.activeAccountId === accountId) {
      this.state.activeAccountId = this.state.accounts[0]?.id ?? null;
    }
    this.save();
  }

  getTokens(accountId: string): StoredTokens | undefined {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account) return undefined;
    return JSON.parse(this.cipher.decrypt(account.tokens)) as StoredTokens;
  }

  setTokens(accountId: string, tokens: StoredTokens): void {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account) throw new Error(`Unknown account: ${accountId}`);
    account.tokens = this.cipher.encrypt(JSON.stringify(tokens));
    this.save();
  }

  getOAuthClient(): OAuthClientConfig | undefined {
    if (!this.state.oauthClient) return undefined;
    return JSON.parse(this.cipher.decrypt(this.state.oauthClient)) as OAuthClientConfig;
  }

  setOAuthClient(client: OAuthClientConfig): void {
    this.state.oauthClient = this.cipher.encrypt(JSON.stringify(client));
    this.save();
  }

  private load(): PersistedState {
    const raw = readJsonFile(this.filePath) as Partial<PersistedState> | undefined;
    if (!raw || raw.version !== 1 || !Array.isArray(raw.accounts)) return structuredClone(EMPTY);
    const accounts = raw.accounts.filter(
      (a): a is PersistedAccount =>
        typeof a?.id === 'string' && typeof a.email === 'string' && typeof a.tokens === 'string',
    );
    const activeAccountId = accounts.some((a) => a.id === raw.activeAccountId)
      ? (raw.activeAccountId ?? null)
      : (accounts[0]?.id ?? null);
    return {
      version: 1,
      activeAccountId,
      oauthClient: typeof raw.oauthClient === 'string' ? raw.oauthClient : undefined,
      accounts,
    };
  }

  private save(): void {
    writeJsonFileAtomic(this.filePath, this.state);
  }
}
