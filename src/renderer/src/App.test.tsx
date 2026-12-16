import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fail } from '../../shared/types';
import { App } from './App';
import { ADA, BOB, createFakeApi, email, type FakeApiOptions } from './test/fake-api';

function renderApp(options: FakeApiOptions = {}) {
  const fake = createFakeApi(options);
  render(<App api={fake.api} />);
  return fake;
}

const whackButton = (subject: string): HTMLElement =>
  screen.getByRole('button', { name: new RegExp(`^Whack email from .+: ${subject}$`) });
const starButton = (subject: string): HTMLElement =>
  screen.getByRole('button', { name: new RegExp(`^Star email from .+: ${subject}$`) });
const queryRow = (subject: string): HTMLElement | null =>
  screen.queryByRole('button', { name: new RegExp(`^Whack email from .+: ${subject}$`) });
const rows = (): HTMLElement[] => screen.queryAllByTestId('email-row');

/** One account with three emails: Alpha (newest), Beta, Gamma. */
function threeEmails(): FakeApiOptions {
  const now = Date.now();
  return {
    accounts: [ADA],
    inboxes: {
      [ADA.id]: {
        hasMore: false,
        emails: [
          email({ id: 'alpha', subject: 'Alpha', receivedAt: now - 1_000, unread: true }),
          email({ id: 'beta', subject: 'Beta', receivedAt: now - 2_000 }),
          email({ id: 'gamma', subject: 'Gamma', receivedAt: now - 3_000 }),
        ],
      },
    },
  };
}

describe('inbox list', () => {
  it('shows sender, subject, preview text and date/time for each email', async () => {
    const receivedAt = Date.UTC(2026, 10, 28, 14, 32);
    renderApp({
      accounts: [ADA],
      inboxes: {
        [ADA.id]: {
          hasMore: false,
          emails: [
            email({
              id: 'm1',
              from: { name: 'Jane Doe', email: 'jane@example.com' },
              subject: 'Lunch on Friday?',
              snippet: 'Are you free around noon',
              receivedAt,
            }),
          ],
        },
      },
    });

    const row = await screen.findByTestId('email-row');
    expect(within(row).getByText('Jane Doe')).toBeInTheDocument();
    expect(within(row).getByText('Lunch on Friday?')).toBeInTheDocument();
    expect(within(row).getByText('Are you free around noon')).toBeInTheDocument();
    const time = row.querySelector('time');
    expect(time).toHaveAttribute('datetime', '2026-11-28T14:32:00.000Z');
    expect(time?.textContent).toMatch(/\d/);
  });

  it('lists emails in the order Gmail returned them and marks unread ones', async () => {
    renderApp(threeEmails());
    await screen.findByText('Alpha');
    expect(rows().map((row) => row.dataset.messageId)).toEqual(['alpha', 'beta', 'gamma']);
    expect(rows()[0]).toHaveClass('is-unread');
    expect(rows()[1]).not.toHaveClass('is-unread');
    expect(screen.getByTestId('visible-count')).toHaveTextContent('3 in view');
  });

  it('celebrates an empty inbox', async () => {
    renderApp({ accounts: [ADA] });
    expect(await screen.findByText('Inbox zero')).toBeInTheDocument();
    expect(screen.getByText('Nothing left to whack.')).toBeInTheDocument();
  });
});

