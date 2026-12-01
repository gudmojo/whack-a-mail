import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../test-support/tmp';
import type { LabelEvent, LabelJob } from '../../shared/types';
import { JobJournal } from './job-journal';
import { LabelService, type WorkerLike } from './label-service';
import type { MainToWorker, WorkerToMain } from './protocol';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const whack = (messageId: string, accountId = ADA): LabelJob => ({ accountId, messageId, action: 'whack' });

/** A worker thread that is really just an event emitter the test can speak through. */
class FakeWorker extends EventEmitter implements WorkerLike {
  readonly posted: MainToWorker[] = [];
  readonly terminate = vi.fn(async () => 0);

  postMessage(message: MainToWorker): void {
    this.posted.push(message);
  }

  /** Simulates the worker posting a message to the main thread. */
  say(message: WorkerToMain): void {
    this.emit('message', message);
  }
}

interface Harness {
  service: LabelService;
  workers: FakeWorker[];
  journalPath: string;
  getAccessToken: ReturnType<typeof vi.fn>;
  events: LabelEvent[];
}

function harness(journalPath = join(tempDir(), 'jobs.json')): Harness {
  const workers: FakeWorker[] = [];
  const getAccessToken = vi.fn(async (accountId: string) => `token-for-${accountId}`);
  const service = new LabelService({
    spawnWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    journal: new JobJournal(journalPath),
    getAccessToken,
    restartDelayMs: 100,
  });
  const events: LabelEvent[] = [];
  service.onEvent((event) => events.push(event));
  return { service, workers, journalPath, getAccessToken, events };
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('LabelService', () => {
  it('journals a job and hands it to the worker without waiting for Gmail', () => {
    const { service, workers, journalPath } = harness();
    service.start();

    service.enqueue(whack('m1'));

    expect(workers[0]?.posted).toEqual([{ type: 'enqueue', job: whack('m1') }]);
    expect(new JobJournal(journalPath).list()).toEqual([whack('m1')]);
    expect(service.pendingMessageIds(ADA)).toEqual(new Set(['m1']));
  });

  it('does not post the same job twice', () => {
    const { service, workers } = harness();
    service.start();
    service.enqueue(whack('m1'));
    service.enqueue(whack('m1'));
    expect(workers[0]?.posted).toHaveLength(1);
  });

  it('strips anything extra from a job before journalling it', () => {
    const { service, journalPath } = harness();
    service.start();
    service.enqueue({ ...whack('m1'), sneaky: true } as LabelJob);
    expect(new JobJournal(journalPath).list()).toEqual([whack('m1')]);
  });

  it('replays jobs left over from the previous run when it starts', () => {
    const journalPath = join(tempDir(), 'jobs.json');
    const before = new JobJournal(journalPath);
    before.add(whack('left-over-1'));
    before.add(whack('left-over-2', BOB));

    const { service, workers } = harness(journalPath);
    service.start();
    expect(workers[0]?.posted).toEqual([
      { type: 'enqueue', job: whack('left-over-1') },
      { type: 'enqueue', job: whack('left-over-2', BOB) },
    ]);
  });

  it('keeps a job journalled while it is retrying and clears it once it is done', () => {
    const { service, workers, events, journalPath } = harness();
    service.start();
    service.enqueue(whack('m1'));

    const retrying: LabelEvent = {
      type: 'retrying',
      job: whack('m1'),
      attempt: 1,
      delayMs: 1000,
      reason: 'offline',
    };
    workers[0]?.say({ type: 'event', event: retrying });
    expect(new JobJournal(journalPath).list()).toEqual([whack('m1')]);

    const done: LabelEvent = { type: 'done', job: whack('m1') };
    workers[0]?.say({ type: 'event', event: done });
    expect(new JobJournal(journalPath).list()).toEqual([]);
    expect(events).toEqual([retrying, done]);
    expect(service.pendingMessageIds(ADA).size).toBe(0);
  });

  it('clears a failed job from the journal and tells listeners', () => {
    const { service, workers, events, journalPath } = harness();
    service.start();
    service.enqueue(whack('m1'));
    workers[0]?.say({ type: 'event', event: { type: 'failed', job: whack('m1'), reason: 'Forbidden' } });
    expect(new JobJournal(journalPath).list()).toEqual([]);
    expect(events).toEqual([{ type: 'failed', job: whack('m1'), reason: 'Forbidden' }]);
  });

  it('stops notifying a listener that unsubscribed', () => {
    const { service, workers } = harness();
    service.start();
    const listener = vi.fn();
    const unsubscribe = service.onEvent(listener);
    unsubscribe();
    workers[0]?.say({ type: 'event', event: { type: 'done', job: whack('m1') } });
    expect(listener).not.toHaveBeenCalled();
  });

  it('counts pending jobs per account', () => {
    const { service } = harness();
    service.start();
    service.enqueue(whack('m1'));
    service.enqueue(whack('m2'));
    service.enqueue({ ...whack('m2'), action: 'star' });
    service.enqueue(whack('b1', BOB));

    expect(service.pendingCounts()).toEqual({ [ADA]: 3, [BOB]: 1 });
    expect(service.pendingMessageIds(ADA)).toEqual(new Set(['m1', 'm2']));
    expect(service.pendingMessageIds('nobody@example.com')).toEqual(new Set());
  });

  it('forgets every job of a removed account, in the journal and in the worker', () => {
    const { service, workers, journalPath } = harness();
    service.start();
    service.enqueue(whack('m1'));
    service.enqueue(whack('b1', BOB));

    service.forgetAccount(ADA);
    expect(new JobJournal(journalPath).list()).toEqual([whack('b1', BOB)]);
    expect(workers[0]?.posted.at(-1)).toEqual({ type: 'forget-account', accountId: ADA });
  });

  describe('access tokens for the worker', () => {
    it('answers a token request with a token from the main thread', async () => {
      const { service, workers, getAccessToken } = harness();
      service.start();
      workers[0]?.say({ type: 'token-request', requestId: 7, accountId: ADA, forceRefresh: true });
      await flush();

      expect(getAccessToken).toHaveBeenCalledWith(ADA, { forceRefresh: true });
      expect(workers[0]?.posted).toEqual([
        { type: 'token-response', requestId: 7, token: `token-for-${ADA}` },
      ]);
    });

    it('passes failures on, saying whether they are worth retrying', async () => {
      const { service, workers, getAccessToken } = harness();
      service.start();
      getAccessToken
        .mockRejectedValueOnce(Object.assign(new Error('offline'), { retryable: true }))
        .mockRejectedValueOnce(new Error('Sign in again.'));

      workers[0]?.say({ type: 'token-request', requestId: 1, accountId: ADA, forceRefresh: false });
      workers[0]?.say({ type: 'token-request', requestId: 2, accountId: ADA, forceRefresh: false });
      await flush();

      expect(workers[0]?.posted).toEqual([
        { type: 'token-response', requestId: 1, error: { message: 'offline', retryable: true } },
        { type: 'token-response', requestId: 2, error: { message: 'Sign in again.', retryable: false } },
      ]);
    });
  });

  describe('worker crashes', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('starts a new worker and replays the unfinished jobs', () => {
      const { service, workers } = harness();
      service.start();
      service.enqueue(whack('m1'));
      service.enqueue(whack('m2'));
      workers[0]?.say({ type: 'event', event: { type: 'done', job: whack('m1') } });

      workers[0]?.emit('error', new Error('boom'));
      workers[0]?.emit('exit', 1); // error is followed by exit; must not spawn twice
      expect(workers).toHaveLength(1);

      vi.advanceTimersByTime(100);
      expect(workers).toHaveLength(2);
      expect(workers[1]?.posted).toEqual([{ type: 'enqueue', job: whack('m2') }]);
    });

    it('still accepts jobs while the worker is down; they go out with the replay', () => {
      const { service, workers } = harness();
      service.start();
      workers[0]?.emit('exit', 1);

      service.enqueue(whack('queued-while-down'));
      vi.advanceTimersByTime(100);
      expect(workers[1]?.posted).toEqual([{ type: 'enqueue', job: whack('queued-while-down') }]);
    });

    it('backs off when the worker keeps crashing', () => {
      const { service, workers } = harness();
      service.start();
      workers[0]?.emit('exit', 1);
      vi.advanceTimersByTime(100);
      workers[1]?.emit('exit', 1);
      vi.advanceTimersByTime(100);
      expect(workers).toHaveLength(2); // second restart waits 200 ms
      vi.advanceTimersByTime(100);
      expect(workers).toHaveLength(3);
    });

    it('ignores messages from a worker that has been replaced', () => {
      const { service, workers, events } = harness();
      service.start();
      service.enqueue(whack('m1'));
      const old = workers[0] as FakeWorker;
      old.emit('exit', 1);
      vi.advanceTimersByTime(100);

      old.say({ type: 'event', event: { type: 'done', job: whack('m1') } });
      expect(events).toEqual([]);
      expect(service.pendingMessageIds(ADA)).toEqual(new Set(['m1']));
    });
  });

  it('shuts the worker down on stop and does not restart it', async () => {
    vi.useFakeTimers();
    try {
      const { service, workers } = harness();
      service.start();
      const worker = workers[0] as FakeWorker;

      await service.stop();
      expect(worker.posted).toEqual([{ type: 'shutdown' }]);
      expect(worker.terminate).toHaveBeenCalledTimes(1);

      worker.emit('exit', 0);
      vi.advanceTimersByTime(60_000);
      expect(workers).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
