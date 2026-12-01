/**
 * An in-memory stand-in for the Gmail REST API and Google's OAuth endpoints, served over real
 * HTTP on 127.0.0.1. The unit, integration and end-to-end suites — and `npm run demo` — all run
 * against it, so no test ever touches a real mailbox.
 *
 * It implements only what Whack-a-Mail calls: profile, message list/get/modify, label
 * list/create, the OAuth authorization redirect and the token endpoint.
 *
 * Keep this file self-contained and free of TypeScript-only runtime syntax (enums, parameter
 * properties): `scripts/demo.ts` loads it with Node's built-in type stripping.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeMessageInit {
  id?: string;
  from?: string;
  subject?: string;
  snippet?: string;
  /** Received time in epoch milliseconds. */
  date?: number;
  labelIds?: string[];
}

export interface FakeMessage {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  internalDate: number;
  labelIds: string[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  /** The mailbox the bearer token belongs to, when the request was authenticated. */
  account?: string;
}

export interface RequestMatcher {
  method?: string;
  path?: RegExp;
}

/** `drop` closes the connection without answering, like a network failure. */
export type FaultResponse = { status: number; reason?: string; message?: string } | 'drop';

interface Mailbox {
  email: string;
  messages: Map<string, FakeMessage>;
  /** User labels: id → name. */
  labels: Map<string, string>;
  refreshToken: string;
  refreshRevoked: boolean;
}

interface Fault {
  matcher: RequestMatcher;
  response: FaultResponse;
  remaining: number;
}

const SYSTEM_LABELS = ['INBOX', 'STARRED', 'UNREAD', 'IMPORTANT', 'SENT', 'DRAFT', 'TRASH', 'SPAM'];
const API_PREFIX = '/gmail/v1/users/me';

function matches(matcher: RequestMatcher, request: RecordedRequest): boolean {
  if (matcher.method && matcher.method !== request.method) return false;
  if (matcher.path && !matcher.path.test(request.path)) return false;
  return true;
}

export class FakeGmailServer {
  /** Every request received, in order. */
  readonly requests: RecordedRequest[] = [];

  private server: Server;
  private mailboxes = new Map<string, Mailbox>();
  private accessTokens = new Map<string, string>();
  private authCodes = new Map<string, string>();
  private signInQueue: string[] = [];
  private faults: Fault[] = [];
  private delays: { matcher: RequestMatcher; ms: number }[] = [];
  private counter = 0;

  private constructor(server: Server) {
    this.server = server;
  }