describe('whacking', () => {
  it('removes the email from view immediately on a single click, before Gmail has answered', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Beta');

    fireEvent.click(whackButton('Beta'));

    // No awaiting: the row is gone in the same tick as the click.
    expect(queryRow('Beta')).toBeNull();
    expect(rows().map((row) => row.dataset.messageId)).toEqual(['alpha', 'gamma']);
    expect(fake.api.applyLabelAction).toHaveBeenCalledExactlyOnceWith({
      accountId: ADA.id,
      messageId: 'beta',
      action: 'whack',
    });
    expect(screen.getByTestId('pending-count')).toHaveTextContent('1 in flight');
    expect(screen.getByTestId('score-whacked')).toHaveTextContent('Whacked 1');
  });

  it('whacks wherever in the row the click lands: sender, subject, preview or date', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Alpha');
    const user = userEvent.setup();

    await user.click(within(whackButton('Alpha')).getByText(/^Sender/));
    await user.click(within(whackButton('Beta')).getByText(/^Preview/));
    await user.click(whackButton('Gamma').querySelector('time') as HTMLElement);

    expect(rows()).toHaveLength(0);
    expect(fake.api.applyLabelAction.mock.calls.map(([job]) => `${job.action}:${job.messageId}`)).toEqual([
      'whack:alpha',
      'whack:beta',
      'whack:gamma',
    ]);
  });

  it('marks the whack target, and only it, with the destructive cursor', async () => {
    renderApp(threeEmails());
    await screen.findByText('Alpha');
    // .whack-target carries the mallet cursor and red hover state (see styles/app.css).
    expect(whackButton('Alpha')).toHaveClass('whack-target');
    expect(starButton('Alpha')).not.toHaveClass('whack-target');
    expect(within(whackButton('Alpha')).getByText('Whack')).toHaveClass('whack-chip');
  });

  it('can be driven from the keyboard', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Alpha');
    const user = userEvent.setup();

    whackButton('Alpha').focus();
    await user.keyboard('{Enter}');

    expect(queryRow('Alpha')).toBeNull();
    expect(fake.api.applyLabelAction).toHaveBeenCalledWith({
      accountId: ADA.id,
      messageId: 'alpha',
      action: 'whack',
    });
  });

  it('keeps the email gone once the worker confirms, and clears the in-flight counter', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Beta');
    fireEvent.click(whackButton('Beta'));

    fake.emit({ type: 'done', job: { accountId: ADA.id, messageId: 'beta', action: 'whack' } });

    await waitFor(() => expect(screen.queryByTestId('pending-count')).toBeNull());
    expect(queryRow('Beta')).toBeNull();
  });

  it('puts the email back in place and explains when Gmail rejects the change', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Beta');
    fireEvent.click(whackButton('Beta'));

    fake.emit({
      type: 'failed',
      job: { accountId: ADA.id, messageId: 'beta', action: 'whack' },
      reason: 'Insufficient Permission',
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not whack “Beta”.*Insufficient Permission/,
    );
    expect(rows().map((row) => row.dataset.messageId)).toEqual(['alpha', 'beta', 'gamma']);
    expect(screen.getByTestId('score-whacked')).toHaveTextContent('Whacked 0');
  });

  it('shows that the worker is retrying while Gmail is unreachable', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Beta');
    fireEvent.click(whackButton('Beta'));

    fake.emit({
      type: 'retrying',
      job: { accountId: ADA.id, messageId: 'beta', action: 'whack' },
      attempt: 1,
      delayMs: 1000,
      reason: 'Could not reach Gmail',
    });

    await waitFor(() =>
      expect(screen.getByTestId('pending-count')).toHaveTextContent('1 in flight · retrying'),
    );
    expect(queryRow('Beta')).toBeNull(); // still gone: the job is not lost, only delayed
  });
});

describe('starring', () => {
  it('has a star button in front of every email', async () => {
    renderApp(threeEmails());
    await screen.findByText('Alpha');
    for (const row of rows()) {
      const [first] = within(row).getAllByRole('button');
      expect(first).toHaveAccessibleName(/^Star email from/);
    }
  });

  it('stars and hides the email without whacking it', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Beta');

    fireEvent.click(starButton('Beta'));

    expect(queryRow('Beta')).toBeNull();
    expect(fake.api.applyLabelAction).toHaveBeenCalledExactlyOnceWith({
      accountId: ADA.id,
      messageId: 'beta',
      action: 'star',
    });
    expect(screen.getByTestId('score-starred')).toHaveTextContent('Starred 1');
    expect(screen.getByTestId('score-whacked')).toHaveTextContent('Whacked 0');
  });

  it('puts the email back when starring fails', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Beta');
    fireEvent.click(starButton('Beta'));

    fake.emit({
      type: 'failed',
      job: { accountId: ADA.id, messageId: 'beta', action: 'star' },
      reason: 'Nope',
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not star “Beta”/);
    expect(queryRow('Beta')).not.toBeNull();
  });
});

