# Whack-a-Mail user guide

Whack-a-Mail shows your Gmail inbox as a plain list and gives you one fast move: click an
email and it leaves the inbox. This guide covers installing it, using it, and what it does to
your mail.

- [Installing the app](#installing-the-app)
- [First run](#first-run)
- [The inbox](#the-inbox)
- [List and tiles](#list-and-tiles)
- [Whacking an email](#whacking-an-email)
- [Starring an email](#starring-an-email)
- [Undoing](#undoing)
- [Several accounts](#several-accounts)
- [New mail and refreshing](#new-mail-and-refreshing)
- [Offline, slow connections and quitting](#offline-slow-connections-and-quitting)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [What the app stores and what it can access](#what-the-app-stores-and-what-it-can-access)
- [Troubleshooting](#troubleshooting)

## Installing the app

Whack-a-Mail is built from source. You need macOS and Node.js 22.18 or newer.

```bash
npm install
```

To just look around with made-up mail and no Google account:

```bash
npm run demo
```

To run it for real from the project folder:

```bash
npm run dev
```

To build an app you can keep in your Applications folder:

```bash
npm run dist
```

Open the `.dmg` in `dist/` and drag Whack-a-Mail to Applications. The build is not signed
with an Apple developer certificate. An app you built on your own Mac opens normally; if you
copy it to another Mac, macOS will refuse it on first launch until you allow it under
**System Settings → Privacy & Security → Open Anyway**.

## First run

1. **Bring your Google OAuth client.** The first screen asks for a client ID and a client
   secret. Getting them takes about five minutes and is described step by step in
   [setup-google-oauth.md](setup-google-oauth.md). Paste both and click **Save OAuth client**.
2. **Connect Gmail.** Click **Connect Gmail account**. Your browser opens Google's sign-in
   page. Pick the account and allow access, then return to the app. Click **Cancel** in the
   app if you change your mind.

The app asks Google for permission to read your mail and to change and create labels. It
cannot send mail or permanently delete anything.

## The inbox

![The account switcher open over the inbox](images/account-switcher.png)

Each row is one email in your inbox, newest first:

| Part              | Shows                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| ☆                 | The star button                                                                                                              |
| Sender            | The sender's name, or address if there is no name. Hover to see the address.                                                 |
| Subject — preview | The subject, then the start of the message                                                                                   |
| Date / time       | The time for today's mail; day, month and time for this year; a full date for older mail. Hover for the exact date and time. |

Unread emails are shown in bold with a brighter date. Reading state is not changed by the app.

The list holds up to 50 emails at a time and is topped up from Gmail as you clear it. The
bottom bar shows how many are in view (`50+` means Gmail has more), how many changes are still
being sent to Gmail, and how many emails you have whacked and starred since opening the app.

Emails are listed individually. A conversation with three messages in the inbox is three rows.

Whack-a-Mail does not open emails. It is for clearing, not reading: read in Gmail, clear here.

## List and tiles

The two buttons next to **⟳** switch between two layouts of the same emails:

- **List view** (☰) is one line per email, as described above.
- **Tile view** (▦) is a grid with one tile per email. A tile shows the sender, the subject on
  up to three lines, and the date and time. It has no preview text. The star is in the tile's
  top left corner; the rest of the tile is the whack target.

Whacking and starring work the same in both. In the tile view the tiles after the one you
clicked each move along one place, so the next email is under the pointer again. The number of
columns follows the width of the window.

The app opens in the layout you used last.

## Whacking an email

**Single-click anywhere on an email**, except on its star.

- The email disappears from the list at once.
- In Gmail, the email loses the **Inbox** label and gains a label called **whacked**. The app
  creates that label the first time it is needed.
- Nothing is deleted. The email is still in **All Mail** and under **whacked**.

The app tells you the click is destructive before you make it: over an email the pointer
becomes a **red mallet**, and the row turns red with a **WHACK** tag.

After a whack, the rows below move up, so the next email is now under the pointer. Clicking
repeatedly in one spot clears the list from that point down. That is the intended way to work
through a pile of mail, and also the thing to be careful with: **a double-click whacks two
emails.**

## Starring an email

**Click the star in front of an email.**

- The email gets Gmail's star and disappears from the list.
- It **stays in your Gmail inbox**. Whack-a-Mail simply does not list starred emails, so
  starring is how you say "keep this one, I will deal with it in Gmail".
- Emails that were already starred in Gmail are not listed either.

## Undoing

There is no undo button in the app. Because a whack only changes labels, you undo it in Gmail:

- **Undo a whack:** in Gmail, open the **whacked** label in the left sidebar, select the email
  and choose **Move to Inbox**. You can remove the whacked label too if you like.
- **Undo a star:** in Gmail, open **Starred** and click the star to remove it. The email shows
  up in Whack-a-Mail again after the next refresh, as long as it is still in the inbox.

The **whacked** label is also a complete record of what the app has done to your mailbox.

## Several accounts

The button at the top right shows the account you are looking at. Click it to:

- **Switch** to another account by clicking it, or press **⌘1** to **⌘9**.
- **Add Gmail account**, which runs the Google sign-in again. Choose a different account in
  the browser.
- **Remove** an account with the ✕ next to it, then confirm with a second click. This deletes
  the account's sign-in from your Mac and drops any changes for it that have not been sent
  yet. It does not change anything in Gmail.

Each account has its own colour, shown on its avatar, in a line under the title bar and in the
dot at the bottom left, so you can tell at a glance which mailbox your clicks will hit.

Whacks and stars keep being sent in the background after you switch away from an account. A
number next to an account in the switcher is how many of its changes are still on their way.

The account you were last using is selected again next time you open the app.

## New mail and refreshing

The list does **not** update by itself. This is deliberate: if new mail slid in at the top
while you were clicking, you would whack the wrong email.

- Click the **⟳** button or press **⌘R** to reload the list.
- When the app notices new mail while topping up the list, it shows a
  **▲ N new — refresh** pill at the top instead of inserting it. Click the pill to load it.

## Offline, slow connections and quitting

Label changes are sent to Gmail in the background by a worker, a few at a time.

- The bottom bar shows **N in flight** while changes are on their way.
- If Gmail cannot be reached, it shows **N in flight · retrying**. The app keeps trying, with
  growing pauses of up to a minute, until the connection returns. Hover the indicator to see
  the reason.
- You can keep whacking while offline. The changes are queued.
- **Quitting is safe.** Unsent changes are saved on your Mac and sent the next time you open
  the app. The emails stay hidden in the meantime.
- If Gmail refuses a change for good (for example, access was revoked), the email is put back
  in the list and a message explains why.

## Keyboard shortcuts

| Shortcut        | Action                                       |
| --------------- | -------------------------------------------- |
| ⌘R              | Refresh the inbox                            |
| ⌘1 … ⌘9         | Switch to the first … ninth account          |
| Tab / Shift-Tab | Move between stars and emails                |
| Return or Space | Star or whack the focused item               |
| Esc             | Close the account menu                       |
| ⌘Q              | Quit (unsent changes are kept for next time) |

## What the app stores and what it can access

**On your Mac**, in `~/Library/Application Support/Whack-a-Mail/`:

- `accounts.json` — your account addresses, and your Google sign-in tokens and OAuth client
  secret, encrypted with a key held in your macOS Keychain.
- `pending-label-jobs.json` — changes not yet confirmed by Gmail (account, message id, and
  whether it is a whack or a star).

The same folder holds the app's browser storage, which keeps one setting: whether you last
used the list or the tile view.

No email content is stored on disk. The list is fetched from Gmail each time.

**Network.** The app talks only to Google: `gmail.googleapis.com` for mail and
`accounts.google.com` / `oauth2.googleapis.com` for sign-in. It loads no fonts, scripts or
analytics from anywhere.

**Permission.** It holds Google's `gmail.modify` permission: read mail, change labels, create
labels. In practice it lists inbox messages, reads their sender, subject and preview, creates
the `whacked` label, and adds or removes `INBOX`, `whacked` and `STARRED` on messages you
click.

**Removing everything.** Remove each account in the app, delete the folder above, and revoke
the app at <https://myaccount.google.com/permissions>.

## Troubleshooting

**"Could not load the inbox" with a Sign in again button.** Google has expired or revoked the
sign-in. Click the button. If this happens every week, see "Signing in again after a week" in
[setup-google-oauth.md](setup-google-oauth.md#things-to-know).

**"Could not load the inbox … Could not reach Gmail".** You are offline, or Gmail is
unreachable. Click **Try again** when the connection is back.

**Sign-in never finishes.** The browser tab must be allowed to redirect to
`http://127.0.0.1:<port>`; some privacy extensions block that. The app waits five minutes and
then gives up. Click **Cancel** and try again, in another browser if needed.

**"Sign-in failed: Access was denied in the browser."** You clicked Cancel on Google's page,
or the account is not on your OAuth client's test user list. See
[setup-google-oauth.md](setup-google-oauth.md#things-to-know).

**An email came back with "Could not whack …".** Gmail rejected the change; the message shows
Gmail's reason. The email is unchanged in Gmail.

**A whacked email is still in my Gmail inbox.** Check the bottom bar: if it shows "in flight",
the change has not been sent yet. If the email is part of a conversation, Gmail keeps the
conversation in the inbox until all of its messages are whacked.

**I whacked something by mistake.** See [Undoing](#undoing).

**"N in flight · retrying" never clears.** Hover it to see the reason. If you are online and
the reason mentions rate limits, wait a few minutes. Quitting and reopening the app is safe and
restarts the queue.

**I deleted the `whacked` label in Gmail.** The app creates it again on the next whack.
Deleting the label does not move those emails back to the inbox.
