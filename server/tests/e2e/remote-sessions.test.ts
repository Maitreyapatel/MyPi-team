// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { fakeModel, useFakeModel } from '../helpers/fake-model.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.18 in a real browser on a phone-sized screen: a paired browser starts a Pi session on the
// computer, watches its reply arrive through the hub, types into it, and finds it on the cloud's
// Today and Sessions pages. What the session says passes through and is kept nowhere on the server.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = haveClient && !!chromePath() && existsSync(join(DIST, 'computer.html'));
// Built at run time, so no secret-looking text sits in the repository.
const CANARY = ['canary', 'session', Date.now().toString(36)].join('-');
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
let model: Awaited<ReturnType<typeof fakeModel>>;
let link = '';
let session = '';
let ended = false;
let phone: Chrome;
// What the server writes to stderr while the session passes through (it runs in this process).
const written: string[] = [];
const write = process.stderr.write.bind(process.stderr);
beforeAll(async () => {
  if (!ready) return;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    written.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  dir = await tempDir('mypi-remote-sessions-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  env = testEnv(join(dir.path, 'ann'), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
    FAKE_COOKIE: ann.cookie,
  });
  mkdirSync(env.HOME, { recursive: true });
  model = await fakeModel((asked) =>
    asked.includes('second thing')
      ? { text: 'You said: a second thing.' }
      : { text: `Started. The word is ${CANARY}.` },
  );
  await useFakeModel(env.HOME, model.url);
  // A long, ordinary project folder: client 0.18.0 masked such paths whole (New session could not
  // start there), and its choice made the form wider than a phone.
  repo = await gitRepo(join(dir.path, 'Documents', 'GitHub', 'Client2024', 'api-gateway-v2'), {
    'README.md': '# api\n',
  });
  await mypi(env, repo, 'setup', '--local');
  // The repository becomes a project this memory knows.
  await mypi(env, repo, 'remember', '--project', 'Run the tests with npm test');
  expect(await mypi(env, repo, 'login', server.base)).toContain('Signed in');
  expect(await mypi(env, repo, 'remote', 'on', '--sessions')).toContain('(connected)');
}, 180_000);
afterAll(async () => {
  process.stderr.write = write;
  await phone?.close();
  // A session started from a browser keeps running without the daemon: stop its host if a step
  // failed before End.
  if (session && !ended)
    try {
      execFileSync('pkill', ['-f', `session host --id ${session}`]);
    } catch {
      /* gone already */
    }
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await model?.close();
  await server?.close();
  await dir?.cleanup();
});
/** Set a React-controlled field's value as typing would. */
const type = (selector: string, text: string) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(text)});
  field.dispatchEvent(new Event('input', { bubbles: true }));
})()`;
const click = (label: string) =>
  `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled).click()`;

describe.skipIf(!ready)('Pi sessions from a paired browser', () => {
  it('starts a session on the computer and watches its reply arrive', async () => {
    phone = await openChrome({ width: 390, height: 844, mobile: true });
    await phone.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
    await phone.goto(`${server.base}/app/pair`);
    const code = await phone.waitFor<string>("document.querySelector('[data-code]')?.dataset.code");
    expect(await mypi(env, repo, 'remote', 'pair', code)).toContain('Paired:');
    await phone.waitFor("location.pathname.startsWith('/app/computer/')");
    link = await phone.evaluate<string>("location.pathname.split('/')[3]");
    await phone.waitFor("!!document.querySelector('main.main')");
    // On a phone the places are in the bar along the bottom; More opens Work's Sessions and the rest.
    await phone.evaluate(
      "[...document.querySelectorAll('nav.shell-tabs button')].find((b) => b.innerText.trim() === 'More').click()",
    );
    await phone.waitFor(
      "!!document.querySelector('dialog.shell-sheet[open]')?.innerText.includes('Sessions')",
    );
    // Going somewhere closes the sheet.
    await phone.evaluate("location.hash = '#/sessions/new'");
    await phone.waitFor("!document.querySelector('dialog.shell-sheet')");
    await phone.waitFor(`!!document.querySelector('select option[value=${JSON.stringify(repo)}]')`);
    // The whole form fits the screen.
    expect(
      await phone.evaluate<number>(
        "Math.max(...[...document.querySelectorAll('.new-session :is(select, textarea, p)')].map((e) => e.getBoundingClientRect().right))",
      ),
    ).toBeLessThanOrEqual(390);
    await phone.evaluate(type('.new-session textarea', 'Start on the api'));
    await phone.evaluate(click('Start'));
    await phone.waitFor(
      "/^#\\/sessions\\/[\\w-]+$/.test(location.hash) && location.hash !== '#/sessions/new'",
    );
    session = await phone.evaluate<string>("decodeURIComponent(location.hash.split('/')[2])");
    // The reply reaches the page through the hub.
    await phone.waitFor(`document.body.innerText.includes(${JSON.stringify(CANARY)})`, 60_000);
    expect(await phone.evaluate<string>('document.body.innerText')).toContain('Start on the api');
    expect(
      await phone.evaluate<number>('document.documentElement.scrollWidth'),
    ).toBeLessThanOrEqual(391);
    expect(phone.errors).toEqual([]);
  }, 180_000);

  it('types into it; the computer labels and logs it', async () => {
    await phone.waitFor(
      `!!document.querySelector('textarea[aria-label="Message to the session"]')`,
    );
    await phone.evaluate(
      type('textarea[aria-label="Message to the session"]', 'And a second thing'),
    );
    await phone.evaluate(click('Send'));
    await phone.waitFor("document.body.innerText.includes('You said: a second thing.')", 60_000);
    // The message is labelled with the browser that sent it, as the computer knows it.
    await phone.waitFor("document.body.innerText.includes('From ')");
    expect(await mypi(env, repo, 'remote')).toMatch(/sessions\/send/);
    expect(phone.errors).toEqual([]);
  }, 120_000);

  it("shows under Running now on the cloud's Today while it runs, and opens on its computer", async () => {
    await phone.goto(`${server.base}/app#/`);
    const row = `document.querySelector('a.running-row[href=${JSON.stringify(`/app/computer/${link}#/sessions/${session}`)}]')`;
    // The row can come before the session's title does ("New session"): wait for the title.
    await phone.waitFor(`!!${row} && ${row}.innerText.includes('Start on the api')`, 30_000);
    // A phone: the bar along the bottom, and nothing wider than the screen.
    expect(
      await phone.evaluate<number>(
        "document.querySelector('nav.shell-tabs').getClientRects().length",
      ),
    ).toBe(1);
    expect(
      await phone.evaluate<number>('document.documentElement.scrollWidth'),
    ).toBeLessThanOrEqual(391);
    expect(phone.errors).toEqual([]);
    await phone.goto(`${server.base}/app/computer/${link}#/sessions/${session}`);
    await phone.waitFor("document.body.innerText.includes('You said: a second thing.')", 60_000);
  }, 120_000);

  it('ends from the browser, and can be continued later', async () => {
    await phone.evaluate(click('End'));
    await phone.waitFor(
      "[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Continue')",
      60_000,
    );
    ended = true;
    expect(await phone.evaluate<string>('document.body.innerText')).toContain('mypi --session');
    expect(phone.errors).toEqual([]);
  }, 90_000);

  it("is on the cloud's Work page, opening on its computer", async () => {
    expect(session).toMatch(/^[\w-]{8,}$/);
    // The address from before 0.29: Work, with its sessions.
    await phone.goto(`${server.base}/app#/sessions`);
    await phone.waitFor("location.hash === '#/work?kind=sessions'");
    await phone.waitFor(
      `!!document.querySelector('a[href*=${JSON.stringify(`#/sessions/${session}`)}]')`,
      30_000,
    );
    expect(phone.errors).toEqual([]);
  }, 90_000);

  it('keeps nothing of the session on the server', async () => {
    server.ctx.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    const folder = join(dir.path, 'server');
    const files = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(readFileSync(file).includes(CANARY)).toBe(false);
    expect(written.join('')).not.toContain(CANARY);
  });
});
