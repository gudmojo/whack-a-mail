# 0003 — Test at four levels against a fake Gmail server

- Status: Accepted
- Date: 2026-12-01

## Context

Every interesting behaviour of the app ends in a Gmail API call that changes someone's mailbox.
Tests cannot use a real mailbox: it would need real credentials, be slow and flaky, and a bug
could archive real mail. Mocking `fetch` call by call is the usual alternative, but such mocks
only repeat the assumptions of the code under test and say nothing about whether a sequence of
calls leaves the mailbox in the right state.

## Decision

1. **One fake Gmail server, used everywhere.** `test-support/fake-gmail-server.ts` is an
   in-memory implementation of the slice of the Gmail REST API and Google OAuth endpoints the
   app uses, served over real HTTP on `127.0.0.1`. It keeps real state (messages, labels,
   tokens per account), so tests assert on outcomes — "this message now has `whacked` and no
   `INBOX`" — rather than on which calls were made. It can inject faults (HTTP errors, dropped
   connections, delays, expired or revoked tokens).

2. **Four levels of tests**, each catching what the level below cannot:

   | Level              | Tool                             | What runs for real                                         | Where                              |
   | ------------------ | -------------------------------- | ---------------------------------------------------------- | ---------------------------------- |
   | Unit               | Vitest (node)                    | One module; HTTP to the fake server where relevant         | `src/main/**/*.test.ts`            |
   | Worker integration | Vitest (node)                    | The shipped worker entry in a real `worker_threads` thread | `label-worker.integration.test.ts` |
   | UI component       | Vitest + Testing Library (jsdom) | The whole React tree against an in-memory `WhackApi`       | `src/renderer/**/*.test.{ts,tsx}`  |
   | End-to-end         | Playwright + Electron            | The built app: main, preload, worker thread, UI            | `e2e/*.spec.ts`                    |

3. **Design for injection, not for mocking frameworks.** Modules take their collaborators as
   constructor or function arguments (`fetch`, a clock, a cipher, a worker factory, a port).
   Tests pass real implementations where they are cheap and small hand-written fakes where they
   are not. Module-level mocking (`vi.mock`) is not used.

4. **Test-only switches live in configuration, not in code paths.** The app reads endpoint
   overrides (`WHACK_GMAIL_BASE_URL`, …) from the environment, and honours them only when it is
   not packaged (`loadConfig(..., { allowTestOverrides: !app.isPackaged })`). A packaged build
   cannot be pointed at another server through its environment.

## Consequences

- The fake must track the real API for the calls the app makes. It is deliberately small (one
  file) and anything the app starts calling must be added to it first.
- The fake is not Gmail: it cannot prove that Google accepts our requests. The first sign-in
  against real Gmail remains a manual check (see the user guide). The request shapes are
  asserted in unit tests so that drift is at least visible in review.
- End-to-end tests need a display and a build, so they are a separate command
  (`npm run test:e2e`) from the sub-second unit run (`npm test`).
- The same fake powers `npm run demo`, which doubles as a manual test bed.
