# CLAUDE.md

Guidance for coding agents (and humans) working in this repository.

## What this is

Whack-a-Mail is a desktop Gmail client for macOS built with Electron, TypeScript and React.
The main screen lists inbox emails. A single click on an email "whacks" it (removes `INBOX`,
adds the `whacked` label); a click on its star button stars it. In both cases the row
disappears immediately and a worker thread applies the label change in Gmail. It supports
several Gmail accounts.

Read `README.md` for the overview and `docs/adr/` for why things are the way they are.
**If a change contradicts an ADR, add a new ADR in the same change.**

## Commands

```bash
npm run dev            # run the app with hot reload
npm run demo           # build + run against the fake Gmail server (no Google account needed)
npm test               # Vitest: unit, worker integration, UI components (~1 s)
npm run test:e2e       # build + Playwright against the real Electron app (opens windows)
npm run test:all       # typecheck + lint + test + test:e2e — run before calling work done
npm run typecheck      # tsc for three projects: root, src/renderer, e2e
npm run lint           # ESLint
npm run format         # Prettier
npx vitest run src/main/labels            # one directory
npx vitest run -t "retries with exponential"   # one test by name
npx playwright test -g "single click"     # one e2e test (run `npm run build` first)
```

`npx playwright test` runs whatever is in `out/`. `npm run dev` overwrites `out/` with a
development build, so rebuild (`npm run build`) before running Playwright directly.

## Architecture in one screen

```
renderer (React, sandboxed)  ──window.whack──▶  main process  ──postMessage──▶  worker thread  ──▶  Gmail
src/renderer/src                src/preload      src/main                        src/main/labels
```

- `src/shared/types.ts` — every type that crosses a process or thread boundary, including the
  `WhackApi` the preload exposes. `src/shared/ipc.ts` — channel names.
- `src/main/index.ts` — composition root. **The only main-process file that imports
  `electron`.** It builds real dependencies and passes them in.
- `src/main/app-controller.ts` — everything the UI can ask for; returns `Result<T>` values,
  never throws across IPC. `src/main/ipc.ts` validates arguments and forwards.
- `src/main/labels/` — `LabelService` (main thread: journal + worker lifecycle),
  `LabelProcessor` (queue, retry policy; runs in the worker), `label-worker-runtime.ts`
  (port wiring), `label-worker.ts` (thread entry, four lines), `job-journal.ts`.
- `src/main/gmail/` — `GmailClient` (REST over injected `fetch`), `parse.ts`, `inbox.ts`.
- `src/main/accounts/` — `AccountStore`, `oauth.ts` (PKCE + loopback), `open-sign-in.ts`
  (the only thing allowed to hand a URL to the browser), `TokenManager`.
- `src/renderer/src/state/app-state.ts` — the reducer. Optimistic removal, limbo, restore on
  failure and the no-shift rule all live here.
- `src/renderer/src/App.tsx` — wires the reducer to the API; components are presentational.
  It also holds the list/tiles choice, kept in the injected `storage` (`localStorage` in the
  app); both layouts render the same `inbox.emails`.

## Rules that must keep holding

1. **Tests never talk to Google.** Everything runs against
   `test-support/fake-gmail-server.ts`. If the app needs a new Gmail call, add it to the fake
   first, then to `GmailClient`.
2. **Label changes go through the worker.** Nothing outside `LabelProcessor` calls
   `modifyMessage`. The main thread's job is to journal and post (`LabelService.enqueue`).
3. **A job leaves the journal only on `done` or `failed`.** Do not remove it earlier; quitting
   mid-flight must not lose a whack.
4. **The inbox loader hides emails with pending jobs** (`LabelService.pendingMessageIds`), and
   the reducer filters loaded pages against limbo. Both are needed.
5. **Rows never shift under the cursor.** Background loads use `refill` mode (append older
   rows, count newer ones in `newCount`). Only user-initiated loads use `replace`. See ADR 0005.
6. **The renderer stays locked down**: `contextIsolation`, `sandbox`, no `nodeIntegration`, no
   navigation, no popups, and only the methods in `WhackApi`. Extend the API by adding to
   `WhackApi`, the preload, `ipc.ts` (with validation) and `AppController` together.
