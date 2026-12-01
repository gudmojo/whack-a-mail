import type { EmailSummary, InboxPage } from '../../shared/types';
import { mapWithConcurrency } from '../util/concurrency';
import { GmailError, INBOX_LABEL, STARRED_LABEL, type GmailClient } from './gmail-client';
import { toEmailSummary } from './parse';

/** Starred emails are hidden from the list, so Gmail is asked to leave them out. */
export const INBOX_QUERY = '-is:starred';

const MAX_PAGES = 5;

export interface FetchInboxOptions {
  pageSize: number;
  /** Message ids with a label job still pending; they are already gone as far as the user is concerned. */
  hiddenIds?: ReadonlySet<string>;
  concurrency?: number;
}

/**
 * Loads the newest inbox emails that are neither starred nor waiting on a pending label job,
 * newest first.
 */
export async function fetchInbox(
  client: Pick<GmailClient, 'listMessageIds' | 'getMessageMetadata'>,
  options: FetchInboxOptions,
): Promise<InboxPage> {
  const hidden = options.hiddenIds ?? new Set<string>();

  // Usually one page. When many pending jobs hide most of a page (a burst of whacks while
  // offline, say), keep paging so the list does not come back empty while Gmail has more.
  const candidates: string[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const page = await client.listMessageIds({
      labelIds: [INBOX_LABEL],
      q: INBOX_QUERY,
      maxResults: options.pageSize,
      pageToken,
    });
    candidates.push(...page.ids.filter((id) => !hidden.has(id)));
    pageToken = page.nextPageToken;
    pages++;
  } while (pageToken && candidates.length < options.pageSize && pages < MAX_PAGES);

  const visibleIds = candidates.slice(0, options.pageSize);
  const hasMore = Boolean(pageToken) || candidates.length > visibleIds.length;
  const messages = await mapWithConcurrency(visibleIds, options.concurrency ?? 8, async (id) => {
    try {
      return await client.getMessageMetadata(id);
    } catch (err) {
      // Deleted between the list call and this one.
      if (err instanceof GmailError && err.status === 404) return undefined;
      throw err;
    }
  });

  const emails: EmailSummary[] = [];
  for (const message of messages) {
    if (!message) continue;
    // The list call can lag behind label changes made a moment ago; trust the message's own labels.
    const labels = message.labelIds ?? [];
    if (!labels.includes(INBOX_LABEL) || labels.includes(STARRED_LABEL)) continue;
    emails.push(toEmailSummary(message));
  }
  emails.sort((a, b) => b.receivedAt - a.receivedAt);

  return { emails, hasMore };
}
