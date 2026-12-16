# Whack-a-Mail

A neon desktop Gmail client for macOS with exactly one idea: **click an email and it is gone
from your inbox.**

![The inbox: a list of emails on a dark neon interface](docs/images/inbox.png)

- The main screen is a list of your inbox: sender, subject, preview text, date and time.
  A button next to refresh switches it to a grid of tiles, one per email.
- **Single-click anywhere on an email to whack it.** The `INBOX` label is removed and a
  `whacked` label is added. Nothing is deleted.
- **Click the star in front of an email to star it.** Starred emails are hidden from the list.
- Either way the email disappears immediately. The Gmail calls happen on a **worker thread**
  with a durable queue, so they survive being offline and quitting the app.
- The cursor turns into a **red mallet** over an email and the row glows red, because the click
  is destructive.
- An **account switcher** lets you use several Gmail accounts (⌘1…⌘9).

![Hovering a row: it turns red and shows a WHACK chip](docs/images/whack-hover.png)

## Try it in two minutes (no Google account needed)

Requirements: macOS, Node.js 22.18 or newer.

```bash
npm install
```

```bash
npm run demo
```

The demo runs the real app against a built-in fake Gmail server with two made-up accounts.
Whack away; none of the mail is real and nothing leaves your machine.

## Use it with your real Gmail

Whack-a-Mail talks to Gmail through an OAuth client that you create yourself (free, about five
minutes): follow [docs/setup-google-oauth.md](docs/setup-google-oauth.md). Then:

```bash
npm run dev
```

Paste the client ID and secret on the first screen and click **Connect Gmail account**. To
build a double-clickable app instead:

```bash
npm run dist
```

This writes `dist/Whack-a-Mail-<version>-arm64.dmg`. The build is not notarised; see the
[user guide](docs/user-guide.md#installing-the-app).

How to use the app, what it stores and how to undo a whack: [docs/user-guide.md](docs/user-guide.md).

> **Status.** Everything is tested against a fake Gmail server that implements the same REST
> calls (see below). Sign-in and label changes against real Gmail have not been exercised yet,
> because that needs your own OAuth client. Treat the first real session as the acceptance
> test and start with an account you do not mind experimenting on.

## How it works

```
┌──────────────── renderer (sandboxed, React) ────────────────┐
│  inbox list ─ click ─▶ row removed at once (optimistic)      │
└───────────────┬──────────────────────────────▲───────────────┘
        window.whack (typed preload bridge, IPC)  label events
┌───────────────▼──────────────────────────────┴───────────────┐
│ main process                                                  │
│  AppController ─ lists inbox, runs OAuth sign-in              │
│  AccountStore  ─ accounts + tokens, encrypted via Keychain    │
│  LabelService  ─ journals each job, posts it to the worker    │
└───────────────┬──────────────────────────────▲───────────────┘
            postMessage                  done / retrying / failed
┌───────────────▼──────────────────────────────┴───────────────┐
│ worker thread: LabelProcessor                                 │
│  whack = −INBOX +whacked     star = +STARRED                  │
│  retries with backoff while Gmail is unreachable              │
└───────────────────────────────┬──────────────────────────────┘
                                ▼
                         Gmail REST API
```

The reasoning behind each part is in the [architecture decision records](docs/adr/README.md).

## Development

| Command                 | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| `npm run dev`           | Run the app with hot reload                                         |
| `npm run demo`          | Build, then run against the fake Gmail server with sample mail      |
| `npm test`              | Unit, worker-thread and UI component tests (Vitest, about a second) |
| `npm run test:e2e`      | Build, then drive the real Electron app with Playwright             |
| `npm run test:all`      | Type-check, lint, `test` and `test:e2e`                             |
| `npm run test:coverage` | Unit tests with a coverage report                                   |
| `npm run typecheck`     | TypeScript, three projects (main, renderer, e2e)                    |
| `npm run lint`          | ESLint                                                              |
| `npm run format`        | Prettier                                                            |
| `npm run build`         | Bundle main, preload, worker and renderer into `out/`               |
| `npm run dist`          | Build and package a macOS `.dmg` into `dist/`                       |

### Testing

Electron, TypeScript and React were chosen largely because they are easy to test
([ADR 0002](docs/adr/0002-electron-typescript-react.md)). There are four levels
([ADR 0003](docs/adr/0003-testing-strategy.md)):

| Level              | Runs                                                               | Location                                           |
| ------------------ | ------------------------------------------------------------------ | -------------------------------------------------- |
| Unit               | One module, with real HTTP to the fake Gmail server where relevant | `src/main/**/*.test.ts`                            |
| Worker integration | The shipped worker entry in a real `worker_threads` thread         | `src/main/labels/label-worker.integration.test.ts` |
| UI component       | The whole React tree in jsdom against an in-memory API             | `src/renderer/**/*.test.{ts,tsx}`                  |
| End-to-end         | The built app — main process, preload, worker thread, window       | `e2e/*.spec.ts`                                    |

No test touches a real mailbox. `test-support/fake-gmail-server.ts` is an in-memory Gmail and
Google OAuth stand-in served over HTTP; it keeps real state, so tests assert on what happened to
the mailbox, and it can inject outages, slow responses and expired tokens.

The end-to-end tests open real app windows, so they need a desktop session.

### Project layout

```
src/
  shared/      types and IPC channel names used by every side
  main/        main process
    accounts/  account store, OAuth sign-in, token refresh
    gmail/     REST client, header parsing, inbox loading
    labels/    job journal, LabelService (main) and LabelProcessor (worker thread)
    storage/   atomic JSON files, Keychain cipher
    index.ts   composition root: the only main-process file that imports Electron
  preload/     the window.whack bridge
  renderer/    React UI (components, state reducer, styles)
test-support/  fake Gmail server, sample mail, test helpers
e2e/           Playwright end-to-end tests
scripts/       demo launcher
docs/          user guide, OAuth setup, ADRs
build/         app icon
```

## Documentation

- [User guide](docs/user-guide.md)
- [Setting up Google OAuth](docs/setup-google-oauth.md)
- [Architecture decision records](docs/adr/README.md)
- [CLAUDE.md](CLAUDE.md) — working notes for coding agents and new contributors
