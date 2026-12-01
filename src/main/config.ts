import type { OAuthClientConfig } from '../shared/types';

export interface AppConfig {
  gmailBaseUrl: string;
  oauthAuthUrl: string;
  oauthTokenUrl: string;
  /** Overrides Electron's userData directory. Test only. */
  userDataDir?: string;
  /** Store tokens without the macOS Keychain. Test only. */
  insecureStorage: boolean;
  /** Complete sign-in by fetching the auth URL instead of opening a browser. Test only. */
  headlessAuth: boolean;
  /** OAuth client supplied through the environment; takes precedence over the saved one. */
  envOAuthClient?: OAuthClientConfig;
  inboxPageSize: number;
  whackedLabelName: string;
}

export const DEFAULT_CONFIG: AppConfig = {
  gmailBaseUrl: 'https://gmail.googleapis.com',
  oauthAuthUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  oauthTokenUrl: 'https://oauth2.googleapis.com/token',
  insecureStorage: false,
  headlessAuth: false,
  inboxPageSize: 50,
  whackedLabelName: 'whacked',
};

type Env = Record<string, string | undefined>;

/**
 * Builds the runtime configuration from environment variables.
 *
 * The endpoint, storage and auth overrides exist so the test suites can point the app at a
 * fake Gmail server. They would let whoever controls the environment redirect access tokens,
 * so they are honoured only when `allowTestOverrides` is set (never in a packaged build).
 */
export function loadConfig(env: Env, options: { allowTestOverrides: boolean }): AppConfig {
  const config: AppConfig = { ...DEFAULT_CONFIG };

  const clientId = env.WHACK_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.WHACK_GOOGLE_CLIENT_SECRET?.trim();
  if (clientId && clientSecret) {
    config.envOAuthClient = { clientId, clientSecret };
  }

  if (options.allowTestOverrides) {
    if (env.WHACK_GMAIL_BASE_URL) config.gmailBaseUrl = stripTrailingSlash(env.WHACK_GMAIL_BASE_URL);
    if (env.WHACK_OAUTH_AUTH_URL) config.oauthAuthUrl = env.WHACK_OAUTH_AUTH_URL;
    if (env.WHACK_OAUTH_TOKEN_URL) config.oauthTokenUrl = env.WHACK_OAUTH_TOKEN_URL;
    if (env.WHACK_USER_DATA_DIR) config.userDataDir = env.WHACK_USER_DATA_DIR;
    config.insecureStorage = env.WHACK_INSECURE_STORAGE === '1';
    config.headlessAuth = env.WHACK_HEADLESS_AUTH === '1';
    const pageSize = Number(env.WHACK_INBOX_PAGE_SIZE);
    if (Number.isInteger(pageSize) && pageSize > 0) config.inboxPageSize = pageSize;
  }

  return config;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}
