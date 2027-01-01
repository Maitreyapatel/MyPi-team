// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { LinkView } from '@mypi/protocol';
import { computerName } from '../../apps/dashboard/src/shell.js';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { haveClient, MYPI, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { app, cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { fakeModel, useFakeModel } from '../helpers/fake-model.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { tripWatch, watchesOn } from '../helpers/watch.js';

// A computer's page in a real browser: pair with the code it shows, open the computer, read and
// correct a note about you through the relay, open its first-run page from Get started on the
// cloud's Today, see its watch that got worse there and investigate it, measure goals in a
// repository of the computer's, on a phone-sized screen too, sign in again and land where an alert
// pointed, and see it go offline. The client draws one shell with the cloud's parts.
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
/** This computer, open in the rail's list of computers. */
const HERE = `document.querySelector('.shell-foot section[aria-label="Computers"] a[aria-current="page"]')`;
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = haveClient && !!chromePath() && existsSync(join(DIST, 'computer.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
let link = '';
let model: Awaited<ReturnType<typeof fakeModel>> | undefined;
const browsers: Chrome[] = [];
const cookieValue = () => ann.cookie.replace(/^mypi_s=/, '');
async function browser(options: { width?: number; mobile?: boolean } = {}) {
  const chrome = await openChrome(options);
  browsers.push(chrome);
  await chrome.cookie(server.base, 'mypi_s', cookieValue());
  return chrome;
}
/** Pair `chrome` with the code its page shows, typed at the computer. */
async function pairByCode(chrome: Chrome) {
  await chrome.goto(`${server.base}/app/pair`);
  const code = await chrome.waitFor<string>("document.querySelector('[data-code]')?.dataset.code");
  expect(await mypi(env, repo, 'remote', 'pair', code)).toContain('Paired:');
  await chrome.waitFor("location.pathname.startsWith('/app/computer/')");
  link = await chrome.evaluate<string>("location.pathname.split('/')[3]");
  await chrome.waitFor(
    "document.querySelector('main.main') && !document.body.innerText.includes('Connecting')",
  );
}
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-remote-page-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  env = testEnv(join(dir.path, 'ann'), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
    FAKE_COOKIE: ann.cookie,
  });
  mkdirSync(env.HOME, { recursive: true });
  repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'remember', '--global', 'Prefers short answers');
  expect(await mypi(env, repo, 'login', server.base)).toContain('Signed in');
  expect(await mypi(env, repo, 'remote', 'on')).toContain('(connected)');
}, 180_000);
afterAll(async () => {
  for (const chrome of browsers) await chrome.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await model?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)("a computer's page in the cloud", () => {
  it('pairs this browser with a code, then shows the computer and its notes about you', async () => {
    const chrome = await browser();
    await pairByCode(chrome);
    expect(link).toMatch(/^[\w-]{22}$/);
    // The rail shows this computer open and online; its places are the computer's own (0.29: the
    // cloud adds none, and the rail lists the computer's projects). Ask MyPi is here.
    await chrome.waitFor(`!!${HERE}?.querySelector('.shell-dot.on')`);
    expect(await chrome.evaluate<string>(`${HERE}.textContent`)).toContain(', online');
    expect(
      await chrome.evaluate<string>(
        `document.querySelector('.shell-side nav[aria-label="Places"]')?.innerText ?? ''`,
      ),
    ).toMatch(/Today[\s\S]*Work[\s\S]*Knowledge/);
    expect(await chrome.evaluate<boolean>("!!document.querySelector('.shell-ask')")).toBe(true);
    // Its Today, once the computer has answered.
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Today'");
    await chrome.go('#/memories/you');
    await chrome.waitFor("document.body.innerText.includes('Prefers short answers')");
    // The key cannot be read out of the browser.
    expect(
      await chrome.evaluate<boolean>(`new Promise((resolve) => {
        const open = indexedDB.open('mypi-remote');
        open.onsuccess = () => {
          const get = open.result.transaction('keys').objectStore('keys').get('browser');
          get.onsuccess = () => resolve(get.result.pair.privateKey.extractable);
        };
      })`),
    ).toBe(false);
    expect(chrome.errors).toEqual([]);
  }, 120_000);

  it("goes back to the dashboard's pages from the computer's rail", async () => {
    const chrome = browsers[0]!;
    const href = (label: string) =>
      chrome.evaluate<string>(
        `[...document.querySelectorAll('.shell-side a')].find((a) => a.innerText.split('\\n')[0].trim() === ${JSON.stringify(label)}).getAttribute('href')`,
      );
    // No place of the cloud's own: the dashboard's projects are a page there, not here.
    expect(
      await chrome.evaluate<string[]>(
        "[...document.querySelectorAll('.shell-side a')].map((a) => a.getAttribute('href')).filter((h) => h.startsWith('/app#/projects'))",
      ),
    ).toEqual([]);
    // The brand leads to the dashboard's Today, with every computer's items.
    expect(await href('MyPi Cloud')).toBe('/app#/');
    expect(await href('Help')).toBe('/docs');
    // The computer's own Team page points to the cloud's teams instead.
    await chrome.go('#/team');
    await chrome.waitFor('!!document.querySelector(\'a[href="/app#/teams"]\')');
    await chrome.go('#/memories/you');
    await chrome.waitFor("document.body.innerText.includes('Prefers short answers')");
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it("leads from the computer's rail to the central Agents, with Your MyPi and its experts (0.39)", async () => {
    const chrome = browsers[0]!;
    const page = await chrome.evaluate<string>("location.href.split('#')[0]");
    await chrome.evaluate(
      `[...document.querySelectorAll('.shell-side a')].find((a) => a.innerText.split('\\n')[0].trim() === 'Agents').click()`,
    );
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Agents'");
    // The cloud's own page, as People and Board are (0.39), not one inside the computer's.
    expect(await chrome.evaluate<string>('location.hash')).toBe('#/agents');
    expect(await chrome.evaluate<string>('location.pathname')).not.toContain(link);
    // The experts come from the computer, through the relay: this one has none yet.
    await chrome.waitFor("document.body.innerText.includes('No experts yet.')");
    expect(
      await chrome.evaluate<string>("document.querySelector('main')?.innerText ?? ''"),
    ).toContain('Your MyPi');
    expect(await chrome.evaluate<boolean>("!!document.querySelector('main .notice.error')")).toBe(
      false,
    );
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(join(SHOTS, 'agents-computer.png'), await chrome.screenshot(true));
    }
    await chrome.goto(`${page}#/memories/you`);
    await chrome.waitFor("document.body.innerText.includes('Prefers short answers')");
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('corrects a note about you from the browser; the computer has it', async () => {
    const chrome = browsers[0]!;
    await chrome.evaluate(`[...document.querySelectorAll('article.note')]
      .find((a) => a.innerText.includes('Prefers short answers'))
      .querySelector('button:not([disabled])') && [...[...document.querySelectorAll('article.note')]
      .find((a) => a.innerText.includes('Prefers short answers')).querySelectorAll('button')]
      .find((b) => b.innerText === 'Correct').click()`);
    await chrome.waitFor('!!document.querySelector(\'textarea[aria-label="Corrected note"]\')');
    await chrome.evaluate(`(() => {
      const area = document.querySelector('textarea[aria-label="Corrected note"]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, 'Prefers short, direct answers');
      area.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('button')].find((b) => b.innerText === 'Save correction').click();
    })()`);
    await chrome.waitFor("document.body.innerText.includes('Prefers short, direct answers')");
    expect(await mypi(env, repo, 'memory', 'list')).toContain('Prefers short, direct answers');
    // It went through a paired browser: the computer logged it, without the text. (Its whole log,
    // not the last ten lines `mypi remote --json` gives: the page reads again after a change, and
    // its shell keeps asking for Today, so on a busy machine the edit can be older than those.)
    const log = JSON.parse(await mypi(env, repo, 'remote', '--json')) as {
      activity: { op: string }[];
    };
    expect(JSON.stringify(log.activity)).not.toContain('direct answers');
    const file = readdirSync(env.MYPI_DATA_DIR, { recursive: true, encoding: 'utf8' }).find(
      (path) => basename(path) === 'remote.log',
    );
    const whole = readFileSync(join(env.MYPI_DATA_DIR, file ?? 'remote.log'), 'utf8');
    const ops = whole
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { op: string }).op);
    expect(ops).toContain('memory/edit');
    expect(whole).not.toContain('direct answers');
  }, 60_000);

  it("opens the computer's first-run page from Get started on the cloud's Today", async () => {
    const chrome = browsers[0]!;
    // Get started in three steps (0.32). The computer is online, paired with this browser, and
    // lets it start runs: the goal step opens its first-run page here, and its link names it.
    await chrome.goto(`${server.base}/app#/`);
    const steps = `[...document.querySelectorAll('section.get-started ol > li')]`;
    const goal = `${steps}.find((li) => li.querySelector('strong').firstChild.textContent === 'Pick a repository and a goal')`;
    const open = `[...(${goal}?.querySelectorAll('a') ?? [])].find((a) => a.innerText.startsWith('Find a goal on '))`;
    await chrome.waitFor(`!!${open}`, 30_000);
    const views = (await app<{ links: LinkView[] }>(server.base, ann.cookie, 'GET', 'links')).body
      .links;
    expect(await chrome.evaluate<string>(`${open}.innerText`)).toBe(
      `Find a goal on ${computerName(views.find((v) => v.id === link)!)}`,
    );
    expect(
      await chrome.evaluate<string[]>(
        `${steps}.map((li) => li.querySelector('strong').firstChild.textContent)`,
      ),
    ).toEqual(['Install', 'An agent to do the work', 'Your team', 'Pick a repository and a goal']);
    // Signed in, so the install is done; no run yet.
    expect(
      await chrome.evaluate<boolean[]>(`${steps}.map((li) => li.classList.contains('done'))`),
    ).toEqual([true, expect.any(Boolean), false, false]);
    const page = `/app/computer/${link}#/start`;
    expect(await chrome.evaluate<string>(`${open}.getAttribute('href')`)).toBe(page);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await chrome.resize({ width: 1280, height: 800, mobile: false });
      writeFileSync(join(SHOTS, 'today-start-computer-online.png'), await chrome.screenshot(true));
    }
    await chrome.evaluate(`${open}.click()`);
    await chrome.waitFor(`location.pathname + location.hash === ${JSON.stringify(page)}`);
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Find a goal'", 30_000);
    // This browser may start a run there: the page asks the computer which agent can do the work.
    await chrome.waitFor("!!document.querySelector('main ol.start-steps')", 30_000);
    expect(await chrome.evaluate<string>('document.body.innerText')).not.toContain(
      'This browser can only look',
    );
    expect(chrome.errors).toEqual([]);
    await chrome.goto(`${server.base}/app/computer/${link}#/memories/you`);
    await chrome.waitFor("document.body.innerText.includes('Prefers short, direct answers')");
  }, 120_000);

  it("shows the computer's watch that got worse on the cloud's Today; it opens there and is investigated from here", async () => {
    const chrome = browsers[0]!;
    const watch = await tripWatch(env, repo);
    // The cloud's Today asks the computer for its own, in this browser, and says what the item is.
    const item = `[...document.querySelectorAll('main li.need')].find((li) => li.querySelector('.tag')?.innerText === 'Watch')`;
    await chrome.goto(`${server.base}/app#/`);
    await chrome.waitFor(`!!${item}`, 30_000);
    expect(await chrome.evaluate<string>(`${item}.querySelector('.need-title').innerText`)).toMatch(
      /^latency_ms got worse: 100 → 130 ms at \w{7}$/,
    );
    // Its link is the computer's page here, at the watch.
    const page = `/app/computer/${link}#/watch/${encodeURIComponent(watch.id)}`;
    const open = `[...${item}.querySelectorAll('a')].find((a) => a.innerText === 'Open')`;
    expect(await chrome.evaluate<string>(`${open}.getAttribute('href')`)).toBe(page);
    await chrome.evaluate(`${open}.click()`);
    await chrome.waitFor(`location.pathname + location.hash === ${JSON.stringify(page)}`);
    await chrome.waitFor(
      "!!document.querySelector('main .watch-page') && document.querySelector('main h1')?.innerText.includes('speed')",
      30_000,
    );
    // "Investigate it" from this browser starts an Investigate run on the computer. It needs a
    // model to start: a local fake one, never a real provider.
    model = await fakeModel(() => ({ text: 'Nothing to add.' }));
    await useFakeModel(env.HOME, model.url);
    await chrome.goto(`${server.base}/app#/`);
    await chrome.waitFor(`!!${item}`, 30_000);
    const button = (within: string) =>
      `[...${item}.querySelectorAll(${JSON.stringify(within)})].find((b) => b.innerText === 'Investigate it')`;
    await chrome.evaluate(`${button('.actions button')}.click()`);
    await chrome.waitFor(`!!${button('.need-ask button.primary')}`);
    await chrome.evaluate(`${button('.need-ask button.primary')}.click()`);
    await chrome.waitFor("document.body.innerText.includes('Started. It shows under Work.')");
    let investigation: string | null = null;
    for (let i = 0; i < 60 && !investigation; i++) {
      investigation = (await watchesOn(env, repo)).find((w) => w.id === watch.id)!.investigation;
      if (!investigation) await new Promise((r) => setTimeout(r, 250));
    }
    const runs = JSON.parse(await mypi(env, repo, 'research', 'list', '--json')) as {
      id: string;
      name: string;
      kind: string;
    }[];
    const run = runs.find((r) => r.id === investigation);
    expect(run).toMatchObject({
      kind: 'explore',
      name: `speed-why-${watch.trippedCommit!.slice(0, 7)}`,
    });
    // It went through this browser: the computer logged it.
    const file = readdirSync(env.MYPI_DATA_DIR, { recursive: true, encoding: 'utf8' }).find(
      (path) => basename(path) === 'remote.log',
    );
    expect(readFileSync(join(env.MYPI_DATA_DIR, file ?? 'remote.log'), 'utf8')).toContain(
      '"research/watch/investigate"',
    );
    await mypi(env, repo, 'research', 'stop', run!.name, '--now');
    expect(chrome.errors).toEqual([]);
    // Back on the computer's page, where the tests after this one expect this browser.
    await chrome.goto(`${server.base}/app/computer/${link}#/memories/you`);
    await chrome.waitFor("document.body.innerText.includes('Prefers short, direct answers')");
  }, 300_000);

  it("measures goals in a repository on the computer's first-run page, through the relay", async () => {
    const chrome = browsers[0]!;
    // A tiny repository whose test fails: MyPi offers to make it pass, after one run of the tests.
    // Pi has a model since the watch above, so an agent can do the work.
    const tiny = await gitRepo(join(dir.path, 'tiny'), {
      'package.json': JSON.stringify({
        name: 'tiny',
        private: true,
        scripts: { test: 'node --test' },
      }),
      'add.js': 'exports.add = (a, b) => a - b;\n',
      'add.test.js': [
        "const test = require('node:test');",
        "const assert = require('node:assert');",
        "const { add } = require('./add.js');",
        "test('adds', () => assert.equal(add(1, 2), 3));",
        '',
      ].join('\n'),
    });
    // A project the computer knows: a remote call may name only those folders.
    await mypi(env, tiny, 'remember', '--project', 'The tests run with node --test');
    await chrome.goto(
      `${server.base}/app/computer/${link}#/start?repo=${encodeURIComponent(tiny)}`,
    );
    const card = "document.querySelector('main .goal-card strong')?.innerText";
    await chrome.waitFor(card, 120_000);
    expect(await chrome.evaluate<string>(card)).toBe('Make the tests pass');
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(join(SHOTS, 'computer-start-goal.png'), await chrome.screenshot(true));
    }
    const file = readdirSync(env.MYPI_DATA_DIR, { recursive: true, encoding: 'utf8' }).find(
      (path) => basename(path) === 'remote.log',
    );
    expect(readFileSync(join(env.MYPI_DATA_DIR, file ?? 'remote.log'), 'utf8')).toContain(
      '"research/goals"',
    );
    expect(chrome.errors).toEqual([]);
    await chrome.goto(`${server.base}/app/computer/${link}#/memories/you`);
    await chrome.waitFor("document.body.innerText.includes('Prefers short, direct answers')");
  }, 180_000);

  it('works on a phone-sized screen, paired on its own', async () => {
    const phone = await browser({ width: 400, mobile: true });
    await pairByCode(phone);
    await phone.go('#/memories/you');
    await phone.waitFor("document.body.innerText.includes('Prefers short, direct answers')");
    const wide = await phone.evaluate<number>('document.documentElement.scrollWidth');
    expect(wide).toBeLessThanOrEqual(401);
    // The bar along the bottom has the places; the rail on the left is gone.
    expect(
      await phone.evaluate<string>("document.querySelector('nav.shell-tabs')?.innerText ?? ''"),
    ).toMatch(/Today[\s\S]*Work[\s\S]*Knowledge[\s\S]*More/);
    expect(
      await phone.evaluate<number>(
        `document.querySelector('.shell-side nav[aria-label="Places"]').getClientRects().length`,
      ),
    ).toBe(0);
    expect(await mypi(env, repo, 'remote')).toMatch(/Paired browsers \(2\)/);
  }, 120_000);

  it('pairs the computer’s own browser in one click', async () => {
    const out = await mypi(env, repo, 'remote', 'pair', '--no-browser');
    const address = /(http\S+\/app\/pair#\S+)/.exec(out)![1]!;
    const own = await browser();
    await own.goto(address);
    await own.waitFor("location.pathname.startsWith('/app/computer/')");
    // The secret left the address bar at once.
    expect(await own.evaluate<string>('location.hash')).toBe('');
    await own.waitFor("!!document.querySelector('main.main')");
    expect(await mypi(env, repo, 'remote')).toMatch(/Paired browsers \(3\)/);
  }, 120_000);

  it('asks at sign-in, and pairs the browser that approved it in one click', async () => {
    const bob = await signUp(server, 'Bob');
    const handed = join(dir.path, 'handed.txt');
    writeFileSync(handed, '');
    const home = testEnv(join(dir.path, 'bob'), {
      MYPI_TEAM_KEYRING: 'off',
      BROWSER: join(ROOT, 'tests', 'helpers', 'hand-to-chrome.mjs'),
      HAND_TO_FILE: handed,
    });
    mkdirSync(home.HOME, { recursive: true });
    await mypi(home, repo, 'setup', '--local');
    // A terminal (the question is asked only there), answering yes.
    const login = spawn('script', ['-qfec', `${MYPI} login ${server.base}`, '/dev/null'], {
      env: home,
      cwd: repo,
    });
    let said = '';
    login.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString();
      if (/\[y\/N\]\s*$/.test(said) && !said.includes('<answered>')) {
        said += '<answered>';
        login.stdin.write('y\n');
      }
    });
    const done = new Promise<number | null>((resolve) => login.on('exit', resolve));
    // The browser that opens approves the sign-in, then lands on this computer's page.
    const chrome = await openChrome();
    browsers.push(chrome);
    await chrome.cookie(server.base, 'mypi_s', bob.cookie.replace(/^mypi_s=/, ''));
    let address = '';
    for (let i = 0; i < 300 && !address; i++) {
      address = readFileSync(handed, 'utf8').trim();
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(address).toContain('/cli?');
    await chrome.goto(address);
    await chrome.waitFor("!!document.querySelector('button[value=approve]')");
    await chrome.evaluate("document.querySelector('button[value=approve]').click()");
    await chrome.waitFor("location.pathname.startsWith('/app/computer/')", 60_000);
    await chrome.waitFor("!!document.querySelector('main.main')", 30_000);
    expect(await done).toBe(0);
    expect(said).toContain('Use this computer from the dashboard?');
    expect(said).toContain('This browser is paired');
    await mypi(home, repo, 'daemon', 'stop').catch(() => {});
  }, 180_000);

  it('signs in again and lands where the link pointed, # part and all (an alert opens Today)', async () => {
    const fresh = await openChrome();
    browsers.push(fresh);
    await fresh.goto(`${server.base}/app/computer/${link}#/memories/you`);
    await fresh.waitFor("location.pathname === '/signin' && !!document.querySelector('#password')");
    await fresh.evaluate(`(() => {
      document.querySelector('#email').value = ${JSON.stringify(ann.email)};
      document.querySelector('#password').value = 'correct horse battery';
      document.querySelector('form').submit();
    })()`);
    await fresh.waitFor(`location.pathname === ${JSON.stringify(`/app/computer/${link}`)}`);
    expect(await fresh.evaluate<string>('location.hash')).toBe('#/memories/you');
    // This browser is not paired yet: the page says so, in the shell.
    await fresh.waitFor(
      "document.querySelector('main h1')?.innerText.startsWith('Pair this browser')",
    );
    expect(fresh.errors).toEqual([]);
  }, 60_000);

  it('says the computer is offline when it is, in the same shell', async () => {
    const chrome = browsers[0]!;
    await mypi(env, repo, 'daemon', 'stop');
    await chrome.waitFor(`!!${HERE}?.querySelector('.shell-dot.off')`, 40_000);
    await chrome.goto(`${server.base}/app/computer/${link}`);
    await chrome.waitFor("document.body.innerText.includes('is offline')");
    expect(await chrome.evaluate<string>(`${HERE}.textContent`)).toContain(', offline');
    expect(
      await chrome.evaluate<string>("document.querySelector('.shell-brand')?.getAttribute('href')"),
    ).toBe('/app#/');
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      for (const size of [
        { width: 1280, height: 800, mobile: false },
        { width: 390, height: 844, mobile: true },
      ]) {
        await chrome.resize(size);
        for (const scheme of ['light', 'dark'] as const) {
          await chrome.setScheme(scheme);
          await new Promise((r) => setTimeout(r, 200));
          writeFileSync(
            join(SHOTS, `computer-offline-${scheme}-${size.width}.png`),
            await chrome.screenshot(true),
          );
        }
      }
      await chrome.resize({ width: 1280, height: 800, mobile: false });
    }
    // Back again when the computer is.
    await mypi(env, repo, 'remote');
    await chrome.waitFor("!!document.querySelector('main.main')", 40_000);
  }, 120_000);
});
