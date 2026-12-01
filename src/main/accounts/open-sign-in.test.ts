import { describe, expect, it, vi } from 'vitest';
import { createSignInOpener, type SignInOpenerOptions } from './open-sign-in';

const GOOGLE = 'https://accounts.google.com/o/oauth2/v2/auth';

function setup(overrides: Partial<SignInOpenerOptions> = {}) {
  const openExternal = vi.fn(async () => {});
  const fetchStub = vi.fn(async (_input: URL | string) => new Response('ok'));
  const open = createSignInOpener({
    authUrl: GOOGLE,
    headless: false,
    openExternal,
    fetch: fetchStub as unknown as typeof fetch,
    ...overrides,
  });
  return { open, openExternal, fetchStub };
}

describe('createSignInOpener', () => {
  it('opens the consent page in the system browser', async () => {
    const { open, openExternal, fetchStub } = setup();
    await open(`${GOOGLE}?client_id=abc&state=xyz`);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${GOOGLE}?client_id=abc&state=xyz`);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it.each([
    ['another host', 'https://evil.example/o/oauth2/v2/auth?client_id=abc'],
    ['a look-alike host', 'https://accounts.google.com.evil.example/o/oauth2/v2/auth'],
    ['another path on the right host', 'https://accounts.google.com/o/oauth2/v2/auth/../../evil'],
    ['a path that only shares the prefix', 'https://accounts.google.com/o/oauth2/v2/authorize-evil'],
    ['plain http', 'http://accounts.google.com/o/oauth2/v2/auth'],
    ['a local file', 'file:///etc/passwd'],
    ['a custom scheme', 'javascript:alert(1)'],
    ['something that is not a URL', 'not a url'],
  ])('refuses %s', async (_label, url) => {
    const { open, openExternal, fetchStub } = setup();
    await expect(open(url)).rejects.toThrow(/Refusing to open/);
    expect(openExternal).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  describe('headless mode (tests only)', () => {
    const LOCAL = 'http://127.0.0.1:4010/o/oauth2/v2/auth';

    it('fetches a loopback endpoint itself instead of opening a browser', async () => {
      const { open, openExternal, fetchStub } = setup({ authUrl: LOCAL, headless: true });
      await open(`${LOCAL}?state=xyz`);
      expect(openExternal).not.toHaveBeenCalled();
      expect(String(fetchStub.mock.calls[0]?.[0])).toBe(`${LOCAL}?state=xyz`);
    });

    it('never fetches a non-local endpoint, even when asked to run headless', async () => {
      const { open, openExternal, fetchStub } = setup({ authUrl: GOOGLE, headless: true });
      await expect(open(`${GOOGLE}?state=xyz`)).rejects.toThrow(/local test server/);
      expect(fetchStub).not.toHaveBeenCalled();
      expect(openExternal).not.toHaveBeenCalled();
    });

    it('still refuses URLs that are not the configured endpoint', async () => {
      const { open, fetchStub } = setup({ authUrl: LOCAL, headless: true });
      await expect(open('http://127.0.0.1:4010/admin')).rejects.toThrow(/Refusing to open/);
      await expect(open('http://127.0.0.1:9999/o/oauth2/v2/auth')).rejects.toThrow(/Refusing to open/);
      expect(fetchStub).not.toHaveBeenCalled();
    });
  });
});
