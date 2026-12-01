# 0006 — Talk to Gmail over REST with a bring-your-own OAuth client

- Status: Accepted
- Date: 2026-12-01

## Context

The app needs to list inbox messages, read their headers, create a label and change labels on
messages, for one or more Gmail accounts, from a desktop app.

## Decision

**Gmail REST API over `fetch`, no SDK.** The app makes six kinds of call (profile, list
messages, get message metadata, list labels, create label, modify message). A hand-written
client (`src/main/gmail/gmail-client.ts`, about 150 lines) covers them, runs unchanged in the
main process, the worker thread and the tests, and takes `fetch` as an argument. The official
`googleapis` package would add tens of megabytes and its own auth machinery for no gain. IMAP
was not considered seriously: labels map awkwardly onto IMAP folders.

**OAuth 2.0 for installed apps: authorization code with PKCE and a loopback redirect.**
Sign-in opens Google's consent page in the system browser and receives the redirect on a
one-shot HTTP server bound to `127.0.0.1` on a random port. The `state` parameter is checked;
requests with the wrong state are ignored rather than ending the attempt. The app never sees
the Google password and embeds no browser for login.

**Scope: `gmail.modify` only.** It allows reading mail and changing and creating labels. It
does not allow permanent deletion, and the app has no code that sends mail.

**Bring your own OAuth client.** The user creates a "Desktop app" OAuth client in their own
Google Cloud project and enters its ID and secret on first run (or supplies them through
`WHACK_GOOGLE_CLIENT_ID` / `WHACK_GOOGLE_CLIENT_SECRET`). Shipping a shared client would
require Google's verification for a restricted scope, including a paid security assessment,
which is out of proportion for a personal tool.

**Tokens are encrypted at rest with the macOS Keychain.** `accounts.json` in the app's data
directory holds the account list; refresh tokens, access tokens and the client secret inside
it are encrypted with Electron `safeStorage`, whose key lives in the Keychain. The file is
written with mode `0600`. Only the main thread reads it; the worker thread and the renderer
never see a refresh token.

## Consequences

- First-time setup takes a few minutes in Google Cloud Console
  ([docs/setup-google-oauth.md](../setup-google-oauth.md)). This is the main usability cost of
  the design.
- An OAuth client left in Google's "Testing" state issues refresh tokens that expire after
  about a week, so the user is asked to sign in again. The app handles that with a
  "Sign in again" prompt; the setup guide explains how to avoid it.
- A "Desktop app" client secret is not confidential in Google's model, but it is still stored
  encrypted and never logged.
- Global `fetch` in the main process does not use the system proxy configuration. Acceptable
  for now; a proxy-aware fetch can be injected in `src/main/index.ts` if it is ever needed.
- Removing an account deletes its tokens locally but does not revoke the grant at Google; the
  user guide says where to revoke it.
