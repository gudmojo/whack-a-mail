/**
 * Preload script: the only bridge between the sandboxed renderer and the main process.
 * It exposes a small, typed API as `window.whack` and nothing else.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC } from '../shared/ipc';
import type { LabelEvent, WhackApi } from '../shared/types';

const api: WhackApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot),
  saveOAuthClient: (client) => ipcRenderer.invoke(IPC.saveOAuthClient, client),
  addAccount: (options) => ipcRenderer.invoke(IPC.addAccount, options),
  cancelAddAccount: () => ipcRenderer.invoke(IPC.cancelAddAccount),
  removeAccount: (accountId) => ipcRenderer.invoke(IPC.removeAccount, accountId),
  setActiveAccount: (accountId) => ipcRenderer.invoke(IPC.setActiveAccount, accountId),
  listInbox: (accountId) => ipcRenderer.invoke(IPC.listInbox, accountId),
  applyLabelAction: (job) => ipcRenderer.send(IPC.applyLabelAction, job),
  onLabelEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, labelEvent: LabelEvent): void => listener(labelEvent);
    ipcRenderer.on(IPC.labelEvent, handler);
    return () => ipcRenderer.removeListener(IPC.labelEvent, handler);
  },
  onRefreshRequested: (listener) => {
    const handler = (): void => listener();
    ipcRenderer.on(IPC.refreshRequested, handler);
    return () => ipcRenderer.removeListener(IPC.refreshRequested, handler);
  },
};

contextBridge.exposeInMainWorld('whack', api);
