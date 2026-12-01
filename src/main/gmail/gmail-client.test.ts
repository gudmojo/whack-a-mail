import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGmailServer } from '../../../test-support/fake-gmail-server';
import { GmailClient, GmailError, GmailNetworkError } from './gmail-client';

const EMAIL = 'ada@example.com';

let server: FakeGmailServer;

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(EMAIL);
});

afterEach(async () => {
  await server.close();
});

function clientFor(email = EMAIL, fetchImpl: typeof fetch = fetch): GmailClient {
  const token = server.accessTokenFor(email);
  return new GmailClient({ baseUrl: server.url, fetch: fetchImpl, getAccessToken: async () => token });
}

describe('GmailClient', () => {
  it('reads the profile of the signed-in mailbox', async () => {
    expect(await clientFor().getProfile()).toMatchObject({ emailAddress: EMAIL });
  });

  it('lists message ids filtered by label and query, page by page', async () => {
    const newest = server.addMessage(EMAIL, { date: 3_000 });
    const starred = server.addMessage(EMAIL, { date: 2_000, labelIds: ['INBOX', 'STARRED'] });
    const older = server.addMessage(EMAIL, { date: 1_000 });
    server.addMessage(EMAIL, { date: 4_000, labelIds: ['SENT'] });
    const client = clientFor();

    const all = await client.listMessageIds({ labelIds: ['INBOX'] });
    expect(all).toEqual({ ids: [newest.id, starred.id, older.id], nextPageToken: undefined });

    const unstarred = await client.listMessageIds({ labelIds: ['INBOX'], q: '-is:starred' });
    expect(unstarred.ids).toEqual([newest.id, older.id]);

    const first = await client.listMessageIds({ labelIds: ['INBOX'], maxResults: 2 });
    expect(first.ids).toEqual([newest.id, starred.id]);
    expect(first.nextPageToken).toBeTruthy();
    const second = await client.listMessageIds({
      labelIds: ['INBOX'],
      maxResults: 2,
      pageToken: first.nextPageToken,
    });
    expect(second).toEqual({ ids: [older.id], nextPageToken: undefined });
  });

  it('returns an empty list for an empty mailbox', async () => {
    expect(await clientFor().listMessageIds({ labelIds: ['INBOX'] })).toEqual({ ids: [] });
  });

  it('fetches message metadata without the body', async () => {
    const message = server.addMessage(EMAIL, {
      from: 'Bob <bob@example.com>',
      subject: 'Hello',
      snippet: 'Hi there',
      date: 1_700_000_000_000,
    });
    const metadata = await clientFor().getMessageMetadata(message.id);
    expect(metadata).toMatchObject({
      id: message.id,
      snippet: 'Hi there',
      internalDate: '1700000000000',
      labelIds: ['INBOX', 'UNREAD'],
    });
    expect(metadata.payload?.headers).toContainEqual({ name: 'Subject', value: 'Hello' });

    const [request] = server.requestsMatching({ path: /\/messages\/[^/]+$/ });
    expect(request?.query.get('format')).toBe('metadata');
    expect(request?.query.getAll('metadataHeaders')).toEqual(['From', 'Subject']);
  });

  it('adds and removes labels on a message', async () => {
    const message = server.addMessage(EMAIL);
    await clientFor().modifyMessage(message.id, { addLabelIds: ['STARRED'], removeLabelIds: ['INBOX'] });
    expect(server.labelNames(EMAIL, message.id)).toEqual(['STARRED', 'UNREAD']);
  });

  it('keeps accounts apart: a token only reaches its own mailbox', async () => {
    server.addAccount('bob@example.com');
    const bobs = server.addMessage('bob@example.com');
    await expect(clientFor(EMAIL).getMessageMetadata(bobs.id)).rejects.toMatchObject({ status: 404 });
    expect(await clientFor('bob@example.com').getMessageMetadata(bobs.id)).toMatchObject({ id: bobs.id });
  });

  describe('ensureLabel', () => {
    it('creates the label when it does not exist yet', async () => {
      const id = await clientFor().ensureLabel('whacked');
      expect(id).toBe(server.labelId(EMAIL, 'whacked'));
      const [create] = server.requestsMatching({ method: 'POST', path: /\/labels$/ });
      expect(create?.body).toMatchObject({ name: 'whacked', labelListVisibility: 'labelShow' });
    });

    it('reuses an existing label, matching the name case-insensitively', async () => {
      const existing = server.addLabel(EMAIL, 'Whacked');
      expect(await clientFor().ensureLabel('whacked')).toBe(existing);
      expect(server.requestsMatching({ method: 'POST', path: /\/labels$/ })).toHaveLength(0);
    });

    it('copes with another client creating the label at the same moment', async () => {
      // Sneak the label in just before our create request reaches the server → 409 Conflict.
      let racedId: string | undefined;
      const racingFetch: typeof fetch = async (input, init) => {
        if (init?.method === 'POST' && String(input).endsWith('/labels') && !racedId) {
          racedId = server.addLabel(EMAIL, 'whacked');
        }
        return fetch(input, init);
      };
      expect(await clientFor(EMAIL, racingFetch).ensureLabel('whacked')).toBe(racedId);
    });
  });

  describe('expired access tokens', () => {
    it('retries once with a refreshed token after a 401', async () => {
      const stale = 'stale-token';
      const getAccessToken = vi.fn(async (options?: { forceRefresh?: boolean }) =>
        options?.forceRefresh ? server.accessTokenFor(EMAIL) : stale,
      );
      const client = new GmailClient({ baseUrl: server.url, fetch, getAccessToken });

      expect(await client.getProfile()).toMatchObject({ emailAddress: EMAIL });
      expect(getAccessToken.mock.calls.map(([options]) => options?.forceRefresh)).toEqual([false, true]);
    });

    it('gives up with a 401 when the refreshed token is rejected too', async () => {
      const client = new GmailClient({ baseUrl: server.url, fetch, getAccessToken: async () => 'bad' });
      await expect(client.getProfile()).rejects.toMatchObject({ status: 401, retryable: false });
      expect(server.requests).toHaveLength(2);
    });
  });

  describe('errors', () => {
    it.each([
      { status: 400, reason: 'invalidArgument', retryable: false },
      { status: 403, reason: 'insufficientPermissions', retryable: false },
      { status: 403, reason: 'rateLimitExceeded', retryable: true },
      { status: 403, reason: 'userRateLimitExceeded', retryable: true },
      { status: 404, reason: 'notFound', retryable: false },
      { status: 429, reason: 'rateLimitExceeded', retryable: true },
      { status: 500, reason: 'backendError', retryable: true },
      { status: 503, reason: 'backendError', retryable: true },
    ])('maps HTTP $status ($reason) to retryable=$retryable', async ({ status, reason, retryable }) => {
      server.failNext({ path: /\/profile$/ }, { status, reason, message: 'Nope' });
      const failure = await clientFor()
        .getProfile()
        .catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(GmailError);
      expect(failure).toMatchObject({ status, reason, retryable, message: 'Nope' });
    });

    it('survives an error response that is not JSON', async () => {
      const htmlError = (async () =>
        new Response('<html>Bad Gateway</html>', { status: 502 })) as typeof fetch;
      await expect(clientFor(EMAIL, htmlError).getProfile()).rejects.toMatchObject({
        status: 502,
        retryable: true,
      });
    });

    it('reports an unreachable server as a retryable network error', async () => {
      server.failNext({ path: /\/profile$/ }, 'drop');
      const failure = await clientFor()
        .getProfile()
        .catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(GmailNetworkError);
      expect(failure).toMatchObject({ retryable: true });
    });
  });
});
