# Architecture decision records

Each file records one decision: the situation, what was chosen, and what follows from it.
Records are numbered in the order they were made and are not edited after the fact — a decision
that changes gets a new record that supersedes the old one.

| #                                                        | Decision                                                         | Status   |
| -------------------------------------------------------- | ---------------------------------------------------------------- | -------- |
| [0001](0001-record-architecture-decisions.md)            | Record architecture decisions                                    | Accepted |
| [0002](0002-electron-typescript-react.md)                | Build on Electron, TypeScript and React                          | Accepted |
| [0003](0003-testing-strategy.md)                         | Test at four levels against a fake Gmail server                  | Accepted |
| [0004](0004-label-changes-on-a-worker-thread.md)         | Apply label changes on a worker thread, backed by a journal      | Accepted |
| [0005](0005-optimistic-removal-and-the-no-shift-rule.md) | Remove rows optimistically and never shift them under the cursor | Accepted |
| [0006](0006-gmail-access-and-token-storage.md)           | Talk to Gmail over REST with a bring-your-own OAuth client       | Accepted |
| [0007](0007-multiple-accounts.md)                        | Support several accounts with one store and account-scoped jobs  | Accepted |
| [0008](0008-messages-labels-and-stars.md)                | List messages, not threads; whack and star are label changes     | Accepted |

To add one, copy the layout of an existing record, give it the next number, and add it to this table.
