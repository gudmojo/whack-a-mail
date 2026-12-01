# 0002 — Build on Electron, TypeScript and React

- Status: Accepted
- Date: 2026-12-01

## Context

The app is a desktop Gmail client for macOS with a heavily styled ("neon") interface. A stated
requirement was to pick a language and UI framework that are **good for automated testing**. The
app is also destructive by design — one click removes an email from the inbox — so its behaviour
needs to be pinned down by tests at every level, including the real windowed app.

## Options considered

| Option                            | Unit tests | UI component tests           | End-to-end on the real app                                              | Notes                                                         |
| --------------------------------- | ---------- | ---------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Electron + TypeScript + React** | Vitest     | Testing Library in jsdom, ms | Playwright drives Electron directly, on macOS, headlessly enough for CI | Real `worker_threads`; CSS makes the neon look cheap to build |
| Swift + SwiftUI                   | XCTest     | Limited (ViewInspector)      | XCUITest: slow, needs Xcode and a signed build                          | Most native result; the weakest and slowest UI test story     |
| Tauri (Rust + web UI)             | Good       | Same as Electron             | No WebDriver for WKWebView on macOS, so no real E2E on the target OS    | Smaller binary; two languages                                 |
| Flutter desktop                   | Good       | Good widget tests            | Integration tests exist but are slower and less mature on desktop       | Custom rendering; no Gmail-friendly ecosystem advantage       |
| Python + Qt (PySide)              | pytest     | pytest-qt                    | Possible, clunky                                                        | Harder to package and to style                                |

## Decision

Use **Electron** with **TypeScript** throughout and **React** for the renderer, built with
electron-vite.

Testability decided it:

- Playwright can launch the built Electron app, click through the real window and also evaluate
  code in the main process. On macOS that is not available for Tauri and is slow and
  heavyweight for SwiftUI.
- The UI is plain DOM, so component tests run in jsdom in milliseconds and query by accessible
  role and name.
- One language across main process, worker thread, preload and UI means one test runner
  (Vitest) and shared types for everything that crosses a process boundary.
- Node's `worker_threads` gives a real worker thread for label changes (see
  [0004](0004-label-changes-on-a-worker-thread.md)) that the same test runner can start.

## Consequences

- The app bundles Chromium: roughly 250 MB on disk and more memory than a native app. Accepted
  for a personal tool.
- It is not a native AppKit interface. The custom dark theme makes that mostly moot; the window
  uses the native title-bar inset and the standard macOS menu and shortcuts.
- Electron's security defaults must be kept on deliberately: the renderer is sandboxed with
  context isolation, has no Node access, cannot navigate or open windows, and talks to the main
  process only through the small typed bridge in `src/preload/index.ts`. An end-to-end test
  asserts this.
- Modules outside the two composition roots (`src/main/index.ts`, `src/renderer/src/main.tsx`)
  must not import Electron, so they stay testable without it.
