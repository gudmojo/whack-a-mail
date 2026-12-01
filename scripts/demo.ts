/**
 * `npm run demo` — launches the built app against the in-memory fake Gmail server, signed in to
 * two made-up accounts full of sample mail. Nothing touches Google or your real mailbox, and
 * the app's real settings are left alone (it runs in a throwaway data directory).
 *
 * Run by Node directly (type stripping), hence the explicit `.ts` import extensions.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGmailServer } from '../test-support/fake-gmail-server.ts';
import { sampleMail } from '../test-support/sample-mail.ts';
import { fakeGmailEnv, seedUserData } from '../test-support/seed-user-data.ts';

const WORK = 'demo.work@example.com';
const HOME = 'demo.home@example.com';

const server = await FakeGmailServer.start();
server.addAccount(WORK, sampleMail(120, Date.now(), 'work'));
server.addAccount(HOME, sampleMail(8, Date.now(), 'home'));
// A third mailbox that "Add Gmail account" signs in to, as often as you like.
server.addAccount('demo.extra@example.com', sampleMail(5, Date.now(), 'extra'));
for (let i = 0; i < 20; i++) server.queueSignIn('demo.extra@example.com');
// A little latency, so the "in flight" counter is visible.
server.setDelay({ method: 'POST', path: /\/modify$/ }, 400);

const userDataDir = mkdtempSync(join(tmpdir(), 'whack-demo-'));
seedUserData(server, userDataDir, [WORK, HOME]);

// The `electron` package exports the path of its binary.
const electronBinary = createRequire(import.meta.url)('electron') as unknown as string;
const env: NodeJS.ProcessEnv = { ...process.env, ...fakeGmailEnv(server, userDataDir) };
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;

console.log(`Fake Gmail listening on ${server.url}`);
console.log('Launching Whack-a-Mail in demo mode. Whack away — none of this mail is real.');

const child = spawn(electronBinary, ['.'], { env, stdio: 'inherit' });
child.on('exit', (code) => {
  void server.close().then(() => {
    rmSync(userDataDir, { recursive: true, force: true });
    process.exit(code ?? 0);
  });
});