  static async start(): Promise<FakeGmailServer> {
    const server = createServer();
    const fake = new FakeGmailServer(server);
    server.on('request', (req, res) => {
      fake.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(String(err));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return fake;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  get authUrl(): string {
    return `${this.url}/o/oauth2/v2/auth`;
  }

  get tokenUrl(): string {
    return `${this.url}/token`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  // ── Arranging state ────────────────────────────────────────────────────

  addAccount(email: string, messages: FakeMessageInit[] = []): void {
    this.mailboxes.set(email, {
      email,
      messages: new Map(),
      labels: new Map(),
      refreshToken: `refresh-${email}`,
      refreshRevoked: false,
    });
    for (const init of messages) this.addMessage(email, init);
  }

  addMessage(email: string, init: FakeMessageInit = {}): FakeMessage {
    const n = ++this.counter;
    const id = init.id ?? `msg${n.toString(16).padStart(6, '0')}`;
    const message: FakeMessage = {
      id,
      threadId: `thread-${id}`,
      from: init.from ?? `Sender ${n} <sender${n}@example.com>`,
      subject: init.subject ?? `Subject ${n}`,
      snippet: init.snippet ?? `Preview text for message ${n}`,
      internalDate: init.date ?? Date.now() - n * 60_000,
      labelIds: [...(init.labelIds ?? ['INBOX', 'UNREAD'])],
    };
    this.mailbox(email).messages.set(id, message);
    return message;
  }

  addLabel(email: string, name: string): string {
    const id = `Label_${++this.counter}`;
    this.mailbox(email).labels.set(id, name);
    return id;
  }

  deleteLabel(email: string, name: string): void {
    const box = this.mailbox(email);
    for (const [id, labelName] of box.labels) {
      if (labelName !== name) continue;
      box.labels.delete(id);
      for (const message of box.messages.values()) {
        message.labelIds = message.labelIds.filter((labelId) => labelId !== id);
      }
    }
  }

  deleteMessage(email: string, id: string): void {
    this.mailbox(email).messages.delete(id);
  }

  /** Issues an access token the server will accept for `email`. */
  accessTokenFor(email: string): string {
    this.mailbox(email);
    const token = `access-${email}-${++this.counter}`;
    this.accessTokens.set(token, email);
    return token;
  }

  refreshTokenFor(email: string): string {
    return this.mailbox(email).refreshToken;
  }

  /** Makes every access token issued so far for `email` stop working (they "expired"). */
  expireAccessTokens(email: string): void {
    for (const [token, owner] of this.accessTokens) {
      if (owner === email) this.accessTokens.delete(token);
    }
  }

  /** The refresh token stops working, as if access was revoked in the Google account. */
  revokeRefreshToken(email: string): void {
    this.mailbox(email).refreshRevoked = true;
  }

  /** The next visit to the authorization URL signs in as `email`. */
  queueSignIn(email: string): void {
    this.mailbox(email);
    this.signInQueue.push(email);
  }

  /** The next `times` matching requests get `response` instead of being handled. */
  failNext(matcher: RequestMatcher, response: FaultResponse, times = 1): void {
    this.faults.push({ matcher, response, remaining: times });
  }

  clearFaults(): void {
    this.faults = [];
  }

  /** Matching requests are answered only after `ms` milliseconds. */
  setDelay(matcher: RequestMatcher, ms: number): void {
    this.delays.push({ matcher, ms });
  }

  // ── Inspecting state ───────────────────────────────────────────────────

  message(email: string, id: string): FakeMessage | undefined {
    return this.mailbox(email).messages.get(id);
  }

  messages(email: string): FakeMessage[] {
    return [...this.mailbox(email).messages.values()].sort((a, b) => b.internalDate - a.internalDate);
  }

  labelId(email: string, name: string): string | undefined {
    for (const [id, labelName] of this.mailbox(email).labels) {
      if (labelName === name) return id;
    }
    return undefined;
  }

  /** The labels on a message with user label ids resolved to names, sorted. */
  labelNames(email: string, messageId: string): string[] {
    const box = this.mailbox(email);
    const message = box.messages.get(messageId);
    if (!message) return [];
    return message.labelIds.map((id) => box.labels.get(id) ?? id).sort();
  }

  requestsMatching(matcher: RequestMatcher): RecordedRequest[] {
    return this.requests.filter((request) => matches(matcher, request));
  }

  // ── Request handling ───────────────────────────────────────────────────

  private mailbox(email: string): Mailbox {
    const box = this.mailboxes.get(email);
    if (!box) throw new Error(`FakeGmailServer: no account ${email}`);
    return box;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url);
    const rawBody = await readBody(req);
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const account = bearer ? this.accessTokens.get(bearer) : undefined;
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: parseBody(rawBody, req.headers['content-type']),
      account,
    };
    this.requests.push(recorded);

    const delay = this.delays.find((d) => matches(d.matcher, recorded));
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay.ms));

    const fault = this.faults.find((f) => f.remaining > 0 && matches(f.matcher, recorded));
    if (fault) {
      fault.remaining--;
      if (fault.response === 'drop') {
        req.socket.destroy();
        return;
      }
      sendError(
        res,
        fault.response.status,
        fault.response.message ?? 'Injected fault',
        fault.response.reason,
      );
      return;
    }

    if (url.pathname === '/o/oauth2/v2/auth' && recorded.method === 'GET') {
      this.handleAuthorize(url, res);
      return;
    }
    if (url.pathname === '/token' && recorded.method === 'POST') {
      this.handleToken(recorded.body as Record<string, string>, res);
      return;
    }
    if (url.pathname.startsWith(API_PREFIX)) {
      if (!account) {
        sendError(res, 401, 'Invalid Credentials', 'authError');
        return;
      }
      this.handleApi(recorded, this.mailbox(account), url.pathname.slice(API_PREFIX.length), res);
      return;
    }
    sendError(res, 404, 'Not Found', 'notFound');
  }

  private handleAuthorize(url: URL, res: ServerResponse): void {
    const redirectUri = url.searchParams.get('redirect_uri');
    const state = url.searchParams.get('state') ?? '';
    const email = this.signInQueue.shift();
    if (!redirectUri) {
      sendError(res, 400, 'redirect_uri is required', 'invalid_request');
      return;
    }
    const target = new URL(redirectUri);
    target.searchParams.set('state', state);
    if (email) {
      const code = `code-${++this.counter}`;
      this.authCodes.set(code, email);
      target.searchParams.set('code', code);
    } else {
      // Nobody queued a sign-in: behave like a user pressing "Cancel" on the consent page.
      target.searchParams.set('error', 'access_denied');
    }
    res.writeHead(302, { location: target.toString() }).end();
  }

  private handleToken(form: Record<string, string>, res: ServerResponse): void {
    const oauthError = (error: string, description: string): void => {
      res
        .writeHead(400, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error, error_description: description }));
    };

    let email: string | undefined;
    if (form.grant_type === 'authorization_code') {
      email = this.authCodes.get(form.code ?? '');
      this.authCodes.delete(form.code ?? '');
      if (!email || !form.code_verifier) {
        oauthError('invalid_grant', 'Bad authorization code.');
        return;
      }
    } else if (form.grant_type === 'refresh_token') {
      const box = [...this.mailboxes.values()].find((b) => b.refreshToken === form.refresh_token);
      if (!box || box.refreshRevoked) {
        oauthError('invalid_grant', 'Token has been expired or revoked.');
        return;
      }
      email = box.email;
    } else {
      oauthError('unsupported_grant_type', 'Unsupported grant type.');
      return;
    }

