# 0004 — Apply label changes on a worker thread, backed by a journal

- Status: Accepted
- Date: 2026-12-01

## Context

A whack removes the `INBOX` label and adds `whacked`; a star adds `STARRED`. The requirement is
that this work is "managed asynchronously by a worker thread" while the email disappears from
view immediately. Clicking is meant to be rapid, so many changes can be queued at once, the
network may be slow or absent, and the user may quit before the queue drains.

## Decision

**A dedicated `worker_threads` thread owns all label mutations.**

```
renderer ──IPC──▶ main: LabelService ──postMessage──▶ worker thread: LabelProcessor ──HTTPS──▶ Gmail
   ▲                     │    ▲                                  │
   └── label events ─────┘    └──── done / retrying / failed ────┘
                         │
                 pending-label-jobs.json   (write-ahead journal)
```

- `LabelService` (main thread) accepts a job, writes it to a journal file, posts it to the
  worker and returns. It never waits for Gmail.
- `LabelProcessor` (worker thread) runs the queue: up to four jobs at once, the `whacked` label
  looked up or created once per account and cached.
- **Failures are classified.** Network errors, HTTP 429/5xx and rate-limit 403s are temporary:
  the job is retried forever with exponential backoff (1 s doubling to a 60 s cap, plus
  jitter). Anything else is permanent and reported as `failed`. Two special cases: 404 means
  the message is gone, which counts as done; a 400 on a whack triggers one fresh lookup of the
  `whacked` label, in case the cached id went stale because the label was deleted.
- **The journal makes the queue durable.** A job leaves the journal only when the worker
  reports it done or failed. On start, and whenever the worker thread is restarted after a
  crash, the journal is replayed. Replaying is safe because adding and removing labels is
  idempotent.
- **The worker holds no credentials.** It asks the main thread for an access token over the
  message port when it needs one; refresh tokens and the Keychain stay in the main thread.

The logic is split so that only a thin shell depends on threads: `label-processor.ts` (queue
and retry policy, no I/O of its own), `label-worker-runtime.ts` (port ↔ processor wiring) and
`label-worker.ts` (four lines that pass the real `parentPort`).

## Alternatives considered

- **Async calls on the main process's event loop.** Simpler, and network I/O would not block
  either. Rejected because the requirement asks for a worker thread, and because isolation has
  value here: a bug or a burst of thousands of jobs in the queue cannot stall the window or
  IPC handling.
- **Gmail `batchModify`.** One request for many messages, but it fails as a unit and reports no
  per-message result, which would make "put this one email back" impossible. Per-message
  `modify` with modest concurrency is fast enough for clicking speed.
- **No journal.** Quitting right after a whack would silently lose it, and the email would
  reappear on next launch. Unacceptable for an action the UI already showed as done.

## Consequences

- The inbox loader must hide emails that have a job in the journal, or a whacked email would
  reappear on refresh until Gmail catches up (`LabelService.pendingMessageIds`).
- While offline, whacks pile up and the status bar shows them as "in flight · retrying". They
  are applied when the connection returns, even across restarts.
- The worker script is a separate bundle entry (`out/main/label-worker.js`) and must be
  unpacked from the asar archive in a packaged app (`asarUnpack` in `package.json`).
- Removing an account must drop its jobs from both the journal and the worker
  (`forgetAccount`).
