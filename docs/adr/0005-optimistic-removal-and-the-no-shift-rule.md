# 0005 — Remove rows optimistically and never shift them under the cursor

- Status: Accepted
- Date: 2026-12-01

## Context

The whole interaction is: single-click anywhere on an email and it is gone. There is no
confirmation and no selection step. Two things follow.

First, the click must feel instant, so the UI cannot wait for Gmail.

Second, a destructive action on a single click makes the interface unusually sensitive to
misclicks. The user needs to be told, before clicking, that the click is destructive. And rows
must not move unexpectedly: if a new email is inserted at the top of the list a moment before a
click lands, the click whacks the wrong email.

## Decision

**Optimistic removal.** On click the renderer removes the row in the same event handler, keeps
the email in a per-account "limbo" map, and sends the job to the main process. When the worker
reports `done` the limbo entry is dropped. When it reports `failed` the email is put back at
its sorted position and a toast explains why. Loaded pages are filtered against limbo, so a
refresh cannot bring back an email whose job is still pending.

**Signalling destructiveness.**

- Over the whack target the pointer becomes a red mallet (a custom SVG cursor, with `crosshair`
  as fallback). The star button keeps the ordinary pointer, so the two actions feel different
  before the click.
- On hover and keyboard focus the row turns danger-red and shows a "WHACK" chip.
- The danger red (`--danger`) is reserved for this; nothing else in the UI uses it.

**The no-shift rule.** Rows only move as a direct result of the user's own action.

- User-initiated loads (first load, refresh button, ⌘R, the "N new — refresh" pill) replace the
  list.
- Background loads — the automatic top-up when the list runs low, and the top-up when
  switching back to an already loaded account — run in `refill` mode: emails older than the
  last visible row are appended below; anything newer is **not inserted** and is counted in a
  "▲ N new — refresh" pill instead.
- There is no periodic auto-refresh.

## Alternatives considered

- **Confirmation dialog or undo toast.** A confirmation defeats the purpose. Undo is not
  required because nothing is deleted: a whacked email keeps living under the `whacked` label
  in Gmail, which is the undo. An in-app undo may be added later without changing this design.
- **A short click cooldown after each whack** to guard against double-clicks hitting the next
  row. Rejected: clicking repeatedly in one spot to clear the list is the intended way to use
  the app.
- **Whack on mouse-down.** Faster by a few milliseconds, but a click is cancellable (press,
  drag away, release) and is what "single-click" means on every platform.

## Consequences

- The one exception to the no-shift rule is a failed job: its row is re-inserted, because
  hiding an email that is in fact still in the inbox would be worse. This is rare.
- New mail does not appear by itself; the user refreshes. That is a deliberate trade for click
  safety.
- The reducer (`src/renderer/src/state/app-state.ts`) owns these rules and is where they are
  tested; components stay thin.
- Custom cursors are capped by Chromium at 128 px and silently fall back when the image fails
  to load, so an end-to-end test checks that the cursor image actually decodes.