7. **No `electron` imports outside `src/main/index.ts` and `src/preload/index.ts`.** Depend on
   small structural interfaces (`SafeStorageLike`, `IpcMainLike`, `WorkerLike`) instead.
8. **Dependencies are injected, not mocked.** No `vi.mock`. Pass `fetch`, clocks, ciphers,
   worker factories and ports as arguments; tests pass fakes.
9. **Secrets never hit disk or logs in plain text.** Tokens and the client secret go through
   the `Cipher`. `createPlainCipher` exists for tests only.
10. **Test-only environment overrides are honoured only when unpackaged**
    (`loadConfig(..., { allowTestOverrides: !app.isPackaged })`). Do not add a way around that.
11. **`--danger` red is reserved for the whack affordance.** Do not use it for ordinary UI.

## Testing conventions

- Unit tests sit next to the code as `*.test.ts(x)`. Vitest has two projects: `main` (node)
  and `renderer` (jsdom); see `vitest.config.mts`.
- Renderer tests render `<App api={fake.api} />` with `createFakeApi` from
  `src/renderer/src/test/fake-api.ts`, and query by role and accessible name.
  Rows are found as buttons named `Whack email from <sender>: <subject>` and
  `Star email from <sender>: <subject>`. Tiles (the other layout, `EmailTile`) use the same
  two names; switch to them with the `Tile view` button.
- "Disappears immediately" is asserted synchronously after `fireEvent.click`, with no `await`.
- Time-dependent code takes a clock or uses Vitest fake timers
  (`label-processor.test.ts` is the model).
- E2E tests start a `FakeGmailServer`, seed a temp user-data directory
  (`test-support/seed-user-data.ts`) and launch the built app with `WHACK_*` variables
  (`e2e/harness.ts`). Each test gets a fresh server and directory.
- When you add behaviour, add the test at the lowest level that can see it, plus an E2E test
  if it crosses the process boundary in a new way.

## Gotchas

- **TypeScript is pinned to 6.x.** `typescript-eslint` does not support TypeScript 7 yet.
- **`package.json` has no `"type": "module"`** on purpose: the sandboxed preload must be
  CommonJS, and electron-vite picks the output format from this. That is why the Vitest config
  is `.mts`.
- **`test-support/` files used by `scripts/demo.ts` must be self-contained and use only
  erasable TypeScript syntax** (no enums, no parameter properties): the demo is run by Node's
  type stripping, with explicit `.ts` import extensions.
- **The worker is a separate bundle entry** (`electron.vite.config.ts`) and is unpacked from
  the asar archive in packaged builds (`build.asarUnpack` in `package.json`). If you rename
  `label-worker.ts`, update both and the path in `src/main/index.ts`.
- **Gmail snippets are HTML-escaped** and From/Subject headers may contain RFC 2047 encoded
  words; `parse.ts` handles both.
- **`WHACK_*` variables** (`src/main/config.ts`): `WHACK_GMAIL_BASE_URL`,
  `WHACK_OAUTH_AUTH_URL`, `WHACK_OAUTH_TOKEN_URL`, `WHACK_USER_DATA_DIR`,
  `WHACK_INSECURE_STORAGE`, `WHACK_HEADLESS_AUTH`, `WHACK_INBOX_PAGE_SIZE` are test-only.
  `WHACK_GOOGLE_CLIENT_ID` and `WHACK_GOOGLE_CLIENT_SECRET` work in any build.
- **User data** lives in `~/Library/Application Support/Whack-a-Mail/` (`accounts.json`,
  `pending-label-jobs.json`). Never read, print or commit a real `accounts.json`.

## Style

- TypeScript strict mode with `noUncheckedIndexedAccess`. Prettier formats; ESLint includes
  the React Compiler rules from `eslint-plugin-react-hooks`.
- Comments explain why, or state a contract. Do not narrate what the next line does.
- UI text is plain and short. The neon is in the stylesheet
  (`src/renderer/src/styles/app.css`), which uses system fonts only and fetches nothing.
