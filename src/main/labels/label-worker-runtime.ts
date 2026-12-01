import { GmailClient } from '../gmail/gmail-client';
import { LabelProcessor } from './label-processor';
import type { MainToWorker, WorkerInit, WorkerToMain } from './protocol';

/** The slice of `worker_threads.MessagePort` the worker runtime uses. */
export interface WorkerPort {
  postMessage(message: WorkerToMain): void;
  on(event: 'message', listener: (message: MainToWorker) => void): unknown;
}

/** A token request failed on the main thread; `retryable` survives the trip across threads. */
class TokenRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'TokenRequestError';
  }
}

/**
 * Everything the label worker thread does, minus the thread itself: it wires a message port to a
 * LabelProcessor and gives the processor Gmail clients whose access tokens are fetched from the
 * main thread on demand. `label-worker.ts` calls this with the real `parentPort`.
 */
export function startLabelWorker(
  port: WorkerPort,
  init: WorkerInit,
  fetchImpl: typeof fetch = fetch,
  onShutdown: () => void = () => {},
): LabelProcessor {
  let nextRequestId = 1;
  const tokenRequests = new Map<number, { resolve(token: string): void; reject(err: Error): void }>();

  const requestToken = (accountId: string, forceRefresh: boolean): Promise<string> =>
    new Promise((resolve, reject) => {
      const requestId = nextRequestId++;
      tokenRequests.set(requestId, { resolve, reject });
      port.postMessage({ type: 'token-request', requestId, accountId, forceRefresh });
    });

  const clients = new Map<string, GmailClient>();
  const gmailFor = (accountId: string): GmailClient => {
    let client = clients.get(accountId);
    if (!client) {
      client = new GmailClient({
        baseUrl: init.gmailBaseUrl,
        fetch: fetchImpl,
        getAccessToken: (options) => requestToken(accountId, options?.forceRefresh ?? false),
      });
      clients.set(accountId, client);
    }
    return client;
  };

  const processor = new LabelProcessor({
    gmailFor,
    emit: (event) => port.postMessage({ type: 'event', event }),
    whackedLabelName: init.whackedLabelName,
    concurrency: init.concurrency,
    baseDelayMs: init.baseDelayMs,
    maxDelayMs: init.maxDelayMs,
  });

  port.on('message', (message) => {
    switch (message.type) {
      case 'enqueue':
        processor.enqueue(message.job);
        break;
      case 'forget-account':
        processor.forgetAccount(message.accountId);
        clients.delete(message.accountId);
        break;
      case 'token-response': {
        const pending = tokenRequests.get(message.requestId);
        if (!pending) break;
        tokenRequests.delete(message.requestId);
        if (message.token) {
          pending.resolve(message.token);
        } else {
          pending.reject(
            new TokenRequestError(
              message.error?.message ?? 'No access token available.',
              message.error?.retryable ?? false,
            ),
          );
        }
        break;
      }
      case 'shutdown':
        processor.stop();
        onShutdown();
        break;
    }
  });

  return processor;
}