describe('tile view', () => {
  const tiles = (): HTMLElement[] => screen.queryAllByTestId('email-tile');
  const viewButton = (name: 'List view' | 'Tile view'): HTMLElement => screen.getByRole('button', { name });

  function memoryStorage() {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  }

  it('offers list and tile buttons right after the refresh button, starting with the list', async () => {
    renderApp(threeEmails());
    await screen.findByText('Alpha');

    const switcher = screen.getByRole('group', { name: 'View' });
    expect(screen.getByRole('button', { name: 'Refresh inbox' }).nextElementSibling).toBe(switcher);
    expect(
      within(switcher)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['List view', 'Tile view']);
    expect(viewButton('List view')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('Tile view')).toHaveAttribute('aria-pressed', 'false');
    expect(rows()).toHaveLength(3);
    expect(tiles()).toHaveLength(0);
  });

  it('shows one tile per email, in the same order, with sender, subject and date/time', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Alpha');

    fireEvent.click(viewButton('Tile view'));

    expect(viewButton('Tile view')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('List view')).toHaveAttribute('aria-pressed', 'false');
    expect(rows()).toHaveLength(0);
    expect(tiles().map((tile) => tile.dataset.messageId)).toEqual(['alpha', 'beta', 'gamma']);

    const first = tiles()[0] as HTMLElement;
    expect(within(first).getByText(/^Sender/)).toBeInTheDocument();
    expect(within(first).getByText('Alpha')).toBeInTheDocument();
    expect(first.querySelector('time')?.textContent).toMatch(/\d/);
    expect(first).toHaveClass('is-unread');
    expect(tiles()[1]).not.toHaveClass('is-unread');

    // Same emails, laid out differently: nothing was fetched again.
    expect(fake.api.listInbox).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('visible-count')).toHaveTextContent('3 in view');
  });

  it('whacks and stars from a tile on a single click, with the same destructive marking', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Alpha');
    fireEvent.click(viewButton('Tile view'));

    expect(whackButton('Beta')).toHaveClass('whack-target');
    expect(starButton('Beta')).not.toHaveClass('whack-target');
    expect(within(whackButton('Beta')).getByText('Whack')).toHaveClass('whack-chip');

    fireEvent.click(whackButton('Beta'));
    expect(tiles().map((tile) => tile.dataset.messageId)).toEqual(['alpha', 'gamma']);

    fireEvent.click(starButton('Gamma'));
    expect(tiles().map((tile) => tile.dataset.messageId)).toEqual(['alpha']);

    expect(fake.api.applyLabelAction.mock.calls.map(([job]) => `${job.action}:${job.messageId}`)).toEqual([
      'whack:beta',
      'star:gamma',
    ]);
  });

  it('goes back to the list with the remaining emails', async () => {
    renderApp(threeEmails());
    await screen.findByText('Alpha');
    fireEvent.click(viewButton('Tile view'));
    fireEvent.click(whackButton('Alpha'));

    fireEvent.click(viewButton('List view'));

    expect(tiles()).toHaveLength(0);
    expect(rows().map((row) => row.dataset.messageId)).toEqual(['beta', 'gamma']);
  });

  it('remembers the chosen view for the next launch', async () => {
    const storage = memoryStorage();
    const first = render(<App api={createFakeApi(threeEmails()).api} storage={storage} />);
    await screen.findByText('Alpha');
    fireEvent.click(viewButton('Tile view'));
    first.unmount();

    render(<App api={createFakeApi(threeEmails()).api} storage={storage} />);
    await screen.findByText('Alpha');

    expect(tiles()).toHaveLength(3);
    expect(viewButton('Tile view')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('refreshing and refilling', () => {
  it('reloads the inbox from the refresh button and from the application menu', async () => {
    const fake = renderApp(threeEmails());
    await screen.findByText('Alpha');
    expect(fake.api.listInbox).toHaveBeenCalledTimes(1);

    fake.inboxes[ADA.id] = { hasMore: false, emails: [email({ id: 'delta', subject: 'Delta' })] };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh inbox' }));
    expect(await screen.findByText('Delta')).toBeInTheDocument();
    expect(queryRow('Alpha')).toBeNull();

    fake.inboxes[ADA.id] = { hasMore: false, emails: [email({ id: 'epsilon', subject: 'Epsilon' })] };
    fake.requestRefresh();
    expect(await screen.findByText('Epsilon')).toBeInTheDocument();
    expect(fake.api.listInbox).toHaveBeenCalledTimes(3);
  });

  it('tops the list up in the background when it runs low, without moving existing rows', async () => {
    const now = Date.now();
    const first = Array.from({ length: 13 }, (_, i) =>
      email({ id: `first-${i}`, subject: `First ${i}`, receivedAt: now - (i + 1) * 1_000 }),
    );
    const fake = renderApp({ accounts: [ADA], inboxes: { [ADA.id]: { hasMore: true, emails: first } } });
    await screen.findByText('First 0');

    // What Gmail returns next: the old page, older mail, and something that just arrived.
    fake.inboxes[ADA.id] = {
      hasMore: false,
      emails: [
        email({ id: 'just-arrived', subject: 'Just arrived', receivedAt: now + 60_000 }),
        ...first,
        email({ id: 'older', subject: 'Older', receivedAt: now - 60_000 }),
      ],
    };
    fireEvent.click(whackButton('First 0'));

    expect(await screen.findByText('Older')).toBeInTheDocument();
    expect(fake.api.listInbox).toHaveBeenCalledTimes(2);
    const ids = rows().map((row) => row.dataset.messageId);
    expect(ids).toEqual([...first.slice(1).map((e) => e.id), 'older']);
    // The new arrival is announced, not inserted above the cursor.
    expect(queryRow('Just arrived')).toBeNull();
    expect(screen.getByRole('button', { name: /1 new — refresh/ })).toBeInTheDocument();
  });

  it('does not refill while plenty of rows are left', async () => {
    const emails = Array.from({ length: 20 }, (_, i) => email({ subject: `Mail ${i}` }));
    const fake = renderApp({ accounts: [ADA], inboxes: { [ADA.id]: { hasMore: true, emails } } });
    await screen.findByText('Mail 0');
    fireEvent.click(whackButton('Mail 0'));
    await Promise.resolve();
    expect(fake.api.listInbox).toHaveBeenCalledTimes(1);
  });
});

describe('errors', () => {
  it('offers a retry when the inbox cannot be loaded', async () => {
    const fake = createFakeApi({ accounts: [ADA] });
    fake.api.listInbox.mockResolvedValueOnce(fail('network', 'Could not reach Gmail: fetch failed'));
    render(<App api={fake.api} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach Gmail');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Inbox zero')).toBeInTheDocument();
    expect(fake.api.listInbox).toHaveBeenCalledTimes(2);
  });

  it('offers to sign in again when Google access has expired, then reloads', async () => {
    const fake = createFakeApi({
      accounts: [ADA],
      inboxes: { [ADA.id]: { hasMore: false, emails: [email({ subject: 'Back' })] } },
    });
    fake.api.listInbox.mockResolvedValueOnce(fail('auth-required', 'Google sign-in has expired.'));
    render(<App api={fake.api} />);

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign in again' }));

    expect(fake.api.addAccount).toHaveBeenCalledWith({ loginHint: ADA.email });
    expect(await screen.findByText('Back')).toBeInTheDocument();
  });
});

describe('accounts', () => {
  function twoAccounts(): FakeApiOptions {
    return {
      accounts: [ADA, BOB],
      activeAccountId: ADA.id,
      inboxes: {
        [ADA.id]: { hasMore: false, emails: [email({ id: 'a1', subject: 'For Ada' })] },
        [BOB.id]: { hasMore: false, emails: [email({ id: 'b1', subject: 'For Bob' })] },
      },
    };
  }

  const openSwitcher = async (): Promise<HTMLElement> => {
    await userEvent.setup().click(screen.getByRole('button', { name: /^Account: / }));
    return screen.getByRole('menu', { name: 'Gmail accounts' });
  };

  it('shows the active account and lists all of them in the switcher', async () => {
    renderApp(twoAccounts());
    await screen.findByText('For Ada');
    expect(screen.getByRole('button', { name: `Account: ${ADA.email}` })).toBeInTheDocument();

    const menu = await openSwitcher();
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining(ADA.email),
      expect.stringContaining(BOB.email),
    ]);
    expect(items[0]).toHaveAttribute('aria-checked', 'true');
    expect(items[1]).toHaveAttribute('aria-checked', 'false');
  });

  it('switches to another account’s inbox and whacks there', async () => {
    const fake = renderApp(twoAccounts());
    await screen.findByText('For Ada');

    const menu = await openSwitcher();
    await userEvent.setup().click(within(menu).getByRole('menuitemradio', { name: new RegExp(BOB.email) }));

    expect(await screen.findByText('For Bob')).toBeInTheDocument();
    expect(screen.queryByText('For Ada')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(fake.api.setActiveAccount).toHaveBeenCalledWith(BOB.id);

    fireEvent.click(whackButton('For Bob'));
    expect(fake.api.applyLabelAction).toHaveBeenCalledWith({
      accountId: BOB.id,
      messageId: 'b1',
      action: 'whack',
    });
  });

  it('remembers each inbox when switching back and forth', async () => {
    const fake = renderApp(twoAccounts());
    await screen.findByText('For Ada');
    fireEvent.click(whackButton('For Ada'));

    fireEvent.keyDown(window, { key: '2', metaKey: true });
    expect(await screen.findByText('For Bob')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '1', metaKey: true });
    // Ada's whacked email does not come back while its job is pending.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `Account: ${ADA.email}` })).toBeInTheDocument(),
    );
    expect(screen.queryByText('For Ada')).toBeNull();
    expect(fake.api.setActiveAccount.mock.calls.map(([id]) => id)).toEqual([BOB.id, ADA.id]);
  });

  it('shows label changes still in flight for each account', async () => {
    renderApp({ ...twoAccounts(), pendingCounts: { [BOB.id]: 4 } });
    await screen.findByText('For Ada');
    const menu = await openSwitcher();
    expect(within(menu).getByRole('menuitemradio', { name: new RegExp(BOB.email) })).toHaveTextContent('4');
  });

  it('adds another account through Google sign-in and switches to it', async () => {
    const fake = renderApp({
      accounts: [ADA],
      inboxes: { [BOB.id]: { hasMore: false, emails: [email({ subject: 'For Bob' })] } },
    });
    await screen.findByText('Inbox zero');
    fake.signInAs(BOB);

    const menu = await openSwitcher();
    await userEvent.setup().click(within(menu).getByRole('menuitem', { name: 'Add Gmail account' }));

    expect(await screen.findByText('For Bob')).toBeInTheDocument();
    expect(fake.api.addAccount).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: `Account: ${BOB.email}` })).toBeInTheDocument();
  });

  it('shows a waiting screen during sign-in, which can be cancelled', async () => {
    const fake = renderApp({ accounts: [ADA] });
    await screen.findByText('Inbox zero');
    fake.api.addAccount.mockReturnValueOnce(new Promise(() => {})); // the user is still in the browser

    const menu = await openSwitcher();
    await userEvent.setup().click(within(menu).getByRole('menuitem', { name: 'Add Gmail account' }));

    const dialog = await screen.findByRole('dialog', { name: 'Signing in' });
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(fake.api.cancelAddAccount).toHaveBeenCalledTimes(1);
  });

  it('reports a failed sign-in but stays quiet about a cancelled one', async () => {
    const fake = renderApp({ accounts: [ADA] });
    await screen.findByText('Inbox zero');
    const user = userEvent.setup();

    fake.api.addAccount.mockResolvedValueOnce(fail('cancelled', 'Sign-in was cancelled.'));
    await user.click(within(await openSwitcher()).getByRole('menuitem', { name: 'Add Gmail account' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();

    fake.api.addAccount.mockResolvedValueOnce(fail('unknown', 'Access was denied in the browser.'));
    await user.click(within(await openSwitcher()).getByRole('menuitem', { name: 'Add Gmail account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign-in failed: Access was denied in the browser.',
    );
  });

  it('removes an account only after a second, confirming click', async () => {
    const fake = renderApp(twoAccounts());
    await screen.findByText('For Ada');
    const user = userEvent.setup();

    const menu = await openSwitcher();
    await user.click(within(menu).getByRole('menuitem', { name: `Remove ${BOB.email}` }));
    expect(fake.api.removeAccount).not.toHaveBeenCalled();

    await user.click(within(menu).getByRole('menuitem', { name: 'Remove?' }));
    expect(fake.api.removeAccount).toHaveBeenCalledWith(BOB.id);

    await waitFor(async () => {
      const reopened = await openSwitcher();
      expect(within(reopened).getAllByRole('menuitemradio')).toHaveLength(1);
    });
  });

  it('closes the switcher on Escape', async () => {
    renderApp(twoAccounts());
    await screen.findByText('For Ada');
    await openSwitcher();
    await userEvent.setup().keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('first run', () => {
  it('asks for an OAuth client, then offers to connect Gmail', async () => {
    const fake = renderApp({
      accounts: [],
      oauthClientConfigured: false,
      inboxes: { [ADA.id]: { hasMore: false, emails: [email({ subject: 'Welcome' })] } },
    });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Client ID'), 'my-client-id');
    await user.type(screen.getByLabelText('Client secret'), 'my-secret');
    await user.click(screen.getByRole('button', { name: 'Save OAuth client' }));
    expect(fake.api.saveOAuthClient).toHaveBeenCalledWith({
      clientId: 'my-client-id',
      clientSecret: 'my-secret',
    });

    await user.click(await screen.findByRole('button', { name: 'Connect Gmail account' }));
    expect(fake.api.addAccount).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Welcome')).toBeInTheDocument();
  });

  it('skips the OAuth form when a client is already configured', async () => {
    renderApp({ accounts: [], oauthClientConfigured: true });
    expect(await screen.findByRole('button', { name: 'Connect Gmail account' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Client ID')).toBeNull();
  });

  it('masks the client secret', async () => {
    renderApp({ accounts: [], oauthClientConfigured: false });
    expect(await screen.findByLabelText('Client secret')).toHaveAttribute('type', 'password');
  });
});
