import { jobKey, type LabelEvent, type LabelJob } from '../../shared/types';
import { INBOX_LABEL, STARRED_LABEL } from '../gmail/gmail-client';
import { errorMessage, isRetryable } from '../util/errors';

/** The two Gmail calls the processor needs, for one account. */
export interface LabelGmailApi {
  ensureLabel(name: string): Promise<string>;
  modifyMessage(id: string, change: { addLabelIds?: string[]; removeLabelIds?: string[] }): Promise<void>;
}

export interface LabelProcessorOptions {
  gmailFor(accountId: string): LabelGmailApi;
  emit(event: LabelEvent): void;
  whackedLabelName?: string;
  /** Jobs in flight at once, across all accounts. */
  concurrency?: number;
  /** Delay before the first retry; doubles each attempt up to `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Returns 0..1; spreads retries out so they do not all fire together. */
  jitter?: () => number;
}

interface Entry {
  job: LabelJob;
  /** Failed attempts so far. */
  attempts: number;
  /** Whether the cached "whacked" label id has already been re-resolved for this job. */
  labelRefreshed: boolean;
}

function httpStatus(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * The queue behind every click. It runs inside the label worker thread, but has no thread or
 * network code of its own, so tests can drive it directly.
 *
 * - `whack` removes INBOX and adds the "whacked" label (created on first use, id cached per account).
 * - `star` adds STARRED.
 *
 * Temporary failures (offline, rate limited, Gmail 5xx) are retried forever with capped
 * exponential backoff: a job is only reported `failed` when Gmail rejects it outright.
 */
export class LabelProcessor {
  private readonly queue: Entry[] = [];
  /** Every job that is queued, running, or waiting for a retry. */
  private readonly entries = new Map<string, Entry>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly whackedLabelIds = new Map<string, Promise<string>>();
  private active = 0;
  private stopped = false;

  private readonly whackedLabelName: string;
  private readonly concurrency: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitter: () => number;

  constructor(private readonly options: LabelProcessorOptions) {
    this.whackedLabelName = options.whackedLabelName ?? 'whacked';
    this.concurrency = options.concurrency ?? 4;
    this.baseDelayMs = options.baseDelayMs ?? 1_000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
    this.jitter = options.jitter ?? Math.random;
  }

  get pendingCount(): number {
    return this.entries.size;
  }

  /** Adds a job. A job that is already pending is ignored. */
  enqueue(job: LabelJob): void {
    if (this.stopped) return;
    const key = jobKey(job);
    if (this.entries.has(key)) return;
    const entry: Entry = { job: { ...job }, attempts: 0, labelRefreshed: false };
    this.entries.set(key, entry);
    this.queue.push(entry);
    this.pump();
  }

  /** Drops every pending job for an account (it was removed from the app). No events are emitted. */
  forgetAccount(accountId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.job.accountId !== accountId) continue;
      this.entries.delete(key);
      const timer = this.retryTimers.get(key);
      if (timer) clearTimeout(timer);
      this.retryTimers.delete(key);
    }
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i]?.job.accountId === accountId) this.queue.splice(i, 1);
    }
    this.whackedLabelIds.delete(accountId);
  }

  /** Stops taking and starting work. Jobs already in flight finish on their own. */
  stop(): void {
    this.stopped = true;
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    this.queue.length = 0;
  }

  private pump(): void {
    while (!this.stopped && this.active < this.concurrency) {
      const entry = this.queue.shift();
      if (!entry) return;
      this.active++;
      void this.run(entry).finally(() => {
        this.active--;
        this.pump();
      });
    }
  }

  private async run(entry: Entry): Promise<void> {
    const key = jobKey(entry.job);
    let failure: unknown;
    let succeeded = false;
    try {
      await this.apply(entry.job);
      succeeded = true;
    } catch (err) {
      failure = err;
    }

    // The account was removed, or the processor stopped, while the request was in flight.
    if (this.stopped || this.entries.get(key) !== entry) return;

    if (succeeded) {
      this.finish(key, { type: 'done', job: entry.job });
      return;
    }

    const status = httpStatus(failure);

    if (isRetryable(failure)) {
      entry.attempts++;
      const delayMs = this.retryDelay(entry.attempts);
      this.options.emit({
        type: 'retrying',
        job: entry.job,
        attempt: entry.attempts,
        delayMs,
        reason: errorMessage(failure),
      });
      this.retryTimers.set(
        key,
        setTimeout(() => {
          this.retryTimers.delete(key);
          if (this.entries.get(key) !== entry) return;
          this.queue.push(entry);
          this.pump();
        }, delayMs),
      );
      return;
    }

    if (status === 404) {
      // The message no longer exists, so there is nothing left to label.
      this.finish(key, { type: 'done', job: entry.job });
      return;
    }

    if (status === 400 && entry.job.action === 'whack' && !entry.labelRefreshed) {
      // Most likely the cached label id is stale (the label was deleted in Gmail).
      // Look it up again, recreating it if needed, and try once more.
      entry.labelRefreshed = true;
      this.whackedLabelIds.delete(entry.job.accountId);
      this.queue.unshift(entry);
      return;
    }

    this.finish(key, { type: 'failed', job: entry.job, reason: errorMessage(failure) });
  }

  private finish(key: string, event: LabelEvent): void {
    this.entries.delete(key);
    this.options.emit(event);
  }

  private async apply(job: LabelJob): Promise<void> {
    const gmail = this.options.gmailFor(job.accountId);
    if (job.action === 'star') {
      await gmail.modifyMessage(job.messageId, { addLabelIds: [STARRED_LABEL] });
      return;
    }
    const whackedLabelId = await this.whackedLabelId(job.accountId, gmail);
    await gmail.modifyMessage(job.messageId, {
      addLabelIds: [whackedLabelId],
      removeLabelIds: [INBOX_LABEL],
    });
  }

  /** Resolves the "whacked" label once per account; concurrent jobs share the same lookup. */
  private whackedLabelId(accountId: string, gmail: LabelGmailApi): Promise<string> {
    let pending = this.whackedLabelIds.get(accountId);
    if (!pending) {
      pending = gmail.ensureLabel(this.whackedLabelName);
      this.whackedLabelIds.set(accountId, pending);
      pending.catch(() => {
        // Do not cache a failed lookup.
        if (this.whackedLabelIds.get(accountId) === pending) this.whackedLabelIds.delete(accountId);
      });
    }
    return pending;
  }

  private retryDelay(attempt: number): number {
    const exponential = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (attempt - 1));
    return Math.round(exponential * (1 + 0.2 * this.jitter()));
  }
}
