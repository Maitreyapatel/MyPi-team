// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// People on the dashboard in a real browser (tests/e2e/dashboard-people*.test.ts): a team, a browser, and some
// threads that are there already. Each file gets all of it anew.
import { afterAll, beforeAll, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromePath, openChrome, type Chrome, type Scheme } from './chrome.js';
import { ROOT } from './cli.js';
import { cloudServer, type Cloud } from './cloud.js';
import { acme, type Acme, type Computer } from './threads.js';
import { tempDir } from './tmp.js';

export const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
export const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
export const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
export const SIZES = [
  { width: 1280, height: 860, mobile: false },
  { width: 390, height: 844, mobile: true },
];
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const RETRY = 'Uploads are tried 5 times, with longer waits, for up to 6 hours.';
export const QUESTION = 'How often does the api retry an upload, and can I retry one after a day?';
export const DRAFT = 'Only you see this draft: We retry 8 times from January.';
export const TOKEN = ['ghp', 'abcdefghij0123456789abcdefghij012345'].join('_');

export let dir: { path: string; cleanup: () => Promise<void> };
export let server: Cloud;
export let a: Acme;
export let chrome: Chrome;

export const j = (value: unknown) => JSON.stringify(value);
export const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${j(text)})`;
export const has = (selector: string) => `!!document.querySelector(${j(selector)})`;
/** What the page says, a line for each block. */
export const main = async () =>
  (await chrome.evaluate<string>("document.querySelector('main').innerText")).replace(/\n+/g, '\n');
export const texts = (selector: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${j(selector)})].map((e) => e.innerText.trim())`,
  );
export const value = (selector: string) =>
  chrome.evaluate<string>(`document.querySelector(${j(selector)}).value`);
export const set = (selector: string, text: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${j(selector)});
    Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${j(text)});
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  })()`);
/** Press a button or a link by its words, once it is there and may be pressed. */
export async function press(words: string, within = 'main') {
  const found = `[...document.querySelectorAll(${j(within)} + ' :is(button, a)')].find((b) => b.innerText.trim() === ${j(words)} && !b.disabled)`;
  await chrome.waitFor(`!!${found}`);
  await chrome.evaluate(`${found}.click()`);
}
/** Choose a person on People. */
export const choose = (name: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll('main .person-row')].find((row) => row.querySelector('strong').innerText === ${j(name)}).click()`,
  );
/** The browser logs a call the server refused, as it should here, by itself: nothing else. */
export function refused(status: number) {
  expect(chrome.errors.length).toBeGreaterThan(0);
  for (const error of chrome.errors) expect(error).toContain(`status of ${status}`);
  chrome.errors.length = 0;
}
/** Open a page of the dashboard as someone, from the start: nothing typed before is left. */
export async function open(who: Computer, hash: string) {
  server.ctx.hits.clear();
  await chrome.cookie(server.base, 'mypi_s', who.who.cookie.replace(/^mypi_s=/, ''));
  await chrome.goto('about:blank');
  await chrome.waitFor("location.href === 'about:blank'");
  // Closing a page with something typed in it asks first. Without a person there, Chrome only logs it.
  const other = chrome.errors.filter((error) => !error.includes('beforeunload'));
  chrome.errors.splice(0, chrome.errors.length, ...other);
  await chrome.goto(`${server.base}/app${hash}`);
  await chrome.waitFor(has('main h1, main .notice'));
}
export const go = (hash: string) => chrome.go(hash);
/**
 * The open page at both sizes and in both schemes: nothing cut off, and a picture when asked, with
 * the element `at` finds in it.
 */
export async function look(name: string, at?: string) {
  // What was just said at the foot of the page is another picture's.
  await chrome.waitFor("!document.querySelector('.toast')");
  for (const size of SIZES) {
    await chrome.resize(size);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await chrome.setScheme(scheme);
      if (at)
        await chrome.evaluate(
          `document.querySelector(${j(at)}).scrollIntoView({ block: 'center' })`,
        );
      expect(
        await chrome.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
        `${name} at ${size.width}`,
      ).toBeLessThanOrEqual(0);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `${name}-${scheme}-${size.width}.png`),
          await chrome.screenshot(),
        );
    }
  }
  await chrome.setScheme('light');
  await chrome.resize(SIZES[0]!);
  expect(chrome.errors, name).toEqual([]);
}
/** A thread's times, as if it had begun `created` ago and last changed `updated` ago. */
export function age(thread: string, created: number, updated = created) {
  const { db } = server.ctx;
  const row = db.prepare('SELECT key FROM threads WHERE id = ?').get(thread) as { key: number };
  const [from, to] = [Date.now() - created, Date.now() - updated];
  db.prepare('UPDATE threads SET created = ?, updated = ? WHERE key = ?').run(from, to, row.key);
  const rows = db
    .prepare('SELECT id FROM thread_messages WHERE thread = ? ORDER BY at')
    .all(row.key) as { id: string }[];
  const at = db.prepare('UPDATE thread_messages SET at = ? WHERE thread = ? AND id = ?');
  rows.forEach((m, i) =>
    at.run(Math.round(from + ((to - from) * i) / Math.max(1, rows.length - 1)) + i, row.key, m.id),
  );
}
export const ask = async (from: Computer, to: Computer, text: string, extra: object = {}) =>
  (await from.ask(a.team, to.who.id, text, extra)).body.id;

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-people-');
  server = await cloudServer(dir.path, { assets: DIST });
  a = await acme(server);
  const { db } = server.ctx;
  // Ann reads the api too, and Dara's MyPi only answers. Chen's is off.
  db.prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)").run(
    a.api,
    a.ann.who.id,
  );
  a.dara.set({ what: 'team', team: a.team, on: true, answers: true, code: false, work: false });
  await a.dara.sync();
  await a.dara.put(a.team, { code: false, work: false });
  await a.share('n_retry', RETRY, a.api, { learned: Date.now() - 40 * DAY });
  await a.share('n_test', 'Every change to an order has a test.', a.api, {
    learned: Date.now() - 45 * DAY,
  });
  await a.share('n_routes', 'Run `npm run routes` after you change a route.', a.api, {
    learned: Date.now() - 60 * DAY,
  });
  // Ann's threads with Ben: one answered long ago, a request, and one his MyPi has just answered.
  const old = await ask(a.ann, a.ben, 'Does the api send a mail when an order changes?');
  await a.ben.say(old, 'No. The orders page polls.');
  await a.ann.look(old, 1e9);
  age(old, 6 * DAY);
  const work = await ask(
    a.ann,
    a.ben,
    'Add a “retry” button to the failed uploads\n\nIt can be plain. The web page only needs POST /uploads/:id/retry.',
    { kind: 'work', project: 'github.com/acme/api' },
  );
  await a.ben.claim(work);
  await a.ben.move(work, 'waiting', 'passed');
  age(work, 20 * HOUR);
  // They know MyPi already: Today begins with what needs them.
  for (const who of [a.ann, a.ben]) await who.app('POST', 'setup', { hidden: true });
  chrome = await openChrome(SIZES[0]);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});
