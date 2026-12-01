import type { LabelEvent, LabelJob } from '../../shared/types';
import { errorMessage, isRetryable } from '../util/errors';
import type { JobJournal } from './job-journal';
import type { MainToWorker, WorkerToMain } from './protocol';

/** The slice of `worker_threads.Worker` the service uses. */
export interface WorkerLike {
  postMessage(message: MainToWorker): void;
  on(event: 'message', listener: (message: WorkerToMain) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): Promise<number> | void;
}

export interface LabelServiceOptions {
  spawnWorker(): WorkerLike;
  journal: JobJournal;
  getAccessToken(accountId: string, options: { forceRefresh: boolean }): Promise<string>;
  /** Wait before restarting a crashed worker. Doubles on repeated crashes, up to 30 s. */
  restartDelayMs?: number;
  log?: (message: string) => void;
}

const MAX_RESTART_DELAY_MS = 30_000;

/**
 * Main-thread owner of the label worker.
 *
 * `enqueue` returns at once: it journals the job and posts it to the worker thread, which does
 * the Gmail calls. Jobs leave the journal only when the worker reports them done or failed, so
 * a crash or quit in between loses nothing — they are replayed to the next worker.
 */
export class LabelService {
  private worker: WorkerLike | undefined;
  private readonly listeners = new Set<(event: LabelEvent) => void>();
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private consecutiveCrashes = 0;
  private stopped = false;

  constructor(private readonly options: LabelServiceOptions) {}

  /** Starts the worker thread and replays any jobs left over from a previous run. */
  start(): void {
    this.stopped = false;
    this.spawn();
  }

  enqueue(job: LabelJob): void {
    const clean: LabelJob = { accountId: job.accountId, messageId: job.messageId, action: job.action };
    if (!this.options.journal.add(clean)) return;
    this.worker?.postMessage({ type: 'enqueue', job: clean });
  }

  onEvent(listener: (event: LabelEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Ids of messages that still have a job pending, for one account. */
  pendingMessageIds(accountId: string): Set<string> {
    const ids = new Set<string>();
    for (const job of this.options.journal.list()) {
      if (job.accountId === accountId) ids.add(job.messageId);
    }
    return ids;
  }

  pendingCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const job of this.options.journal.list()) {
      counts[job.accountId] = (counts[job.accountId] ?? 0) + 1;
    }
    return counts;
  }

  /** Drops every pending job of an account that is being removed. */
  forgetAccount(accountId: string): void {
    this.options.journal.removeAccount(accountId);
    this.worker?.postMessage({ type: 'forget-account', accountId });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    const worker = this.worker;
    this.worker = undefined;
    if (worker) {
      worker.postMessage({ type: 'shutdown' });
      await worker.terminate();
    }
  }

  private spawn(): void {
    const worker = this.options.spawnWorker();
    this.worker = worker;

    worker.on('message', (message) => this.handleMessage(worker, message));
    worker.on('error', (err) => {
      this.options.log?.(`Label worker error: ${errorMessage(err)}`);
      this.handleCrash(worker);
    });
    worker.on('exit', () => this.handleCrash(worker));

    for (const job of this.options.journal.list()) {
      worker.postMessage({ type: 'enqueue', job });
    }
  }

  private handleMessage(worker: WorkerLike, message: WorkerToMain): void {
    if (worker !== this.worker) return;

    if (message.type === 'token-request') {
      const { requestId, accountId, forceRefresh } = message;
      this.options.getAccessToken(accountId, { forceRefresh }).then(
        (token) => worker.postMessage({ type: 'token-response', requestId, token }),
        (err: unknown) =>
          worker.postMessage({
            type: 'token-response',
            requestId,
            error: { message: errorMessage(err), retryable: isRetryable(err) },
          }),
      );
      return;
    }

    const { event } = message;
    if (event.type === 'done' || event.type === 'failed') {
      this.consecutiveCrashes = 0;
      this.options.journal.remove(event.job);
    }
    for (const listener of this.listeners) listener(event);
  }

  /** The worker died unexpectedly: start a new one, which gets the journal replayed to it. */
  private handleCrash(worker: WorkerLike): void {
    if (this.stopped || worker !== this.worker) return;
    this.worker = undefined;
    const base = this.options.restartDelayMs ?? 1_000;
    const delay = Math.min(MAX_RESTART_DELAY_MS, base * 2 ** this.consecutiveCrashes);
    this.consecutiveCrashes++;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      if (!this.stopped) this.spawn();
    }, delay);
  }
}