    const body: Record<string, unknown> = {
      access_token: this.accessTokenFor(email),
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'https://www.googleapis.com/auth/gmail.modify',
    };
    if (form.grant_type === 'authorization_code') body.refresh_token = this.refreshTokenFor(email);
    sendJson(res, 200, body);
  }

  private handleApi(request: RecordedRequest, box: Mailbox, path: string, res: ServerResponse): void {
    const { method, query } = request;

    if (method === 'GET' && path === '/profile') {
      sendJson(res, 200, { emailAddress: box.email, messagesTotal: box.messages.size });
      return;
    }

    if (method === 'GET' && path === '/labels') {
      sendJson(res, 200, {
        labels: [
          ...SYSTEM_LABELS.map((id) => ({ id, name: id, type: 'system' })),
          ...[...box.labels].map(([id, name]) => ({ id, name, type: 'user' })),
        ],
      });
      return;
    }

    if (method === 'POST' && path === '/labels') {
      const name = String((request.body as { name?: unknown } | undefined)?.name ?? '').trim();
      if (!name) {
        sendError(res, 400, 'Invalid label name', 'invalidArgument');
        return;
      }
      const taken = [...box.labels.values()].some(
        (existing) => existing.toLowerCase() === name.toLowerCase(),
      );
      if (taken) {
        sendError(res, 409, 'Label name exists or conflicts', 'aborted');
        return;
      }
      const id = `Label_${++this.counter}`;
      box.labels.set(id, name);
      sendJson(res, 200, { id, name, type: 'user' });
      return;
    }

    if (method === 'GET' && path === '/messages') {
      const wantedLabels = query.getAll('labelIds');
      const excludeStarred = (query.get('q') ?? '').split(/\s+/).includes('-is:starred');
      const all = [...box.messages.values()]
        .filter((m) => wantedLabels.every((label) => m.labelIds.includes(label)))
        .filter((m) => !(excludeStarred && m.labelIds.includes('STARRED')))
        .sort((a, b) => b.internalDate - a.internalDate);
      const max = Number(query.get('maxResults') ?? 100);
      const offset = Number(query.get('pageToken') ?? 0);
      const page = all.slice(offset, offset + max);
      const body: Record<string, unknown> = {
        messages: page.map((m) => ({ id: m.id, threadId: m.threadId })),
        resultSizeEstimate: all.length,
      };
      if (offset + max < all.length) body.nextPageToken = String(offset + max);
      sendJson(res, 200, body);
      return;
    }

    const modify = /^\/messages\/([^/]+)\/modify$/.exec(path);
    if (method === 'POST' && modify) {
      const message = box.messages.get(decodeURIComponent(modify[1] as string));
      if (!message) {
        sendError(res, 404, 'Requested entity was not found.', 'notFound');
        return;
      }
      const body = (request.body ?? {}) as { addLabelIds?: string[]; removeLabelIds?: string[] };
      const add = body.addLabelIds ?? [];
      const remove = body.removeLabelIds ?? [];
      const unknown = [...add, ...remove].find((id) => !SYSTEM_LABELS.includes(id) && !box.labels.has(id));
      if (unknown) {
        sendError(res, 400, `Invalid label: ${unknown}`, 'invalidArgument');
        return;
      }
      const labels = new Set(message.labelIds);
      for (const id of remove) labels.delete(id);
      for (const id of add) labels.add(id);
      message.labelIds = [...labels];
      sendJson(res, 200, { id: message.id, threadId: message.threadId, labelIds: message.labelIds });
      return;
    }

    const get = /^\/messages\/([^/]+)$/.exec(path);
    if (method === 'GET' && get) {
      const message = box.messages.get(decodeURIComponent(get[1] as string));
      if (!message) {
        sendError(res, 404, 'Requested entity was not found.', 'notFound');
        return;
      }
      sendJson(res, 200, {
        id: message.id,
        threadId: message.threadId,
        labelIds: message.labelIds,
        // Gmail HTML-escapes snippets.
        snippet: message.snippet.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '&#39;'),
        internalDate: String(message.internalDate),
        payload: {
          headers: [
            { name: 'From', value: message.from },
            { name: 'Subject', value: message.subject },
          ],
        },
      });
      return;
    }

    sendError(res, 404, 'Not Found', 'notFound');
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseBody(raw: string, contentType: string | undefined): unknown {
  if (!raw) return undefined;
  if (contentType?.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, message: string, reason = 'backendError'): void {
  sendJson(res, status, {
    error: { code: status, message, errors: [{ message, domain: 'global', reason }] },
  });
}
