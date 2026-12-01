import { describe, expect, it, vi } from 'vitest';
import { IPC } from '../shared/ipc';
import { ok } from '../shared/types';
import type { AppController } from './app-controller';
import { registerIpc, type IpcMainLike } from './ipc';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function setup() {
  const handlers = new Map<string, Handler>();
  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => handlers.set(channel, listener),
    on: (channel, listener) => handlers.set(channel, listener),
  };
  const snapshot = { accounts: [], activeAccountId: null, oauthClientConfigured: false, pendingCounts: {} };
  const controller = {
    getSnapshot: vi.fn(() => snapshot),
    saveOAuthClient: vi.fn(() => ok(snapshot)),
    addAccount: vi.fn(async () => ok(snapshot)),
    cancelAddAccount: vi.fn(),
    removeAccount: vi.fn(() => ok(snapshot)),
    setActiveAccount: vi.fn(() => ok(snapshot)),
    listInbox: vi.fn(async () => ok({ emails: [], hasMore: false })),
    applyLabelAction: vi.fn(),
  };
  registerIpc(ipcMain, controller as unknown as AppController);
  const call = (channel: string, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return handler({}, ...args);
  };
  return { controller, call, handlers };
}

const invalid = { ok: false, error: { code: 'invalid-request' } };

describe('registerIpc', () => {
  it('registers a handler for every request channel', () => {
    const { handlers } = setup();
    const requestChannels = Object.values(IPC).filter(
      (channel) => channel !== IPC.labelEvent && channel !== IPC.refreshRequested,
    );
    expect([...handlers.keys()].sort()).toEqual([...requestChannels].sort());
  });

  it('forwards well-formed requests to the controller', async () => {
    const { controller, call } = setup();

    call(IPC.getSnapshot);
    call(IPC.saveOAuthClient, { clientId: 'id', clientSecret: 'secret', extra: 'dropped' });
    await call(IPC.addAccount, { loginHint: 'ada@example.com' });
    await call(IPC.addAccount);
    call(IPC.cancelAddAccount);
    call(IPC.removeAccount, 'ada@example.com');
    call(IPC.setActiveAccount, 'ada@example.com');
    await call(IPC.listInbox, 'ada@example.com');
    call(IPC.applyLabelAction, { accountId: 'ada@example.com', messageId: 'm1', action: 'star', extra: 1 });

    expect(controller.getSnapshot).toHaveBeenCalled();
    expect(controller.saveOAuthClient).toHaveBeenCalledWith({ clientId: 'id', clientSecret: 'secret' });
    expect(controller.addAccount.mock.calls).toEqual([
      [{ loginHint: 'ada@example.com' }],
      [{ loginHint: undefined }],
    ]);
    expect(controller.cancelAddAccount).toHaveBeenCalled();
    expect(controller.removeAccount).toHaveBeenCalledWith('ada@example.com');
    expect(controller.setActiveAccount).toHaveBeenCalledWith('ada@example.com');
    expect(controller.listInbox).toHaveBeenCalledWith('ada@example.com');
    expect(controller.applyLabelAction).toHaveBeenCalledWith({
      accountId: 'ada@example.com',
      messageId: 'm1',
      action: 'star',
    });
  });

  it('rejects malformed arguments before they reach the controller', () => {
    const { controller, call } = setup();

    expect(call(IPC.saveOAuthClient, null)).toMatchObject(invalid);
    expect(call(IPC.saveOAuthClient, { clientId: 1, clientSecret: 'x' })).toMatchObject(invalid);
    expect(call(IPC.removeAccount, 42)).toMatchObject(invalid);
    expect(call(IPC.setActiveAccount, '')).toMatchObject(invalid);
    expect(call(IPC.listInbox, { accountId: 'x' })).toMatchObject(invalid);

    expect(controller.saveOAuthClient).not.toHaveBeenCalled();
    expect(controller.removeAccount).not.toHaveBeenCalled();
    expect(controller.setActiveAccount).not.toHaveBeenCalled();
    expect(controller.listInbox).not.toHaveBeenCalled();
  });

  it('drops label actions that are not exactly a whack or a star', () => {
    const { controller, call } = setup();
    call(IPC.applyLabelAction, { accountId: 'ada@example.com', messageId: 'm1', action: 'trash' });
    call(IPC.applyLabelAction, { accountId: '', messageId: 'm1', action: 'whack' });
    call(IPC.applyLabelAction, { accountId: 'ada@example.com', action: 'whack' });
    call(IPC.applyLabelAction, 'whack');
    call(IPC.applyLabelAction, null);
    expect(controller.applyLabelAction).not.toHaveBeenCalled();
  });

  it('ignores a login hint that is not a string', async () => {
    const { controller, call } = setup();
    await call(IPC.addAccount, { loginHint: { evil: true } });
    expect(controller.addAccount).toHaveBeenCalledWith({ loginHint: undefined });
  });
});
