import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabelEvent, LabelJob } from '../../shared/types';
import { GmailError, GmailNetworkError } from '../gmail/gmail-client';
import { LabelProcessor, type LabelGmailApi, type LabelProcessorOptions } from './label-processor';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';

const whack = (messageId: string, accountId = ADA): LabelJob => ({ accountId, messageId, action: 'whack' });
const star = (messageId: string, accountId = ADA): LabelJob => ({ accountId, messageId, action: 'star' });

/** A promise that the test settles by hand. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Harness {
  processor: LabelProcessor;
  events: LabelEvent[];
  gmail: Record<string, { ensureLabel: ReturnType<typeof vi.fn>; modifyMessage: ReturnType<typeof vi.fn> }>;
}

function harness(options: Partial<LabelProcessorOptions> = {}): Harness {
  const events: LabelEvent[] = [];
  const gmail: Harness['gmail'] = {};
  const gmailFor = (accountId: string): LabelGmailApi => {
    gmail[accountId] ??= {
      ensureLabel: vi.fn(async () => `Label_whacked_${accountId}`),
      modifyMessage: vi.fn(async () => {}),
    };
    return gmail[accountId] as unknown as LabelGmailApi;
  };
  const processor = new LabelProcessor({
    gmailFor,
    emit: (event) => events.push(event),
    jitter: () => 0,
    baseDelayMs: 1_000,
    maxDelayMs: 8_000,
    ...options,
  });
  // Make sure both accounts' fakes exist before a test customises them.
  gmailFor(ADA);
  gmailFor(BOB);
  return { processor, events, gmail };
}

/** Lets every already-resolved promise run its continuations. */
const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0).then(() => {});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LabelProcessor', () => {
  describe('what a job does in Gmail', () => {
    it('whack removes INBOX and adds the "whacked" label', async () => {
      const { processor, events, gmail } = harness();
      processor.enqueue(whack('m1'));
      await settle();

      expect(gmail[ADA]?.ensureLabel).toHaveBeenCalledWith('whacked');
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledWith('m1', {
        addLabelIds: [`Label_whacked_${ADA}`],
        removeLabelIds: ['INBOX'],
      });
      expect(events).toEqual([{ type: 'done', job: whack('m1') }]);
      expect(processor.pendingCount).toBe(0);
    });

    it('star adds STARRED and leaves the inbox label alone', async () => {
      const { processor, events, gmail } = harness();
      processor.enqueue(star('m1'));
      await settle();

      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledWith('m1', { addLabelIds: ['STARRED'] });
      expect(gmail[ADA]?.ensureLabel).not.toHaveBeenCalled();
      expect(events).toEqual([{ type: 'done', job: star('m1') }]);
    });

    it('uses a custom label name when configured', async () => {
      const { processor, gmail } = harness({ whackedLabelName: 'Smashed' });
      processor.enqueue(whack('m1'));
      await settle();
      expect(gmail[ADA]?.ensureLabel).toHaveBeenCalledWith('Smashed');
    });

    it('looks the "whacked" label up once per account, not once per email', async () => {
      const { processor, events, gmail } = harness();
      for (const id of ['m1', 'm2', 'm3']) processor.enqueue(whack(id));
      processor.enqueue(whack('b1', BOB));
      await settle();

      expect(events).toHaveLength(4);
      expect(gmail[ADA]?.ensureLabel).toHaveBeenCalledTimes(1);
      expect(gmail[BOB]?.ensureLabel).toHaveBeenCalledTimes(1);
      expect(gmail[BOB]?.modifyMessage).toHaveBeenCalledWith('b1', {
        addLabelIds: [`Label_whacked_${BOB}`],
        removeLabelIds: ['INBOX'],
      });
    });
  });

  describe('queueing', () => {
    it('ignores a job that is already pending', async () => {
      const { processor, events, gmail } = harness();
      processor.enqueue(whack('m1'));
      processor.enqueue(whack('m1'));
      expect(processor.pendingCount).toBe(1);
      await settle();
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(1);
    });

    it('treats whack and star of the same email as separate jobs', async () => {
      const { processor, events } = harness();
      processor.enqueue(star('m1'));
      processor.enqueue(whack('m1'));
      await settle();
      expect(events.map((event) => event.job.action).sort()).toEqual(['star', 'whack']);
    });

    it('accepts the same job again once the first run has finished', async () => {
      const { processor, gmail } = harness();
      processor.enqueue(star('m1'));
      await settle();
      processor.enqueue(star('m1'));
      await settle();
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(2);
    });

    it('never runs more jobs at once than the concurrency limit', async () => {
      const { processor, events, gmail } = harness({ concurrency: 2 });
      const gates = [deferred(), deferred(), deferred()];
      let call = 0;
      gmail[ADA]?.modifyMessage.mockImplementation(
        () => (gates[call++] as ReturnType<typeof deferred>).promise,
      );

      for (const id of ['m1', 'm2', 'm3']) processor.enqueue(star(id));
      await settle();
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(2);

      gates[0]?.resolve();
      await settle();
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(3);
      expect(events).toEqual([{ type: 'done', job: star('m1') }]);

      gates[1]?.resolve();
      gates[2]?.resolve();
      await settle();
      expect(events).toHaveLength(3);
      expect(processor.pendingCount).toBe(0);
    });
  });

  describe('temporary failures', () => {
    it('retries with exponential backoff until Gmail accepts the change', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage
        .mockRejectedValueOnce(new GmailNetworkError('offline'))
        .mockRejectedValueOnce(new GmailError(503, 'Backend error'))
        .mockRejectedValueOnce(new GmailError(429, 'Slow down'))
        .mockResolvedValueOnce(undefined);

      processor.enqueue(star('m1'));
      await settle();
      expect(events).toEqual([
        { type: 'retrying', job: star('m1'), attempt: 1, delayMs: 1_000, reason: 'offline' },
      ]);
      expect(processor.pendingCount).toBe(1);

      await vi.advanceTimersByTimeAsync(999);
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(2);
      expect(events[1]).toMatchObject({ type: 'retrying', attempt: 2, delayMs: 2_000 });

      await vi.advanceTimersByTimeAsync(2_000);
      expect(events[2]).toMatchObject({ type: 'retrying', attempt: 3, delayMs: 4_000, reason: 'Slow down' });

      await vi.advanceTimersByTimeAsync(4_000);
      expect(events[3]).toEqual({ type: 'done', job: star('m1') });
      expect(processor.pendingCount).toBe(0);
    });

    it('caps the backoff and never gives up while the failure is temporary', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage.mockRejectedValue(new GmailNetworkError('offline'));

      processor.enqueue(star('m1'));
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      const delays = events.map((event) => (event.type === 'retrying' ? event.delayMs : -1));
      expect(delays.slice(0, 5)).toEqual([1_000, 2_000, 4_000, 8_000, 8_000]);
      expect(events.every((event) => event.type === 'retrying')).toBe(true);
      expect(events.length).toBeGreaterThan(50);
      expect(processor.pendingCount).toBe(1);
    });

    it('adds jitter on top of the backoff', async () => {
      const { processor, events, gmail } = harness({ jitter: () => 1 });
      gmail[ADA]?.modifyMessage.mockRejectedValueOnce(new GmailNetworkError('offline'));
      processor.enqueue(star('m1'));
      await settle();
      expect(events[0]).toMatchObject({ delayMs: 1_200 });
    });

    it('does not let a retrying job block the others', async () => {
      const { processor, events, gmail } = harness({ concurrency: 1 });
      gmail[ADA]?.modifyMessage.mockRejectedValueOnce(new GmailNetworkError('offline'));
      processor.enqueue(star('m1'));
      processor.enqueue(star('m2'));
      await settle();
      expect(events.map((event) => `${event.type}:${event.job.messageId}`)).toEqual([
        'retrying:m1',
        'done:m2',
      ]);
    });

    it('does not cache a failed label lookup', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.ensureLabel.mockRejectedValueOnce(new GmailNetworkError('offline'));
      processor.enqueue(whack('m1'));
      await settle();
      expect(events[0]).toMatchObject({ type: 'retrying' });

      await vi.advanceTimersByTimeAsync(1_000);
      expect(gmail[ADA]?.ensureLabel).toHaveBeenCalledTimes(2);
      expect(events[1]).toEqual({ type: 'done', job: whack('m1') });
    });
  });

  describe('permanent failures', () => {
    it('reports a job Gmail rejects outright as failed, with the reason', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage.mockRejectedValue(new GmailError(403, 'Insufficient Permission'));
      processor.enqueue(star('m1'));
      await settle();
      expect(events).toEqual([{ type: 'failed', job: star('m1'), reason: 'Insufficient Permission' }]);
      expect(processor.pendingCount).toBe(0);
    });

    it('fails a job when the account needs to sign in again', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage.mockRejectedValue(
        Object.assign(new Error('Sign in again.'), { retryable: false }),
      );
      processor.enqueue(whack('m1'));
      await settle();
      expect(events).toEqual([{ type: 'failed', job: whack('m1'), reason: 'Sign in again.' }]);
    });

    it('counts a message that no longer exists as done: there is nothing left to label', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage.mockRejectedValue(new GmailError(404, 'Not found'));
      processor.enqueue(whack('m1'));
      await settle();
      expect(events).toEqual([{ type: 'done', job: whack('m1') }]);
    });
  });

  describe('a stale "whacked" label id', () => {
    it('re-creates the label and retries once when Gmail says the label is invalid', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.ensureLabel.mockResolvedValueOnce('Label_deleted').mockResolvedValueOnce('Label_new');
      gmail[ADA]?.modifyMessage
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new GmailError(400, 'Invalid label: Label_deleted'))
        .mockResolvedValueOnce(undefined);

      processor.enqueue(whack('m1'));
      await settle();
      // …the user deletes the label in Gmail, then whacks again.
      processor.enqueue(whack('m2'));
      await settle();

      expect(gmail[ADA]?.ensureLabel).toHaveBeenCalledTimes(2);
      expect(gmail[ADA]?.modifyMessage).toHaveBeenLastCalledWith('m2', {
        addLabelIds: ['Label_new'],
        removeLabelIds: ['INBOX'],
      });
      expect(events).toEqual([
        { type: 'done', job: whack('m1') },
        { type: 'done', job: whack('m2') },
      ]);
    });

    it('fails if the request is still invalid after refreshing the label', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage.mockRejectedValue(new GmailError(400, 'Invalid label'));
      processor.enqueue(whack('m1'));
      await settle();
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(2);
      expect(events).toEqual([{ type: 'failed', job: whack('m1'), reason: 'Invalid label' }]);
    });

    it('does not apply to star, which uses no custom label', async () => {
      const { processor, events, gmail } = harness();
      gmail[ADA]?.modifyMessage.mockRejectedValue(new GmailError(400, 'Bad request'));
      processor.enqueue(star('m1'));
      await settle();
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(1);
      expect(events).toEqual([{ type: 'failed', job: star('m1'), reason: 'Bad request' }]);
    });
  });

  describe('removing an account', () => {
    it('drops its queued and retrying jobs without touching other accounts', async () => {
      const { processor, events, gmail } = harness({ concurrency: 1 });
      gmail[ADA]?.modifyMessage.mockRejectedValue(new GmailNetworkError('offline'));
      processor.enqueue(star('a1'));
      await settle(); // a1 is now waiting for a retry
      const gate = deferred();
      gmail[BOB]?.modifyMessage.mockImplementationOnce(() => gate.promise);
      processor.enqueue(star('b1', BOB)); // running
      processor.enqueue(star('a2')); // queued behind it
      await settle();

      processor.forgetAccount(ADA);
      expect(processor.pendingCount).toBe(1);

      gate.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(1); // no retry, a2 never started
      expect(events.filter((event) => event.type !== 'retrying')).toEqual([
        { type: 'done', job: star('b1', BOB) },
      ]);
    });

    it('stays silent about a request that was in flight when the account went away', async () => {
      const { processor, events, gmail } = harness();
      const gate = deferred();
      gmail[ADA]?.modifyMessage.mockImplementationOnce(() => gate.promise);
      processor.enqueue(star('m1'));
      await settle();

      processor.forgetAccount(ADA);
      gate.resolve();
      await settle();
      expect(events).toEqual([]);
      expect(processor.pendingCount).toBe(0);
    });
  });

  describe('stop', () => {
    it('cancels retries, clears the queue and refuses new work', async () => {
      const { processor, events, gmail } = harness({ concurrency: 1 });
      gmail[ADA]?.modifyMessage.mockRejectedValueOnce(new GmailNetworkError('offline'));
      processor.enqueue(star('m1'));
      await settle();

      processor.stop();
      processor.enqueue(star('m2'));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(gmail[ADA]?.modifyMessage).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(1); // only the retry notice from before the stop
    });
  });
});
