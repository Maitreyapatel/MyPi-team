// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PushResult } from '@mypi/protocol';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { fakeModel, useFakeModel } from '../helpers/fake-model.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// Work on the dashboard (0.29), in a real browser: a result the server keeps and a session on a
// paired computer are in one list, in one project, and its filters (in the address, as on the
// client) choose between them. A project's Work tab and Settings find the computer's side too.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = haveClient && !!chromePath() && existsSync(join(DIST, 'computer.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
let model: Awaited<ReturnType<typeof fakeModel>>;
let chrome: Chrome;
let robot = '';
let link = '';
let session = '';
let ended = false;
const RUN = 'Faster imports';

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-work-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  // The project on the server, with a result Ann's laptop shared earlier.
  const v3 = <T>(method: string, path: string, body?: unknown) =>
    v1<T>(server.base, ann.token, method, path, body, 3);
  robot = (
    await v3<{ id: string }>('POST', 'projects', { name: 'robot', remote: 'github.com/acme/robot' })
  ).body.id;
  const pushed = await v3<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(robot, {
        kind: 'run',
        uid: `${ann.id}:r_speed`,
        patch: {
          name: RUN,
          goal: 'Make the nightly import twice as fast.',
          state: 'done',
          metric: 'rows_per_second',
          direction: 'maximize',
          baseline: 1200,
          best: 4480,
          experiments: 9,
          kept: ['One transaction per batch of 64 rows'],
          agent: 'claude-code/opus',
          finished: Date.now() - 3_600_000,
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
  model = await fakeModel(() => ({ text: 'Looking at the importer now.' }));
  await useFakeModel(env.HOME, model.url);
  repo = await gitRepo(join(dir.path, 'robot'), { 'README.md': '# robot\n' });
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/robot.git');
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'remember', '--project', 'Run the tests with npm test');
  expect(await mypi(env, repo, 'login', server.base)).toContain('Signed in');
  expect(await mypi(env, repo, 'remote', 'on', '--sessions')).toContain('(connected)');
}, 180_000);
afterAll(async () => {
  await chrome?.close();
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

/** Set a React-controlled field's value as typing or choosing would. */
const set = (selector: string, value: string) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype
    : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
})()`;
const click = (label: string) =>
  `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled).click()`;
/** Where each row opens: the session's title is the computer's to choose. */
const rows = () =>
  chrome.evaluate<string[]>(
    "[...document.querySelectorAll('.work-rows .work-row')].map((r) => r.getAttribute('href'))",
  );
const result = () => `#/p/${robot}/research/${encodeURIComponent(`${ann.id}:r_speed`)}`;
const live = () => `/app/computer/${link}#/sessions/${session}`;

