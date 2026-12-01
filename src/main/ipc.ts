import { IPC } from '../shared/ipc';
import { fail, type LabelJob, type OAuthClientConfig } from '../shared/types';
import type { AppController } from './app-controller';

/** The slice of Electron's `ipcMain` this module uses. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void;
}

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function asOAuthClient(value: unknown): OAuthClientConfig | undefined {
  const v = value as Partial<OAuthClientConfig> | null;
  if (typeof v !== 'object' || v === null) return undefined;
  if (typeof v.clientId !== 'string' || typeof v.clientSecret !== 'string') return undefined;
  return { clientId: v.clientId, clientSecret: v.clientSecret };
}

function asLabelJob(value: unknown): LabelJob | undefined {
  const v = value as Partial<LabelJob> | null;
  if (typeof v !== 'object' || v === null) return undefined;
  if (!isNonEmptyString(v.accountId) || !isNonEmptyString(v.messageId)) return undefined;
  if (v.action !== 'whack' && v.action !== 'star') return undefined;
  return { accountId: v.accountId, messageId: v.messageId, action: v.action };
}

const invalid = fail('invalid-request', 'Invalid request.');

/**
 * Exposes the AppController over IPC. Arguments come from the renderer, so each one is
 * validated here before it reaches the controller.
 */
export function registerIpc(ipcMain: IpcMainLike, controller: AppController): void {
  ipcMain.handle(IPC.getSnapshot, () => controller.getSnapshot());

  ipcMain.handle(IPC.saveOAuthClient, (_event, raw) => {
    const client = asOAuthClient(raw);
    return client ? controller.saveOAuthClient(client) : invalid;
  });

  ipcMain.handle(IPC.addAccount, (_event, raw) => {
    const loginHint = (raw as { loginHint?: unknown } | undefined)?.loginHint;
    return controller.addAccount({ loginHint: isNonEmptyString(loginHint) ? loginHint : undefined });
  });

  ipcMain.handle(IPC.cancelAddAccount, () => controller.cancelAddAccount());

  ipcMain.handle(IPC.removeAccount, (_event, accountId) =>
    isNonEmptyString(accountId) ? controller.removeAccount(accountId) : invalid,
  );

  ipcMain.handle(IPC.setActiveAccount, (_event, accountId) =>
    isNonEmptyString(accountId) ? controller.setActiveAccount(accountId) : invalid,
  );

  ipcMain.handle(IPC.listInbox, (_event, accountId) =>
    isNonEmptyString(accountId) ? controller.listInbox(accountId) : invalid,
  );

  ipcMain.on(IPC.applyLabelAction, (_event, raw) => {
    const job = asLabelJob(raw);
    if (job) controller.applyLabelAction(job);
  });
}
