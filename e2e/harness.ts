import { _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { FakeGmailServer } from '../test-support/fake-gmail-server';
import { fakeGmailEnv, seedUserData } from '../test-support/seed-user-data';

export const ADA = 'ada@example.com';
export const BOB = 'bob@example.com';

export interface RunningApp {
  app: ElectronApplication;
  page: Page;
  userDataDir: string;
}

/** A fresh, empty user-data directory, optionally pre-signed-in to accounts on the fake server. */
export function newUserDataDir(server: FakeGmailServer, signedIn: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'whack-e2e-'));
  if (signedIn.length > 0) seedUserData(server, dir, signedIn);
  return dir;
}

/** Launches the built app (out/) with every Google endpoint pointed at the fake server. */
export async function launchApp(
  server: FakeGmailServer,
  userDataDir: string,
  extraEnv: Record<string, string> = {},
): Promise<RunningApp> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  // These would change how Electron itself starts.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;

  const app = await electron.launch({
    args: [resolve('.')],
    env: { ...env, ...fakeGmailEnv(server, userDataDir), ...extraEnv },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, userDataDir };
}

export const rows = (page: Page): Locator => page.getByTestId('email-row');

/** The same emails when the tile view is on. */
export const tiles = (page: Page): Locator => page.getByTestId('email-tile');

export const whackTarget = (page: Page, subject: string): Locator =>
  page.getByRole('button', { name: new RegExp(`^Whack email from .+: ${escapeRegExp(subject)}$`) });

export const starButton = (page: Page, subject: string): Locator =>
  page.getByRole('button', { name: new RegExp(`^Star email from .+: ${escapeRegExp(subject)}$`) });

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