describe.skipIf(!ready)('Work on the dashboard: runs and sessions in one list', () => {
  it('starts a session on the paired computer', async () => {
    chrome = await openChrome({ width: 1280, height: 800 });
    await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
    await chrome.goto(`${server.base}/app/pair`);
    const code = await chrome.waitFor<string>(
      "document.querySelector('[data-code]')?.dataset.code",
    );
    expect(await mypi(env, repo, 'remote', 'pair', code)).toContain('Paired:');
    await chrome.waitFor("location.pathname.startsWith('/app/computer/')", 30_000);
    link = await chrome.evaluate<string>("location.pathname.split('/')[3]");
    await chrome.waitFor("!!document.querySelector('main.main')");
    await chrome.evaluate("location.hash = '#/sessions/new'");
    await chrome.waitFor(
      `!!document.querySelector('select option[value=${JSON.stringify(repo)}]')`,
    );
    await chrome.evaluate(set('.new-session textarea', 'Speed up the importer'));
    await chrome.evaluate(click('Start'));
    await chrome.waitFor(
      "/^#\\/sessions\\/[\\w-]+$/.test(location.hash) && location.hash !== '#/sessions/new'",
      30_000,
    );
    session = await chrome.evaluate<string>("decodeURIComponent(location.hash.split('/')[2])");
    await chrome.waitFor(
      "document.body.innerText.includes('Looking at the importer now.')",
      60_000,
    );
    expect(chrome.errors).toEqual([]);
  }, 180_000);

  it("lists the server's result and the computer's session, each opening where it is", async () => {
    await chrome.goto(`${server.base}/app#/work`);
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Work'");
    for (const href of [result(), live()])
      await chrome.waitFor(
        `!!document.querySelector(${JSON.stringify(`a.work-row[href=${JSON.stringify(href)}]`)})`,
        30_000,
      );
    expect((await rows()).sort()).toEqual([result(), live()].sort());
    expect(await chrome.evaluate<string>('document.querySelector("main").innerText')).toContain(
      RUN,
    );
    // One project: the computer's id for it is the server's, worked out in the browser. With one
    // project there is nothing to choose, so the client's filters offer no Project.
    expect(
      await chrome.evaluate<boolean>('!!document.querySelector(\'select[aria-label="Project"]\')'),
    ).toBe(false);
    expect(
      await chrome.evaluate<string[]>(
        "[...document.querySelectorAll('.work-row .work-project')].map((p) => p.innerText.trim())",
      ),
    ).toEqual(['robot', 'robot']);
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('filters by kind and project, with the choice in the address', async () => {
    await chrome.evaluate(set('select[aria-label="Kind"]', 'sessions'));
    await chrome.waitFor("location.hash === '#/work?kind=sessions'");
    await chrome.waitFor("document.querySelectorAll('.work-rows .work-row').length === 1");
    expect(await rows()).toEqual([live()]);
    await chrome.evaluate(set('select[aria-label="Kind"]', 'runs'));
    await chrome.waitFor("location.hash === '#/work?kind=runs'");
    await chrome.waitFor("document.querySelectorAll('.work-rows .work-row').length === 1");
    expect(await rows()).toEqual([result()]);
    // The shell marks Runs: the same list, of runs alone.
    expect(
      await chrome.evaluate<string>(
        `document.querySelector('.shell-side a[aria-current="page"]')?.innerText.split('\\n')[0]`,
      ),
    ).toBe('Research runs');
    // A project chosen in the address (as the client's project page links it): both are in it.
    await chrome.evaluate(`location.hash = ${JSON.stringify(`#/work?project=${robot}`)}`);
    await chrome.waitFor(
      `document.querySelector('select[aria-label="Project"]')?.value === ${JSON.stringify(robot)}`,
    );
    expect(
      await chrome.evaluate<string[]>(
        '[...document.querySelectorAll(\'select[aria-label="Project"] option\')].map((o) => o.innerText)',
      ),
    ).toEqual(['All projects', 'robot']);
    await chrome.waitFor("document.querySelectorAll('.work-rows .work-row').length === 2");
    expect((await rows()).sort()).toEqual([result(), live()].sort());
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it("shows both on the project's Work tab, and the computer on its Settings", async () => {
    await chrome.goto(`${server.base}/app#/p/${robot}/work`);
    await chrome.waitFor(`document.querySelectorAll('.work-rows .work-row').length === 2`, 30_000);
    expect((await rows()).sort()).toEqual([result(), live()].sort());
    await chrome.goto(`${server.base}/app#/p/${robot}/settings`);
    await chrome.waitFor("document.body.innerText.includes('On your computers')");
    const open = await chrome.waitFor<string>(
      "[...document.querySelectorAll('a')].find((a) => a.innerText.trim() === 'Open it there')?.getAttribute('href')",
      30_000,
    );
    expect(open).toMatch(new RegExp(`^/app/computer/${link}#/p/git%3A[0-9a-f]{16}$`));
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('fits a phone: no sideways scroll, the bar along the bottom', async () => {
    await chrome.resize({ width: 390, height: 844, mobile: true });
    await chrome.goto(`${server.base}/app#/work`);
    await chrome.waitFor("document.querySelectorAll('.work-rows .work-row').length === 2", 30_000);
    expect(
      await chrome.evaluate<number>(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth',
      ),
    ).toBeLessThanOrEqual(0);
    expect(
      await chrome.evaluate<number>(
        "document.querySelector('nav.shell-tabs')?.getClientRects().length ?? 0",
      ),
    ).toBe(1);
    expect(chrome.errors).toEqual([]);
    // End the session from its computer's page.
    await chrome.goto(`${server.base}/app/computer/${link}#/sessions/${session}`);
    await chrome.waitFor(
      "[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'End')",
      30_000,
    );
    await chrome.evaluate(click('End'));
    await chrome.waitFor(
      "[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Continue')",
      60_000,
    );
    ended = true;
  }, 120_000);
});
