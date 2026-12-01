# 0007 — Support several accounts with one store and account-scoped jobs

- Status: Accepted
- Date: 2026-12-01

## Context

The app must work with more than one Gmail account and let the user switch between them. Label
jobs are asynchronous, so jobs for one account will often still be running after the user has
switched to another.

## Decision

- **An account is identified by its lower-cased email address**, taken from Gmail's profile
  endpoint right after sign-in. Signing in again with the same address replaces that account's
  tokens instead of creating a duplicate.
- **One `AccountStore`** persists all accounts, their encrypted tokens and which account is
  active. The active account survives restarts.
- **Everything below the UI is keyed by account id.** A label job is
  `{ accountId, messageId, action }`. The worker keeps one Gmail client and one cached
  `whacked` label id per account, and asks for tokens per account. The fake Gmail server
  enforces the separation in tests: a token only reaches its own mailbox.
- **There is one worker thread and one queue for all accounts.** Jobs for an account keep
  running after the user switches away. The switcher shows a badge with each account's pending
  count.
- **The renderer keeps an inbox state per account**, so switching back is instant and shows
  the list as it was left, including rows removed while their jobs are pending. Switching to an
  already loaded account tops it up in `refill` mode
  ([0005](0005-optimistic-removal-and-the-no-shift-rule.md)).
- **One OAuth client serves all accounts.** Adding an account runs the same sign-in flow with
  Google's account chooser.
- **Each account gets a stable colour** derived from its address. It tints the title bar, the
  switcher and the status dot, so it is visible at a glance which mailbox a click will hit —
  which matters when clicks are destructive.
- **Removing an account** asks for a second click, then drops its tokens and its pending jobs.
  The confirmation says how many jobs will be dropped.

## Alternatives considered

- **A unified inbox across accounts.** More convenient for triage, but it hides which mailbox a
  row belongs to at the moment of a destructive click, and it complicates paging. Left out.
- **A worker thread per account.** Isolation between accounts, but more moving parts, and the
  queue is not CPU-bound. One queue with per-account state is enough.

## Consequences

- ⌘1…⌘9 switch to the first nine accounts; more than nine are reachable only through the menu.
- A burst of jobs on one account can delay another account's jobs slightly, since they share
  four slots. Not worth per-account fairness yet.
- Token refresh is deduplicated per account in `TokenManager`, so many concurrent jobs for one
  account cause one refresh.
