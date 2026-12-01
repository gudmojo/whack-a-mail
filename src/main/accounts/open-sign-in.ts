export interface SignInOpenerOptions {
  /** The configured Google authorization endpoint. */
  authUrl: string;
  /** Test only: complete the redirect in-process instead of opening a browser. */
  headless: boolean;
  /** Opens a URL in the system browser (Electron's `shell.openExternal`). */
  openExternal(url: string): Promise<unknown>;
  fetch: typeof fetch;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Builds the function that shows Google's consent page for a sign-in attempt.
 *
 * It refuses any URL that is not the configured authorization endpoint (same origin and path),
 * so nothing else can ever be handed to the system browser. The headless mode used by the
 * automated tests fetches the URL itself and follows the redirect back to the app; that is
 * only allowed when the endpoint is a loopback address, i.e. a local fake server.
 */
export function createSignInOpener(options: SignInOpenerOptions): (url: string) => Promise<void> {
  const expected = new URL(options.authUrl);

  return async (url) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Error('Refusing to open an invalid sign-in URL.');
    }
    if (target.origin !== expected.origin || target.pathname !== expected.pathname) {
      throw new Error('Refusing to open an unexpected sign-in URL.');
    }

    if (options.headless) {
      if (!LOOPBACK_HOSTS.has(target.hostname)) {
        throw new Error('Headless sign-in is only available against a local test server.');
      }
      await options.fetch(target);
      return;
    }

    await options.openExternal(target.toString());
  };
}
