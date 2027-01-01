// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Starting work from MyPi Cloud (0.39, STEP2B A6), in a real browser, with Ann's computer on and paired: a session from
// Work, in her project's folder there; her default computer under Account → Computers; a session with an expert of hers,
// which the server keeps, begun with its @name. MYPI_UI_SHOTS=DIR saves a picture of each start.
// The choice among several computers, and the first start asking, are tests/dashboard/start.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PushResult } from '@mypi/protocol';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { fakeModel, useFakeModel } from '../helpers/fake-model.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = haveClient && !!chromePath() && existsSync(join(DIST, 'computer.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
let model: Awaited<ReturnType<typeof fakeModel>>;
let chrome: Chrome;
let link = '';
const sessions: string[] = [];
const T = 1_790_000_000_000;

const j = (value: unknown) => JSON.stringify(value);
/** Set a React-controlled field's value as typing or choosing would. */
const set = (selector: string, value: string) => `(() => {
  const field = document.querySelector(${j(selector)});
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${j(value)});
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
})()`;
const button = (label: string, within = 'main') =>
  `[...document.querySelectorAll(${j(within)} + ' :is(button, a)')].find((b) => b.innerText.trim() === ${j(label)} && !b.disabled)`;
async function press(label: string, within = 'main') {
  await chrome.waitFor(`!!${button(label, within)}`);
  await chrome.evaluate(`${button(label, within)}.click()`);
}
const says = (text: string) => `document.body.innerText.includes(${j(text)})`;
const shot = async (name: string) => {
  if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await chrome.screenshot());
};
/** The session the page went to, on the computer's page. */
async function startedSession() {
  const there = `location.pathname === ${j(`/app/computer/${link}`)} && /^#\\/sessions\\/[\\w-]+$/.test(location.hash)`;
  // What went wrong is said at the foot of the page, for a few seconds.
  await chrome.waitFor(`(${there}) || !!document.querySelector('.toast')`, 30_000);
  if (!(await chrome.evaluate<boolean>(there))) {
    const said = await chrome.evaluate<string>("document.querySelector('.toast')?.innerText ?? ''");
    if (!said.startsWith('A session')) throw new Error(`the start said: ${said}`);
    await chrome.waitFor(there, 30_000);
  }
  const id = await chrome.evaluate<string>("decodeURIComponent(location.hash.split('/')[2])");
  sessions.push(id);
  return id;
}

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-start-');
  server = await cloudServer(dir.path, { assets: DIST, expertsFrom: 0 });
  ann = await signUp(server, 'Ann');
  const v3 = <T>(method: string, path: string, body?: unknown) =>
    v1<T>(server.base, ann.token, method, path, body, 3);
  await v3('POST', 'projects', { name: 'robot', remote: 'github.com/acme/robot' });
  // An expert of hers in that project, from a computer of hers that is off now.
  const me = await v3<{ projects: { id: string; remote: string }[] }>('GET', 'me');
  const own = me.body.projects.find((p) => p?.remote === 'me:')!.id;
  const pushed = await v3<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(own, {
        kind: 'expert',
        uid: 'x_importer00000001',
        patch: {
          scope: 'github.com/acme/robot',
          scopeName: 'robot',
          topicName: 'Importer',
          summary: 'The nightly import runs in batches of 64 rows, one transaction each.',
          notes: ['n_1', 'n_2'],
          size: { notes: 4, sessions: 2, first: T - 86_400_000, last: T, used: 1 },
          reason: null,
          writtenAt: T,
          state: 'used',
          decided: T,
          name: null,
          slug: 'importer',
          own: null,
          chosenAt: T,
        },
      }),
    ],
  });
  expect(pushed.body.results.map((r) => r.error ?? 'ok')).toEqual(['ok']);
  // The same repository on Ann's computer, with sessions from a browser.
  env = testEnv(join(dir.path, 'ann'), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
    FAKE_COOKIE: ann.cookie,
  });
  mkdirSync(env.HOME, { recursive: true });
  model = await fakeModel(() => ({ text: 'On it.' }));
  await useFakeModel(env.HOME, model.url);
  repo = await gitRepo(join(dir.path, 'robot'), { 'README.md': '# robot\n' });
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/robot.git');
  await mypi(env, repo, 'setup', '--local');
  // A note there gives the computer the project's folder, as a session would.
  await mypi(env, repo, 'remember', '--project', 'The importer runs nightly.');
  expect(await mypi(env, repo, 'login', server.base)).toContain('Signed in');
  expect(await mypi(env, repo, 'remote', 'on', '--sessions')).toContain('(connected)');
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  // This browser, paired with it.
  chrome = await openChrome({ width: 1280, height: 860 });
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
  await chrome.goto(`${server.base}/app/pair`);
  const code = await chrome.waitFor<string>("document.querySelector('[data-code]')?.dataset.code");
  expect(await mypi(env, repo, 'remote', 'pair', code)).toContain('Paired:');
  await chrome.waitFor("location.pathname.startsWith('/app/computer/')", 30_000);
  link = await chrome.evaluate<string>("location.pathname.split('/')[3]");
  // A made-up name for the pictures, in place of this computer's own.
  server.ctx.db.prepare("UPDATE links SET computer = 'Desk (mypi)' WHERE id = ?").run(link);
}, 180_000);
afterAll(async () => {
  await chrome?.close();
  for (const id of sessions)
    try {
      execFileSync('pkill', ['-f', `session host --id ${id}`]);
    } catch {
      /* gone already */
    }
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await model?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)('Work starts on a computer of yours from MyPi Cloud', () => {
  it('Work: a session in the project’s folder on her computer, with her first words', async () => {
    await chrome.goto(`${server.base}/app#/work`);
    await press('Start a session…');
    await chrome.waitFor(
      '!!document.querySelector(\'.work-start-session option:not([value=""])\')',
    );
    const project = await chrome.evaluate<string>(
      'document.querySelector(\'.work-start-session option:not([value=""])\').value',
    );
    await chrome.evaluate(set('.work-start-session select', project));
    await chrome.evaluate(set('.work-start-session input', 'Make the importer faster'));
    // One computer, and no default yet: it starts there, and offers to make it the default.
    const start = await chrome.waitFor<string>(
      "[...document.querySelectorAll('.work-start-session .start-menu button')].map((b) => b.innerText).find((t) => t.startsWith('Start on '))",
    );
    await chrome.evaluate("document.querySelector('.start-more')?.setAttribute('open', '')");
    await chrome.waitFor(says('my default'));
    await shot('work-start');
    // A message from before is not this start's.
    await chrome.waitFor("!document.querySelector('.toast')", 15_000);
    await press(start);
    await startedSession();
    await chrome.waitFor(says('Make the importer faster'), 30_000);
    await chrome.waitFor(says('On it.'), 60_000);
    expect(chrome.errors).toEqual([]);
  }, 120_000);

  it('Computers: makes it her default, for every browser of hers', async () => {
    await chrome.goto(`${server.base}/app#/account/computers`);
    await press('Make default');
    await chrome.waitFor(says('your default, where work starts'));
    expect(
      (
        server.ctx.db.prepare('SELECT default_link FROM users WHERE id = ?').get(ann.id) as {
          default_link: string;
        }
      ).default_link,
    ).toBe(link);
    await shot('computers-default');
  });

  it('Agents: a session with her expert, begun with its @name', async () => {
    await chrome.goto(`${server.base}/app#/agents`);
    await chrome.waitFor(says('@importer'));
    await press('Start a session…');
    await chrome.waitFor("!!document.querySelector('.agent-start input')");
    await chrome.evaluate(set('.agent-start input', 'check the batch size'));
    await chrome.waitFor(says('Your default'));
    await shot('agents-start');
    const start = await chrome.evaluate<string>(
      "[...document.querySelectorAll('.agent-start .start-menu button')].map((b) => b.innerText).find((t) => t.startsWith('Start on '))",
    );
    // A message from before is not this start's.
    await chrome.waitFor("!document.querySelector('.toast')", 15_000);
    await press(start);
    await startedSession();
    await chrome.waitFor(says('@importer check the batch size'), 30_000);
    expect(chrome.errors).toEqual([]);
  }, 120_000);
});
