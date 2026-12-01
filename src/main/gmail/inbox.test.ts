import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGmailServer } from '../../../test-support/fake-gmail-server';
import { mapWithConcurrency } from '../util/concurrency';
import { GmailClient } from './gmail-client';
import { fetchInbox } from './inbox';

const EMAIL = 'ada@example.com';

let server: FakeGmailServer;
let client: GmailClient;

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(EMAIL);
  const token = server.accessTokenFor(EMAIL);
  client = new GmailClient({ baseUrl: server.url, fetch, getAccessToken: async () => token });
});

afterEach(async () => {
  await server.close();
});

describe('fetchInbox', () => {
  it('returns inbox emails newest first with sender, subject, preview and time', async () => {
    server.addMessage(EMAIL, { id: 'old', date: 1_000, subject: 'Old', labelIds: ['INBOX'] });
    server.addMessage(EMAIL, {
      id: 'new',
      date: 2_000,
      from: 'Jane Doe <jane@example.com>',
      subject: 'New',
      snippet: "What's up",
    });

    const page = await fetchInbox(client, { pageSize: 10 });
    expect(page.hasMore).toBe(false);
    expect(page.emails.map((email) => email.id)).toEqual(['new', 'old']);
    expect(page.emails[0]).toEqual({
      id: 'new',
      threadId: 'thread-new',
      from: { name: 'Jane Doe', email: 'jane@example.com' },
      subject: 'New',
      snippet: "What's up",
      receivedAt: 2_000,
      unread: true,
    });
    expect(page.emails[1]?.unread).toBe(false);
  });

  it('leaves out starred emails and anything outside the inbox', async () => {
    server.addMessage(EMAIL, { id: 'plain' });
    server.addMessage(EMAIL, { id: 'starred', labelIds: ['INBOX', 'STARRED'] });
    server.addMessage(EMAIL, { id: 'archived', labelIds: [] });

    const page = await fetchInbox(client, { pageSize: 10 });
    expect(page.emails.map((email) => email.id)).toEqual(['plain']);

    const [list] = server.requestsMatching({ path: /\/messages$/ });
    expect(list?.query.getAll('labelIds')).toEqual(['INBOX']);
    expect(list?.query.get('q')).toBe('-is:starred');
  });

  it('hides emails whose label job is still pending', async () => {
    server.addMessage(EMAIL, { id: 'a', date: 3 });
    server.addMessage(EMAIL, { id: 'whacked-but-not-yet-sent', date: 2 });
    server.addMessage(EMAIL, { id: 'c', date: 1 });

    const page = await fetchInbox(client, {
      pageSize: 10,
      hiddenIds: new Set(['whacked-but-not-yet-sent']),
    });
    expect(page.emails.map((email) => email.id)).toEqual(['a', 'c']);
    // It was never even fetched.
    expect(server.requestsMatching({ path: /whacked-but-not-yet-sent/ })).toHaveLength(0);
  });

  it('reports when Gmail has more than one page', async () => {
    for (let i = 0; i < 5; i++) server.addMessage(EMAIL, { id: `m${i}`, date: 100 - i });
    const page = await fetchInbox(client, { pageSize: 3 });
    expect(page.emails.map((email) => email.id)).toEqual(['m0', 'm1', 'm2']);
    expect(page.hasMore).toBe(true);
  });

  it('keeps paging when pending jobs hide most of the first page', async () => {
    for (let i = 0; i < 6; i++) server.addMessage(EMAIL, { id: `m${i}`, date: 100 - i });
    const page = await fetchInbox(client, { pageSize: 3, hiddenIds: new Set(['m0', 'm1', 'm2']) });
    expect(page.emails.map((email) => email.id)).toEqual(['m3', 'm4', 'm5']);
    expect(page.hasMore).toBe(false);
  });

  it('skips a message that vanished between listing and fetching', async () => {
    server.addMessage(EMAIL, { id: 'stays' });
    server.addMessage(EMAIL, { id: 'gone' });
    server.failNext({ path: /\/messages\/gone$/ }, { status: 404, reason: 'notFound' });
    const page = await fetchInbox(client, { pageSize: 10 });
    expect(page.emails.map((email) => email.id)).toEqual(['stays']);
  });

  it('trusts a message’s own labels over a stale listing', async () => {
    server.addMessage(EMAIL, { id: 'just-whacked' });
    // The listing still includes it, but by the time it is fetched it has left the inbox.
    const racing = {
      listMessageIds: client.listMessageIds.bind(client),
      getMessageMetadata: async (id: string) => {
        const message = await client.getMessageMetadata(id);
        return { ...message, labelIds: ['whacked'] };
      },
    };
    expect((await fetchInbox(racing, { pageSize: 10 })).emails).toEqual([]);
  });

  it('fails as a whole when a message cannot be loaded for another reason', async () => {
    server.addMessage(EMAIL, { id: 'boom' });
    server.failNext({ path: /\/messages\/boom$/ }, { status: 500 });
    await expect(fetchInbox(client, { pageSize: 10 })).rejects.toMatchObject({ status: 500 });
  });
});

describe('mapWithConcurrency', () => {
  it('keeps results in input order and never exceeds the limit', async () => {
    let running = 0;
    let peak = 0;
    const results = await mapWithConcurrency([30, 5, 20, 1, 10], 2, async (ms, index) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running--;
      return `${index}:${ms}`;
    });
    expect(results).toEqual(['0:30', '1:5', '2:20', '3:1', '4:10']);
    expect(peak).toBe(2);
  });

  it('handles an empty list', async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
  });
});
