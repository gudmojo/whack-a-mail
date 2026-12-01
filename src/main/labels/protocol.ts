import type { LabelEvent, LabelJob } from '../../shared/types';

/** Passed to the worker thread as `workerData`. */
export interface WorkerInit {
  gmailBaseUrl: string;
  whackedLabelName: string;
  concurrency?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

/** Messages the main thread sends to the label worker. */
export type MainToWorker =
  | { type: 'enqueue'; job: LabelJob }
  | { type: 'forget-account'; accountId: string }
  | {
      type: 'token-response';
      requestId: number;
      token?: string;
      error?: { message: string; retryable: boolean };
    }
  | { type: 'shutdown' };

/** Messages the label worker sends to the main thread. */
export type WorkerToMain =
  | { type: 'event'; event: LabelEvent }
  // The worker never holds refresh tokens; it asks the main thread for an access token.
  | { type: 'token-request'; requestId: number; accountId: string; forceRefresh: boolean };
