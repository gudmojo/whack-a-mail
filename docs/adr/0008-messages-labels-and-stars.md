# 0008 — List messages, not threads; whack and star are label changes

- Status: Accepted
- Date: 2026-12-01

## Context

Gmail groups messages into threads, and its own inbox lists threads. The requirement describes
"a list of emails" where one click removes the inbox label and adds a label called `whacked`,
and a star button that stars the email, with starred emails hidden from the view.

## Decision

**The list shows individual messages**, newest first, each with sender, subject, Gmail's
preview snippet and received time. A whack or a star applies to that one message
(`users.messages.modify`).

**Whack** = remove `INBOX`, add the user label `whacked`. The label is created on first use,
matched case-insensitively if it already exists, and shown in Gmail's label list. Nothing is
deleted or trashed, and the read/unread state is left as it is.

**Star** = add `STARRED`. The `INBOX` label stays. The email disappears from the list because
the list is defined as _inbox mail that is not starred_: the query is `labelIds=INBOX` with
`q=-is:starred`, and each fetched message's own labels are checked again in case the listing
lags behind a recent change.

**The list is one page at a time** (50 messages). As it is whacked down it is topped up from
Gmail; there is no scrolling through the entire mailbox.

## Alternatives considered

- **Threads.** Closer to Gmail's own view, and one click would clear a whole conversation. But
  the row would have to summarise several messages, a thread can be partly in the inbox, and
  "the email" in the requirement reads as a single message. Whacking a message can leave its
  siblings in the inbox; they appear as their own rows and can be whacked too.
- **Archive without a label.** Simply removing `INBOX` would work, but the `whacked` label is
  what makes the action reviewable and reversible: everything the app has done is one click
  away in Gmail.
- **Star and also archive.** Not what was asked. Starring is the "keep this, I will deal with
  it" action; the email stays in the Gmail inbox, just not in this app's list.

## Consequences

- Starred emails are invisible in the app. To see them, use Gmail's Starred view; unstarring
  there brings them back into the app's list while they are still in the inbox.
- In Gmail's threaded inbox, a conversation stays visible until all its messages are whacked.
- The label name is a constant (`whackedLabelName` in `src/main/config.ts`), not yet a user
  setting.
- Undoing a whack is done in Gmail: open the `whacked` label and move the email back to the
  inbox.
