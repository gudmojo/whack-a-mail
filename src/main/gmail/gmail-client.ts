import { errorMessage } from '../util/errors';

/** System label ids defined by Gmail. */
export const INBOX_LABEL = 'INBOX';
export const STARRED_LABEL = 'STARRED';
export const UNREAD_LABEL = 'UNREAD';

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

/** Gmail answered with an error status. */
export class GmailError extends Error {
  readonly retryable: boolean;

  constructor(
    readonly status: number,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = 'GmailError';
    this.retryable =
      status === 429 || status >= 500 || (status === 403 && RATE_LIMIT_REASONS.has(reason ?? ''));
  }
}

/** Gmail could not be reached at all (offline, DNS, connection reset). Always worth retrying. */
export class GmailNetworkError extends Error {
  readonly retryable = true;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GmailNetworkError';
  }
}

export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  /** Epoch milliseconds, as a decimal string. */
  internalDate?: string;
  payload?: { headers?: GmailHeader[] };
}

export interface GmailLabel {
  id: string;
  name: string;
  type?: 'system' | 'user';
}

export interface GmailClientOptions {
  /** e.g. https://gmail.googleapis.com */
  baseUrl: string;
  fetch: typeof fetch;
  getAccessToken(options?: { forceRefresh?: boolean }): Promise<string>;
}

/**
 * A minimal Gmail REST client for one account: just the handful of calls this app needs,
 * built on fetch so it runs unchanged in the main process, in the worker thread and in tests.
 */
export class GmailClient {
  constructor(private readonly options: GmailClientOptions) {}

  getProfile(): Promise<{ emailAddress: string }> {
    return this.request('GET', '/profile');
  }

  async listMessageIds(params: {
    labelIds?: string[];
    q?: string;
    maxResults?: number;
    pageToken?: string;
  }): Promise<{ ids: string[]; nextPageToken?: string }> {
    const query = new URLSearchParams();
    for (const labelId of params.labelIds ?? []) query.append('labelIds', labelId);
    if (params.q) query.set('q', params.q);
    if (params.maxResults) query.set('maxResults', String(params.maxResults));
    if (params.pageToken) query.set('pageToken', params.pageToken);
    const body = await this.request<{ messages?: { id: string }[]; nextPageToken?: string }>(
      'GET',
      '/messages',
      { query },
    );
    return { ids: (body.messages ?? []).map((m) => m.id), nextPageToken: body.nextPageToken };
  }

  /** Fetches headers, labels and snippet, without the message body. */
  getMessageMetadata(id: string): Promise<GmailMessage> {
    const query = new URLSearchParams({ format: 'metadata' });
    query.append('metadataHeaders', 'From');
    query.append('metadataHeaders', 'Subject');
    return this.request('GET', `/messages/${encodeURIComponent(id)}`, { query });
  }

  async listLabels(): Promise<GmailLabel[]> {
    const body = await this.request<{ labels?: GmailLabel[] }>('GET', '/labels');
    return body.labels ?? [];
  }

  createLabel(name: string): Promise<GmailLabel> {
    return this.request('POST', '/labels', {
      body: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
    });
  }

  async modifyMessage(
    id: string,
    change: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ): Promise<void> {
    await this.request('POST', `/messages/${encodeURIComponent(id)}/modify`, {
      body: { addLabelIds: change.addLabelIds ?? [], removeLabelIds: change.removeLabelIds ?? [] },
    });
  }

  /**
   * Returns the id of the user label called `name`, creating it when it does not exist.
   * Gmail treats label names case-insensitively, so "Whacked" matches "whacked".
   */
  async ensureLabel(name: string): Promise<string> {
    const find = async (): Promise<string | undefined> => {
      const wanted = name.toLowerCase();
      return (await this.listLabels()).find((label) => label.name.toLowerCase() === wanted)?.id;
    };
    const existing = await find();
    if (existing) return existing;
    try {
      return (await this.createLabel(name)).id;
    } catch (err) {
      // 409: another client created it between our list and create.
      if (err instanceof GmailError && err.status === 409) {
        const raced = await find();
        if (raced) return raced;
      }
      throw err;
    }
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    init: { query?: URLSearchParams; body?: unknown } = {},
  ): Promise<T> {
    const queryString = init.query?.toString();
    const url = `${this.options.baseUrl}/gmail/v1/users/me${path}${queryString ? `?${queryString}` : ''}`;

    let forceRefresh = false;
    for (;;) {
      const token = await this.options.getAccessToken({ forceRefresh });
      let res: Response;
      try {
        res = await this.options.fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
      } catch (cause) {
        throw new GmailNetworkError(`Could not reach Gmail: ${errorMessage(cause)}`, { cause });
      }

      // A rejected token gets exactly one retry with a freshly refreshed one.
      if (res.status === 401 && !forceRefresh) {
        forceRefresh = true;
        continue;
      }
      if (!res.ok) throw await toGmailError(res);
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    }
  }
}

async function toGmailError(res: Response): Promise<GmailError> {
  let message = `Gmail request failed (HTTP ${res.status}).`;
  let reason: string | undefined;
  try {
    const body = (await res.json()) as {
      error?: { message?: string; errors?: { reason?: string }[]; status?: string };
    };
    if (body.error?.message) message = body.error.message;
    reason = body.error?.errors?.[0]?.reason;
  } catch {
    // Not JSON; keep the generic message.
  }
  return new GmailError(res.status, message, reason);
}
