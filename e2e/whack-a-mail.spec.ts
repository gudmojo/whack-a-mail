/**
 * End-to-end tests: the real, built Electron app — main process, preload bridge, worker thread
 * and UI — driven through its window, with Gmail replaced by a local fake server.
 */
import { expect, test } from '@playwright/test';
import { rmSync } from 'node:fs';
import { FakeGmailServer } from '../test-support/fake-gmail-server';
import { sampleMail } from '../test-support/sample-mail';
import {
  ADA,
  BOB,
  launchApp,
  newUserDataDir,
  rows,
  starButton,
  tiles,
  whackTarget,
  type RunningApp,
} from './harness';

const MODIFY = { method: 'POST', path: /\/modify$/ };

let server: FakeGmailServer;
let running: RunningApp | undefined;
const tempDirs: string[] = [];

async function start(
  signedIn: string[],
  userDataDir?: string,
  extraEnv: Record<string, string> = {},
): Promise<RunningApp> {
  const dir = userDataDir ?? newUserDataDir(server, signedIn);
  if (!userDataDir) tempDirs.push(dir);
  running = await launchApp(server, dir, extraEnv);
  return running;
}

test.beforeEach(async () => {
  server = await FakeGmailServer.start();
  server.addAccount(ADA, [
    {
      id: 'a1',
      from: 'Jane Doe <jane@example.com>',
      subject: 'Lunch on Friday?',
      snippet: 'Are you free around noon',
      date: Date.now() - 60_000,
    },
    {
      id: 'a2',
      from: 'GitHub <notifications@github.com>',
      subject: 'Build passed',
      snippet: 'All checks have passed',
      date: Date.now() - 120_000,
    },
    {
      id: 'a3',
      from: 'Newsletter <news@example.org>',
      subject: 'Weekly digest',
      snippet: 'Ten things you missed',
      date: Date.now() - 180_000,
    },
  ]);
  server.addAccount(BOB, [
    {
      id: 'b1',
      from: 'Boss <boss@example.com>',
      subject: 'Quarterly numbers',
      snippet: 'Please review',
      date: Date.now() - 60_000,
    },
  ]);
});

