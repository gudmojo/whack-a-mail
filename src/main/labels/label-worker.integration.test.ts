/**
 * Runs the label worker as a real `worker_threads` thread — the same entry file the app ships —
 * behind the real LabelService, against the fake Gmail server over HTTP.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeGmailServer } from '../../../test-support/fake-gmail-server';
import { tempDir, waitFor } from '../../../test-support/tmp';
import type { LabelEvent, LabelJob } from '../../shared/types';
import { JobJournal } from './job-journal';
import { LabelService } from './label-service';
import type { WorkerInit } from './protocol';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';

let bundleDir: string;
let workerFile: string;

beforeAll(async () => {
  // Bundle the worker entry the way the app build does, into a throwaway directory.
  bundleDir = mkdtempSync(join(tmpdir(), 'whack-worker-bundle-'));
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      ssr: resolve('src/main/labels/label-worker.ts'),
      outDir: bundleDir,
      emptyOutDir: true,
      rolldownOptions: { output: { format: 'es', entryFileNames: 'label-worker.mjs' } },
    },
  });
  workerFile = join(bundleDir, 'label-worker.mjs');
}, 60_000);

afterAll(() => {
  rmSync(bundleDir, { recursive: true, force: true });
});

let server: FakeGmailServer;
let service: LabelService | undefined;

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(ADA);
  server.addAccount(BOB);
});

afterEach(async () => {
  await service?.stop();
  service = undefined;
  await server.close();
});

function startService(journalPath = join(tempDir(), 'jobs.json')): {
  events: LabelEvent[];
  journalPath: string;
} {
  const init: WorkerInit = {
    gmailBaseUrl: server.url,
    whackedLabelName: 'whacked',
    baseDelayMs: 20,
    maxDelayMs: 100,
  };
  service = new LabelService({
    spawnWorker: () => new Worker(workerFile, { workerData: init }),
    journal: new JobJournal(journalPath),
    getAccessToken: async (accountId) => server.accessTokenFor(accountId),
  });
  const events: LabelEvent[] = [];
  service.onEvent((event) => events.push(event));
  service.start();
  return { events, journalPath };
}

const done = (events: LabelEvent[]): LabelEvent[] => events.filter((event) => event.type === 'done');

describe('label worker thread', () => {
  it('applies whacks and stars in the background, per account', async () => {
    const adaMail = [server.addMessage(ADA), server.addMessage(ADA), server.addMessage(ADA)];
    const bobMail = server.addMessage(BOB);
    const { events, journalPath } = startService();

    const jobs: LabelJob[] = [
      { accountId: ADA, messageId: adaMail[0]!.id, action: 'whack' },
      { accountId: ADA, messageId: adaMail[1]!.id, action: 'whack' },
      { accountId: ADA, messageId: adaMail[2]!.id, action: 'star' },
      { accountId: BOB, messageId: bobMail.id, action: 'whack' },
    ];
    for (const job of jobs) service!.enqueue(job);

    // enqueue() returned without waiting: nothing has reached Gmail yet, but it is all journalled.
    expect(server.requests).toHaveLength(0);
    expect(new JobJournal(journalPath).list()).toHaveLength(4);

    await waitFor(() => done(events).length === 4);

    expect(server.labelNames(ADA, adaMail[0]!.id)).toEqual(['UNREAD', 'whacked']);
    expect(server.labelNames(ADA, adaMail[1]!.id)).toEqual(['UNREAD', 'whacked']);
    expect(server.labelNames(ADA, adaMail[2]!.id)).toEqual(['INBOX', 'STARRED', 'UNREAD']);
    expect(server.labelNames(BOB, bobMail.id)).toEqual(['UNREAD', 'whacked']);

    // One "whacked" label per mailbox, created on first use.
    expect(server.requestsMatching({ method: 'POST', path: /\/labels$/ })).toHaveLength(2);
    expect(new JobJournal(journalPath).list()).toEqual([]);
  });

  it('retries through an outage and finishes once Gmail is back', async () => {
    const message = server.addMessage(ADA);
    server.failNext({ path: /\/modify$/ }, { status: 503 }, 3);
    const { events } = startService();

    service!.enqueue({ accountId: ADA, messageId: message.id, action: 'whack' });
    await waitFor(() => done(events).length === 1);

    expect(events.filter((event) => event.type === 'retrying')).toHaveLength(3);
    expect(server.labelNames(ADA, message.id)).toEqual(['UNREAD', 'whacked']);
  });

  it('reports a rejected job as failed and leaves the email in the inbox', async () => {
    const message = server.addMessage(ADA);
    server.failNext({ path: /\/modify$/ }, { status: 403, reason: 'forbidden', message: 'Nope' });
    const { events, journalPath } = startService();

    service!.enqueue({ accountId: ADA, messageId: message.id, action: 'whack' });
    await waitFor(() => events.some((event) => event.type === 'failed'));

    expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'Nope' });
    expect(server.labelNames(ADA, message.id)).toContain('INBOX');
    expect(new JobJournal(journalPath).list()).toEqual([]);
  });

  it('finishes jobs that were journalled by a previous run', async () => {
    const message = server.addMessage(ADA);
    const journalPath = join(tempDir(), 'jobs.json');
    new JobJournal(journalPath).add({ accountId: ADA, messageId: message.id, action: 'whack' });

    const { events } = startService(journalPath);
    await waitFor(() => done(events).length === 1);
    expect(server.labelNames(ADA, message.id)).toEqual(['UNREAD', 'whacked']);
  });

  it('survives the worker thread dying mid-queue', async () => {
    const message = server.addMessage(ADA);
    server.failNext({ path: /\/modify$/ }, { status: 503 }, 1000); // keep the job pending
    const init: WorkerInit = {
      gmailBaseUrl: server.url,
      whackedLabelName: 'whacked',
      baseDelayMs: 20,
      maxDelayMs: 50,
    };
    const workers: Worker[] = [];
    service = new LabelService({
      spawnWorker: () => {
        const worker = new Worker(workerFile, { workerData: init });
        workers.push(worker);
        return worker;
      },
      journal: new JobJournal(join(tempDir(), 'jobs.json')),
      getAccessToken: async (accountId) => server.accessTokenFor(accountId),
      restartDelayMs: 10,
    });
    const events: LabelEvent[] = [];
    service.onEvent((event) => events.push(event));
    service.start();

    service.enqueue({ accountId: ADA, messageId: message.id, action: 'whack' });
    await waitFor(() => events.some((event) => event.type === 'retrying'));

    // Kill the thread out from under the service, then let Gmail recover.
    await workers[0]!.terminate();
    server.clearFaults();

    await waitFor(() => done(events).length === 1, 5_000);
    expect(workers.length).toBeGreaterThanOrEqual(2);
    expect(server.labelNames(ADA, message.id)).toEqual(['UNREAD', 'whacked']);
  });
});
