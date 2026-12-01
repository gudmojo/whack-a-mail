import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGmailServer } from '../../../test-support/fake-gmail-server';
import { waitFor } from '../../../test-support/tmp';
import type { LabelEvent, LabelJob } from '../../shared/types';
import { startLabelWorker, type WorkerPort } from './label-worker-runtime';
import type { MainToWorker, WorkerToMain } from './protocol';

const ADA = 'ada@example.com';
const whack = (messageId: string): LabelJob => ({ accountId: ADA, messageId, action: 'whack' });

/** Plays the main thread's side of the worker's message port. */
class FakePort extends EventEmitter implements WorkerPort {
  readonly received: WorkerToMain[] = [];
  /** How the "main thread" answers token requests. */
  answerToken: (
    accountId: string,
  ) => MainToWorker extends infer M
    ? M extends { type: 'token-response' }
      ? Omit<M, 'type' | 'requestId'>
      : never
    : never = () => ({ token: 'unset' });

  postMessage(message: WorkerToMain): void {
    this.received.push(message);
    if (message.type === 'token-request') {
      const answer = this.answerToken(message.accountId);
      queueMicrotask(() => this.send({ type: 'token-response', requestId: message.requestId, ...answer }));
    }
  }

  send(message: MainToWorker): void {
    this.emit('message', message);
  }

  events(): LabelEvent[] {
    return this.received.flatMap((message) => (message.type === 'event' ? [message.event] : []));
  }
}

let server: FakeGmailServer;
let port: FakePort;

beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(ADA);
  port = new FakePort();
  port.answerToken = (accountId) => ({ token: server.accessTokenFor(accountId) });
});

afterEach(async () => {
  await server.close();
});

function start(onShutdown = () => {}) {
  return startLabelWorker(
    port,
    { gmailBaseUrl: server.url, whackedLabelName: 'whacked', baseDelayMs: 5, maxDelayMs: 20 },
    fetch,
    onShutdown,
  );
}

describe('label worker runtime', () => {
  it('whacks an email in Gmail using a token it requested from the main thread', async () => {
    const message = server.addMessage(ADA);
    start();

    port.send({ type: 'enqueue', job: whack(message.id) });
    await waitFor(() => port.events().length === 1);

    expect(port.events()).toEqual([{ type: 'done', job: whack(message.id) }]);
    expect(server.labelNames(ADA, message.id)).toEqual(['UNREAD', 'whacked']);
    expect(port.received.filter((m) => m.type === 'token-request')).not.toHaveLength(0);
    expect(port.received.find((m) => m.type === 'token-request')).toMatchObject({
      accountId: ADA,
      forceRefresh: false,
    });
  });

  it('asks for a forced refresh when Gmail rejects the token', async () => {
    const message = server.addMessage(ADA);
    let calls = 0;
    port.answerToken = (accountId) => ({
      token: calls++ === 0 ? 'expired' : server.accessTokenFor(accountId),
    });
    start();

    port.send({ type: 'enqueue', job: { accountId: ADA, messageId: message.id, action: 'star' } });
    await waitFor(() => port.events().length === 1);

    expect(server.labelNames(ADA, message.id)).toContain('STARRED');
    const requests = port.received.flatMap((m) => (m.type === 'token-request' ? [m.forceRefresh] : []));
    expect(requests).toEqual([false, true]);
  });

  it('fails the job when the main thread says the account must sign in again', async () => {
    const message = server.addMessage(ADA);
    port.answerToken = () => ({ error: { message: 'Sign in again.', retryable: false } });
    start();

    port.send({ type: 'enqueue', job: whack(message.id) });
    await waitFor(() => port.events().length === 1);

    expect(port.events()).toEqual([{ type: 'failed', job: whack(message.id), reason: 'Sign in again.' }]);
    expect(server.labelNames(ADA, message.id)).toContain('INBOX');
  });

  it('keeps retrying while the token cannot be fetched for a temporary reason', async () => {
    const message = server.addMessage(ADA);
    let calls = 0;
    port.answerToken = (accountId) =>
      calls++ < 2
        ? { error: { message: 'offline', retryable: true } }
        : { token: server.accessTokenFor(accountId) };
    start();

    port.send({ type: 'enqueue', job: whack(message.id) });
    await waitFor(() => port.events().some((event) => event.type === 'done'));

    expect(port.events().map((event) => event.type)).toEqual(['retrying', 'retrying', 'done']);
  });

  it('retries through a Gmail outage', async () => {
    const message = server.addMessage(ADA);
    server.failNext({ path: /\/modify$/ }, { status: 503 }, 2);
    start();

    port.send({ type: 'enqueue', job: whack(message.id) });
    await waitFor(() => port.events().some((event) => event.type === 'done'));
    expect(server.labelNames(ADA, message.id)).toEqual(['UNREAD', 'whacked']);
  });

  it('drops the jobs of a forgotten account', async () => {
    const message = server.addMessage(ADA);
    server.failNext({ path: /\/modify$/ }, { status: 503 }, 1000);
    const processor = start();

    port.send({ type: 'enqueue', job: whack(message.id) });
    await waitFor(() => port.events().some((event) => event.type === 'retrying'));
    port.send({ type: 'forget-account', accountId: ADA });

    expect(processor.pendingCount).toBe(0);
  });

  it('ignores a token response nobody is waiting for', () => {
    start();
    expect(() => port.send({ type: 'token-response', requestId: 999, token: 'x' })).not.toThrow();
  });

  it('stops the queue and signals shutdown', () => {
    const onShutdown = vi.fn();
    const processor = start(onShutdown);
    port.send({ type: 'shutdown' });
    expect(onShutdown).toHaveBeenCalledTimes(1);

    port.send({ type: 'enqueue', job: whack('m1') });
    expect(processor.pendingCount).toBe(0);
  });
});
