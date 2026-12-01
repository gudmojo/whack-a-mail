/**
 * Electron main process: the composition root. It builds the real dependencies (Keychain,
 * worker thread, browser, window) and hands them to modules that never import Electron.
 */
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  safeStorage,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { IPC } from '../shared/ipc';
import { AccountStore } from './accounts/account-store';
import { createSignInOpener } from './accounts/open-sign-in';
import { TokenManager } from './accounts/token-manager';
import { AppController } from './app-controller';
import { loadConfig } from './config';
import { registerIpc } from './ipc';
import { JobJournal } from './labels/job-journal';
import { LabelService } from './labels/label-service';
import type { WorkerInit } from './labels/protocol';
import { createPlainCipher, createSafeStorageCipher } from './storage/cipher';

const config = loadConfig(process.env, { allowTestOverrides: !app.isPackaged });
if (config.userDataDir) app.setPath('userData', config.userDataDir);

let mainWindow: BrowserWindow | undefined;
let labels: LabelService | undefined;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: 'Whack-a-Mail',
    backgroundColor: '#07060d',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // The window only ever shows the bundled UI: no navigation, no popups.
  win.webContents.on('will-navigate', (event, url) => {
    // A reload of the current page is fine (the dev server does this); going anywhere else is not.
    if (url !== win.webContents.getURL()) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
  return win;
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Refresh Inbox',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.send(IPC.refreshRequested),
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : ([{ role: 'toggleDevTools' }] as MenuItemConstructorOptions[])),
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Shows Google's consent page; only the configured sign-in endpoint may be opened. */
const openBrowser = createSignInOpener({
  authUrl: config.oauthAuthUrl,
  headless: config.headlessAuth,
  openExternal: (url) => shell.openExternal(url),
  fetch,
});

function bootstrap(): void {
  const userData = app.getPath('userData');
  const cipher = config.insecureStorage ? createPlainCipher() : createSafeStorageCipher(safeStorage);
  const store = new AccountStore(join(userData, 'accounts.json'), cipher);

  // Late-bound: the controller needs the token manager, which needs the controller's OAuth client.
  const controllerRef: { current?: AppController } = {};
  const tokens = new TokenManager({
    store,
    fetch,
    tokenUrl: config.oauthTokenUrl,
    getOAuthClient: () => controllerRef.current?.oauthClient(),
  });

  // In a packaged app the worker script is unpacked from the asar archive (see package.json "build").
  const workerPath = join(__dirname, 'label-worker.js').replace('app.asar', 'app.asar.unpacked');
  const workerInit: WorkerInit = {
    gmailBaseUrl: config.gmailBaseUrl,
    whackedLabelName: config.whackedLabelName,
  };
  labels = new LabelService({
    spawnWorker: () => new Worker(workerPath, { workerData: workerInit, name: 'label-worker' }),
    journal: new JobJournal(join(userData, 'pending-label-jobs.json')),
    getAccessToken: (accountId, options) => tokens.getAccessToken(accountId, options),
    log: (message) => console.error(message),
  });
  labels.onEvent((event) => mainWindow?.webContents.send(IPC.labelEvent, event));

  const controller = new AppController({ config, store, tokens, labels, fetch, openBrowser });
  controllerRef.current = controller;
  registerIpc(ipcMain, controller);

  labels.start();
  buildMenu();
  mainWindow = createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    bootstrap();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  // Quit when the window closes. Pending label jobs are journalled and resume on next launch.
  app.on('window-all-closed', () => app.quit());

  app.on('will-quit', () => {
    void labels?.stop();
  });
}
