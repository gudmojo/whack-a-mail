# 0001 — Record architecture decisions

- Status: Accepted
- Date: 2026-12-01

## Context

Whack-a-Mail is small, but several of its choices are not obvious from the code alone: why
Electron rather than a native app, why label changes go through a worker thread, why the inbox
refuses to insert new mail above the cursor. Without a record, the next person (or coding agent)
to touch the project has to guess whether a choice was deliberate.

## Decision

Keep architecture decision records in `docs/adr/`, one Markdown file per decision, numbered in
order. Each record states the context, the decision, the alternatives that were weighed, and the
consequences. Records are immutable once accepted; a changed decision gets a new record that
names the one it supersedes.

## Consequences

- Design changes that contradict a record must add a new record in the same change.
- `CLAUDE.md` points here, so coding agents read the reasoning before altering the design.
- The records cost a few minutes each and are only worth it for decisions that are expensive to
  reverse or easy to undo by accident. Routine implementation choices do not get one.