test.afterEach(async () => {
  await running?.app.close();
  running = undefined;
  await server.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('lists the inbox with sender, subject, preview and date/time', async () => {
  const { page } = await start([ADA]);

  await expect(rows(page)).toHaveCount(3);
  const first = rows(page).first();
  await expect(first).toContainText('Jane Doe');
  await expect(first).toContainText('Lunch on Friday?');
  await expect(first).toContainText('Are you free around noon');
  await expect(first.locator('time')).toHaveText(/\d{1,2}[:.]\d{2}/);
  await expect(page.getByRole('button', { name: `Account: ${ADA}` })).toBeVisible();

  await page.screenshot({ path: 'test-results/screenshots/inbox.png' });
});

test('a single click whacks: the email vanishes at once, Gmail is updated in the background', async () => {
  // Make Gmail slow, so "immediately" cannot be explained by a fast round trip.
  server.setDelay(MODIFY, 1_500);
  const { page } = await start([ADA]);
  await expect(rows(page)).toHaveCount(3);

  const clickedAt = Date.now();
  await whackTarget(page, 'Build passed').click();

  await expect(rows(page)).toHaveCount(2, { timeout: 500 });
  await expect(whackTarget(page, 'Build passed')).toHaveCount(0);
  expect(Date.now() - clickedAt).toBeLessThan(1_500);
  // Gmail has not been changed yet: the worker is still on it.
  expect(server.labelNames(ADA, 'a2')).toContain('INBOX');
  await expect(page.getByTestId('pending-count')).toHaveText(/1 in flight/);

  // …and then it is: INBOX removed, "whacked" added (the label is created on first use).
  await expect.poll(() => server.labelNames(ADA, 'a2'), { timeout: 10_000 }).toEqual(['UNREAD', 'whacked']);
  await expect(page.getByTestId('pending-count')).toHaveCount(0);
  await expect(page.getByTestId('score-whacked')).toHaveText(/Whacked\s*1/);

  // The other emails were left alone.
  expect(server.labelNames(ADA, 'a1')).toContain('INBOX');
  expect(server.labelNames(ADA, 'a3')).toContain('INBOX');
});

test('the whack target shows a destructive cursor; the star button does not', async () => {
  const { page } = await start([ADA]);
  await expect(rows(page)).toHaveCount(3);

  const cursorOf = (subject: string, which: 'whack' | 'star') =>
    (which === 'whack' ? whackTarget(page, subject) : starButton(page, subject)).evaluate(
      (element) => getComputedStyle(element).cursor,
    );

  // A custom image cursor (the red mallet) with a crosshair fallback.
  expect(await cursorOf('Lunch on Friday?', 'whack')).toMatch(/^url\(.+\) 11 11, crosshair$/);
  expect(await cursorOf('Lunch on Friday?', 'star')).toBe('pointer');

  // The cursor image really loads (a broken URL would silently fall back to the crosshair).
  const cursorLoads = await whackTarget(page, 'Lunch on Friday?').evaluate(async (element) => {
    // The image is inlined as a data: URL that itself contains parentheses, so match to the end.
    const url = /^url\("(.+)"\) 11 11, crosshair$/.exec(getComputedStyle(element).cursor)?.[1];
    if (!url) return false;
    const image = new Image();
    image.src = url;
    await image.decode();
    return image.naturalWidth === 32 && image.naturalHeight === 32;
  });
  expect(cursorLoads).toBe(true);

  await whackTarget(page, 'Lunch on Friday?').hover();
  await expect(whackTarget(page, 'Lunch on Friday?').getByText('Whack', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/inbox-hover.png' });
});

test('the star button stars the email and hides it, without whacking it', async () => {
  const { page } = await start([ADA]);
  await expect(rows(page)).toHaveCount(3);

  await starButton(page, 'Weekly digest').click();

  await expect(rows(page)).toHaveCount(2, { timeout: 500 });
  await expect.poll(() => server.labelNames(ADA, 'a3')).toEqual(['INBOX', 'STARRED', 'UNREAD']);
  expect(server.labelId(ADA, 'whacked')).toBeUndefined();
  await expect(page.getByTestId('score-starred')).toHaveText(/Starred\s*1/);
});

test('emails that are already starred are hidden from the list', async () => {
  server.addMessage(ADA, {
    id: 'starred-earlier',
    subject: 'Starred earlier',
    labelIds: ['INBOX', 'STARRED'],
    date: Date.now(),
  });
  const { page } = await start([ADA]);

  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText('Starred earlier')).toHaveCount(0);
});

test('the account switcher changes mailbox, and whacks land in the right account', async () => {
  const { page } = await start([ADA, BOB]);
  await expect(rows(page)).toHaveCount(3);

  await page.getByRole('button', { name: `Account: ${ADA}` }).click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/screenshots/account-switcher.png' });
  await page.getByRole('menuitemradio', { name: new RegExp(BOB) }).click();

  await expect(page.getByRole('button', { name: `Account: ${BOB}` })).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('Quarterly numbers');

  await whackTarget(page, 'Quarterly numbers').click();
  await expect(page.getByText('Inbox zero')).toBeVisible();
  await expect.poll(() => server.labelNames(BOB, 'b1')).toEqual(['UNREAD', 'whacked']);
  // Ada's mailbox was not touched.
  expect(server.labelId(ADA, 'whacked')).toBeUndefined();

  // ⌘1 jumps back to the first account, whose list is still there.
  await page.keyboard.press('Meta+1');
  await expect(page.getByRole('button', { name: `Account: ${ADA}` })).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
});

test('the active account is remembered across restarts', async () => {
  const first = await start([ADA, BOB]);
  await first.page.getByRole('button', { name: `Account: ${ADA}` }).click();
  await first.page.getByRole('menuitemradio', { name: new RegExp(BOB) }).click();
  await expect(rows(first.page)).toHaveCount(1);
  await first.app.close();

  const second = await start([], first.userDataDir);
  await expect(second.page.getByRole('button', { name: `Account: ${BOB}` })).toBeVisible();
  await expect(rows(second.page).first()).toContainText('Quarterly numbers');
});

test('the tile view shows the inbox as a grid, whacks on a single click and is remembered across restarts', async () => {
  const first = await start([ADA]);
  await expect(rows(first.page)).toHaveCount(3);

  await first.page.getByRole('button', { name: 'Tile view' }).click();

  await expect(tiles(first.page)).toHaveCount(3);
  await expect(rows(first.page)).toHaveCount(0);
  await expect(tiles(first.page).first()).toContainText('Jane Doe');
  await expect(tiles(first.page).first()).toContainText('Lunch on Friday?');

  // A grid, not a column: the second tile sits beside the first, and they are the same size.
  const a = await tiles(first.page).nth(0).boundingBox();
  const b = await tiles(first.page).nth(1).boundingBox();
  if (!a || !b) throw new Error('tiles are not laid out');
  expect(b.y).toBe(a.y);
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
  expect({ width: b.width, height: b.height }).toEqual({ width: a.width, height: a.height });

  await whackTarget(first.page, 'Lunch on Friday?').hover();
  await expect(whackTarget(first.page, 'Lunch on Friday?').getByText('Whack', { exact: true })).toBeVisible();
  await first.page.screenshot({ path: 'test-results/screenshots/tiles-hover.png' });

  await whackTarget(first.page, 'Build passed').click();
  await expect(tiles(first.page)).toHaveCount(2, { timeout: 500 });
  await expect.poll(() => server.labelNames(ADA, 'a2'), { timeout: 10_000 }).toEqual(['UNREAD', 'whacked']);
  await first.app.close();

  const second = await start([], first.userDataDir);
  await expect(tiles(second.page)).toHaveCount(2);
  await expect(second.page.getByRole('button', { name: 'Tile view' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('first run: save an OAuth client, sign in, then add a second account', async () => {
  const { page } = await start([]); // nothing signed in

  await page.getByLabel('Client ID').fill('fake-client-id');
  await page.getByLabel('Client secret').fill('fake-client-secret');
  await page.screenshot({ path: 'test-results/screenshots/setup.png' });
  await page.getByRole('button', { name: 'Save OAuth client' }).click();

  server.queueSignIn(ADA);
  await page.getByRole('button', { name: 'Connect Gmail account' }).click();
  await expect(page.getByRole('button', { name: `Account: ${ADA}` })).toBeVisible();
  await expect(rows(page)).toHaveCount(3);

  server.queueSignIn(BOB);
  await page.getByRole('button', { name: `Account: ${ADA}` }).click();
  await page.getByRole('menuitem', { name: 'Add Gmail account' }).click();
  await expect(page.getByRole('button', { name: `Account: ${BOB}` })).toBeVisible();
  await expect(rows(page)).toHaveCount(1);

  // Both accounts are in the switcher now.
  await page.getByRole('button', { name: `Account: ${BOB}` }).click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(2);
});

test('removing an account takes it out of the switcher', async () => {
  const { page } = await start([ADA, BOB]);
  await page.getByRole('button', { name: `Account: ${ADA}` }).click();
  await page.getByRole('menuitem', { name: `Remove ${BOB}` }).click();
  await page.getByRole('menuitem', { name: 'Remove?' }).click();

  await page.getByRole('button', { name: `Account: ${ADA}` }).click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(1);
});

test('a whack made while Gmail is down survives a restart and is applied later', async () => {
  server.failNext(MODIFY, { status: 503 }, 10_000);
  const first = await start([ADA]);
  await expect(rows(first.page)).toHaveCount(3);

  await whackTarget(first.page, 'Lunch on Friday?').click();
  await expect(rows(first.page)).toHaveCount(2);
  await expect(first.page.getByTestId('pending-count')).toHaveText(/retrying/, { timeout: 10_000 });
  expect(server.labelNames(ADA, 'a1')).toContain('INBOX');
  await first.app.close();

  // Gmail comes back while the app is closed.
  server.clearFaults();
  const second = await start([], first.userDataDir);

  // The email stays hidden even though Gmail still lists it, and the queued whack goes through.
  await expect(rows(second.page)).toHaveCount(2);
  await expect(whackTarget(second.page, 'Lunch on Friday?')).toHaveCount(0);
  await expect.poll(() => server.labelNames(ADA, 'a1'), { timeout: 10_000 }).toEqual(['UNREAD', 'whacked']);
});

test('when Gmail rejects a whack, the email comes back with an explanation', async () => {
  server.failNext(MODIFY, {
    status: 403,
    reason: 'insufficientPermissions',
    message: 'Insufficient Permission',
  });
  const { page } = await start([ADA]);
  await expect(rows(page)).toHaveCount(3);

  await whackTarget(page, 'Build passed').click();

  await expect(page.getByRole('alert')).toContainText('Could not whack “Build passed”');
  await expect(rows(page)).toHaveCount(3);
  expect(server.labelNames(ADA, 'a2')).toContain('INBOX');
});

test('a long inbox is topped up from Gmail as it is whacked down', async () => {
  const CAROL = 'carol@example.com';
  server.addAccount(CAROL, sampleMail(40, Date.now(), 'c'));
  const { page } = await start([CAROL], undefined, { WHACK_INBOX_PAGE_SIZE: '15' });

  await expect(rows(page)).toHaveCount(15);
  await expect(page.getByTestId('visible-count')).toHaveText(/15\+ in view/);
  await page.screenshot({ path: 'test-results/screenshots/long-inbox.png' });
  await rows(page).nth(2).locator('.whack-target').hover();
  await page.screenshot({ path: 'test-results/screenshots/long-inbox-hover.png' });

  // Whack from the top; each click lands on whatever row has moved up under the cursor.
  const firstRow = rows(page).first().locator('.whack-target');
  for (let i = 0; i < 6; i++) await firstRow.click();

  // 15 − 6 = 9 left on screen without a refill; the background top-up brings in more.
  await expect.poll(() => rows(page).count(), { timeout: 10_000 }).toBeGreaterThan(9);
  await expect(page.getByTestId('score-whacked')).toHaveText(/Whacked\s*6/);
  await expect
    .poll(() => server.messages(CAROL).filter((m) => !m.labelIds.includes('INBOX')).length, {
      timeout: 10_000,
    })
    .toBe(6);
  // The six newest were the ones whacked.
  const whacked = server.messages(CAROL).slice(0, 6);
  expect(whacked.every((m) => !m.labelIds.includes('INBOX'))).toBe(true);
});

test('the window is locked down: no Node.js in the page, no navigation, no popups', async () => {
  const { app, page } = await start([ADA]);
  await expect(rows(page)).toHaveCount(3);

  // The renderer gets the narrow bridge and nothing else.
  const globals = await page.evaluate(() => {
    const w = window as unknown as { require?: unknown; process?: unknown };
    return { require: typeof w.require, process: typeof w.process };
  });
  expect(globals).toEqual({ require: 'undefined', process: 'undefined' });
  expect(await page.evaluate(() => Object.keys(window.whack).sort())).toEqual([
    'addAccount',
    'applyLabelAction',
    'cancelAddAccount',
    'getSnapshot',
    'listInbox',
    'onLabelEvent',
    'onRefreshRequested',
    'removeAccount',
    'saveOAuthClient',
    'setActiveAccount',
  ]);

  // Opening windows and navigating away are both refused.
  expect(await page.evaluate(() => window.open('https://example.invalid/') === null)).toBe(true);
  const before = page.url();
  await page.evaluate(() => {
    window.location.href = 'https://example.invalid/';
  });
  await page.waitForTimeout(300);

  // Ask the main process what the window shows now: still the app, still its three rows.
  const after = await app.evaluate(async ({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    const contents = windows[0]!.webContents;
    return {
      windowCount: windows.length,
      url: contents.getURL(),
      rowCount: (await contents.executeJavaScript(
        "document.querySelectorAll('[data-testid=email-row]').length",
      )) as number,
    };
  });
  expect(after).toEqual({ windowCount: 1, url: before, rowCount: 3 });
});
