// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The dashboard in light and dark, in a real browser: Today (with a computer's watch that got
// worse), Work, a team's board and a goal on it (0.36), a project (each of its four tabs, What was tried and one result), Memory, Account,
// the guides, pairing, a computer's page (its Today and the client's Kit), the panel a computer's
// page shows before it opens, and a server page, each at 1280 and 390 pixels wide. Each must show
// its landmark and the shell (the rail, or the bar along the bottom on a phone), log no error, not
// scroll sideways, and follow the system's scheme. A theme stored in this browser wins over the
// system's after a reload, on each page the build makes, and Account's choice applies at once.
// MYPI_UI_SHOTS=DIR also saves every visit, the whole page, as DIR/<page>-<scheme>-<width>.png.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { MeResponse, PushResult } from '@mypi/protocol';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, note, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { goalId } from '../helpers/goals.js';
import { fakeLink } from '../helpers/links.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';
import { tripWatch } from '../helpers/watch.js';

const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = haveClient && !!chromePath() && existsSync(join(DIST, 'computer.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
];
const SCHEMES: Scheme[] = ['light', 'dark'];
const REPORT = `## What changed

Batching the writes made most of the gain. The rest came from preparing statements once.

#### Numbers

| Batch | Rows per second |
| --- | --- |
| 1 | 1200 |
| 64 | 4480 |

\`\`\`sh
pnpm bench --rows 100000
\`\`\`

#### Next

1. Try a bulk loader for large files.
2. Measure on the production machine.
`;

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
let chrome: Chrome;
let robot = '';
let run = '';
/** A goal on the board of Ann's team (0.36). */
let goal = '';
let link = '';
/** A second computer of Ann's that this browser is not paired with: its page shows a panel. */
let other = '';

const v3 = <T>(method: string, path: string, body?: unknown) =>
  v1<T>(server.base, ann.token, method, path, body, 3);
/** A run at work in the project's Work tab (a live card lasts ten minutes unless sent again). */
const keepLive = () =>
  v3('PUT', 'live', {
    project: robot,
    uid: `${ann.id}:r_grip`,
    card: {
      name: 'Gentler grip',
      goal: 'Lower the peak grip force without dropping a box.',
      state: 'running',
      metric: 'peak_newtons',
      direction: 'minimize',
      baseline: 52,
      best: 41,
      experiments: 4,
      kept: 1,
    },
  });
/** Seed a project with notes, a finished result and a live run, and a session for Memory. */
async function seed() {
  const me = (await v3<MeResponse>('GET', 'me')).body.projects.find((p) => p?.remote === 'me:')!.id;
  robot = (
    await v3<{ id: string }>('POST', 'projects', { name: 'robot', remote: 'github.com/acme/robot' })
  ).body.id;
  run = `${ann.id}:r_speed`;
  const learned = (days: number) => ({ learned: Date.now() - days * 86_400_000 });
  const pushed = await v3<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(robot, {
        kind: 'note',
        uid: 'n1',
        patch: note('Calibrate the arm before each run', learned(2)),
      }),
      op(robot, {
        kind: 'note',
        uid: 'n2',
        patch: note('Lift boxes with both grippers', { type: 'decision', ...learned(1) }),
      }),
      op(robot, {
        kind: 'run',
        uid: run,
        patch: {
          name: 'Faster imports',
          goal: 'Make the nightly import job twice as fast without using more memory.',
          state: 'done',
          metric: 'rows_per_second',
          direction: 'maximize',
          baseline: 1200,
          best: 4480,
          experiments: 9,
          kept: ['One transaction per batch of 64 rows', 'Prepare the insert statement once'],
          verdict: 'confirmed',
          branch: 'research/faster-imports',
          findings: ['Throughput is limited by transaction count, not by row size.'],
          // 0.30: what it measured, a kept change and a dead end.
          tried: [
            {
              n: 5,
              cause: 'Bigger batches mean fewer commits',
              change: 'Batches of 1024 rows instead of 64',
              expected: 5200,
              measured: 4300,
              base: 4480,
              result: 'discarded',
              gain: -180,
              agent: 'claude-code',
              model: 'claude-code/opus',
              at: Date.now() - 5_400_000,
            },
            {
              n: 3,
              cause: 'Each row is its own transaction',
              change: 'One transaction per batch of 64 rows',
              expected: 4000,
              measured: 4480,
              base: 1200,
              result: 'kept',
              gain: 3280,
              agent: 'pi',
              model: null,
              at: Date.now() - 7_200_000,
            },
          ],
          playbook: [{ section: 'worked', text: 'Batching writes.' }],
          report: REPORT,
          finished: Date.now() - 3_600_000,
        },
      }),
      op(me, {
        kind: 'summary',
        uid: 'e1',
        patch: {
          goal: 'Fixed the gripper',
          summary: 'Found the force limit was too low and raised it.',
          decisions: ['Keep the limit at 40 N'],
          openThreads: ['Force limit on the second arm'],
          nextStep: 'Tune the force limit',
          scope: 'github.com/acme/robot',
          scopeName: 'robot',
          started: Date.now() - 3_600_000,
          ended: Date.now() - 1_800_000,
        },
      }),
    ],
  });
  expect(pushed.body.results.map((r) => r.error ?? 'ok')).toEqual(['ok', 'ok', 'ok', 'ok']);
  expect((await keepLive()).status).toBe(200);
  const team = (await v3<{ id: string }>('POST', 'teams', { name: 'Acme' })).body.id;
  const web = (
    await v3<{ id: string }>('POST', 'projects', {
      name: 'web',
      remote: 'github.com/acme/web',
      team,
    })
  ).body.id;
  goal = goalId();
  const made = await v3('POST', `projects/${web}/goals`, {
    id: goal,
    text: 'Keep drafts when offline',
    why: 'A train has no network.',
    check: { kind: 'command', command: 'pnpm test drafts' },
  });
  expect(made.status).toBe(200);
}

const has = (selector: string) => `!!document.querySelector(${JSON.stringify(selector)})`;
const h1 = (text: string) =>
  `[...document.querySelectorAll('main h1')].some((h) => h.innerText.includes(${JSON.stringify(text)}))`;
const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
const both = (...all: string[]) => all.map((one) => `(${one})`).join(' && ');
/** The shell around the page: its rail, or on a phone its bar along the bottom. */
const shell = `[...document.querySelectorAll('.shell-side nav[aria-label="Places"], nav.shell-tabs')].some((n) => n.getClientRects().length > 0)`;
/** Today has an item of the kind `label`, in the client's words for it. */
const needs = (label: string) =>
  `[...document.querySelectorAll('main li.need .tag')].some((tag) => tag.innerText === ${JSON.stringify(label)})`;
/** This computer is the open one in the rail's list of computers. */
const opened = (id: string) =>
  `document.querySelector('.shell-foot section[aria-label="Computers"] a[aria-current="page"]')?.getAttribute('href') === ${JSON.stringify(`/app/computer/${id}#/`)}`;
interface Page {
  name: string;
  path: string;
  /** What tells that the page has rendered: an expression for the browser. */
  shows: string;
}
/** Every page this test opens, by the name its screenshots take. */
const pages = (): Page[] => [
  // With the computer's watch that got worse (0.31), from its own Today.
  {
    name: 'today',
    path: '/app#/',
    shows: both(h1('Today'), says('Gentler grip'), needs('Watch'), shell),
  },
  {
    name: 'work',
    path: '/app#/work',
    shows: both(h1('Work'), says('Gentler grip'), says('Faster imports'), shell),
  },
  // 0.36: the board in every state is in dashboard-board.test.ts.
  {
    name: 'board',
    path: '/app#/board',
    shows: both(h1('Board'), has('main .board-column.of-take a.board-card'), shell),
  },
  {
    name: 'board-older',
    path: '/app#/board/older',
    shows: both(h1('Set aside, and done before'), says('Nothing is set aside.')),
  },
  {
    name: 'board-results',
    path: '/app#/board/results',
    shows: both(h1('Results from before'), says('Nobody on your team has a run going')),
  },
  {
    name: 'goal',
    path: `/app#/board/${goal}`,
    shows: both(h1('Keep drafts when offline'), has('main .board-ways .copy-line'), shell),
  },
  // A project's four tabs (0.29): Overview, Work, Knowledge and Settings.
  {
    name: 'project',
    path: `/app#/p/${robot}`,
    shows: both(h1('robot'), has('#project-runs'), says('Recent activity'), shell),
  },
  {
    name: 'project-work',
    path: `/app#/p/${robot}/work`,
    shows: both(has('.work-rows div.work-row .badge'), has('.work-rows a.work-row .badge')),
  },
  {
    name: 'project-knowledge',
    path: `/app#/p/${robot}/knowledge`,
    shows: both(h1('robot'), says('Calibrate the arm')),
  },
  // What was tried (0.30): the run's dead end first, then its kept change, each with its numbers.
  {
    name: 'project-tried',
    path: `/app#/p/${robot}/knowledge?show=tried`,
    shows: both(
      h1('robot'),
      has('.tried-part .finding.dead-end'),
      has('.tried-part .finding.kept'),
      says('measured 4,300'),
      says('by you'),
    ),
  },
  {
    name: 'project-settings',
    path: `/app#/p/${robot}/settings`,
    shows: both(says('On your computers'), says('Where this project lives')),
  },
  {
    name: 'project-run',
    path: `/app#/p/${robot}/research/${encodeURIComponent(run)}`,
    shows: both(
      has('article.run .report table'),
      has('article.run .tried-list .finding.dead-end'),
      // Under the run's Attempts heading, the list's own headings are one level lower.
      has('article.run .tried-part > h3'),
      `!document.querySelector('article.run .tried-part > h2')`,
      says('Comments'),
    ),
  },
  {
    name: 'memory',
    path: '/app#/memory',
    shows: both(h1('Knowledge'), says('Fixed the gripper'), shell),
  },
  {
    name: 'account',
    path: '/app#/account',
    shows: both(h1('Account'), has("main [role='radiogroup'][aria-label='Theme']"), shell),
  },
  {
    name: 'docs',
    path: '/docs',
    shows: both(has(".help-nav a[aria-current='page']"), has('main.paper h2')),
  },
  { name: 'pair', path: '/app/pair', shows: has('[data-code]') },
  {
    name: 'computer',
    path: `/app/computer/${link}#/`,
    shows: both(opened(link), h1('Today'), shell),
  },
  // A computer this browser is not paired with: the panel, in the same shell.
  {
    name: 'computer-panel',
    path: `/app/computer/${other}#/`,
    shows: both(opened(other), h1('Pair this browser'), shell),
  },
  {
    name: 'computer-kit',
    path: `/app/computer/${link}#/kit`,
    shows: both(h1('Kit'), `document.querySelectorAll('main .kit figure.viz svg').length === 3`),
  },
  // The server's own page (html.ts): a blocked style would log a CSP error and stay unstyled.
  { name: 'signup', path: '/signup', shows: h1('Create your account') },
];

/** True once the page has not changed for a moment (its data is in), or after three seconds. */
const QUIET = `new Promise((resolve) => {
  const done = () => {
    observer.disconnect();
    clearTimeout(cap);
    resolve(true);
  };
  let timer = setTimeout(done, 150);
  const cap = setTimeout(done, 3000);
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(done, 150);
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
})`;
const SETTLED = `document.fonts.status === 'loaded' &&
  ![...document.querySelectorAll('p.muted')].some((p) => p.innerText.trim() === 'Loading…')`;
/** The next frame or two, so a changed scheme is on screen. */
const PAINTED = `new Promise((resolve) => {
  setTimeout(resolve, 100, true);
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
})`;
// `clientWidth`, not `innerWidth`: on a phone Chrome zooms a page that is too wide out to fit, and
// `innerWidth` grows with it, so `scrollWidth <= innerWidth` holds there even when it scrolls.
const MEASURED = `({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
  background: getComputedStyle(document.body).backgroundColor,
})`;
interface Measured {
  scrollWidth: number;
  clientWidth: number;
  background: string;
}
const background = async () => (await chrome.evaluate<Measured>(MEASURED)).background;
/** Open a page afresh: a full load, with no theme chosen and nothing kept from the page before. */
async function open(page: Page) {
  await chrome.evaluate(
    '(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} })()',
  );
  // By way of an empty page: an address that differs only after `#` would not load again.
  await chrome.goto('about:blank');
  await chrome.goto(`${server.base}${page.path}`);
  await chrome.waitFor(page.shows, 30_000);
  await chrome.evaluate(QUIET);
  await chrome.waitFor(SETTLED);
}
/** One page at one size, in both schemes; returns what is wrong with it. */
async function visit(page: Page, size: (typeof SIZES)[number]) {
  const problems: string[] = [];
  const where = `${page.name} at ${size.width}`;
  const before = chrome.errors.length;
  await open(page);
  const backgrounds: string[] = [];
  for (const scheme of SCHEMES) {
    await chrome.setScheme(scheme);
    await chrome.evaluate(PAINTED);
    const seen = await chrome.evaluate<Measured>(MEASURED);
    backgrounds.push(seen.background);
    if (seen.scrollWidth > seen.clientWidth)
      problems.push(
        `${where}, ${scheme}: scrolls sideways (${seen.scrollWidth} wide in ${seen.clientWidth})`,
      );
    if (SHOTS) {
      await chrome.evaluate(`scrollTo(0, 0), ${PAINTED}`);
      await writeFile(
        join(SHOTS, `${page.name}-${scheme}-${size.width}.png`),
        await chrome.screenshot(true),
      );
    }
  }
  const errors = [...new Set(chrome.errors.slice(before))];
  if (errors.length) problems.push(`${where}: console errors: ${errors.join(' | ')}`);
  if (backgrounds[0] === backgrounds[1])
    problems.push(`${where}: the same background (${backgrounds[0]}) in light and in dark`);
  return problems;
}
/** The page's background in each scheme, with no theme chosen. */
async function bySystem() {
  const seen = {} as Record<Scheme, string>;
  for (const scheme of SCHEMES) {
    await chrome.setScheme(scheme);
    await chrome.evaluate(PAINTED);
    seen[scheme] = await background();
  }
  expect(seen.light).not.toBe(seen.dark);
  return seen;
}

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-themes-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  await seed();
  // A computer with remote use on, for its page.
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
  // A watch of the computer's that got worse (0.31): Today lists it from there.
  await tripWatch(env, repo);
  chrome = await openChrome({ ...SIZES[0]!, scheme: 'light' });
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
  // Pair this browser with the code its page shows, typed at the computer.
  await chrome.goto(`${server.base}/app/pair`);
  const code = await chrome.waitFor<string>("document.querySelector('[data-code]')?.dataset.code");
  expect(await mypi(env, repo, 'remote', 'pair', code)).toContain('Paired:');
  await chrome.waitFor("location.pathname.startsWith('/app/computer/')", 30_000);
  link = await chrome.evaluate<string>("location.pathname.split('/')[3]");
  await chrome.waitFor(
    "document.querySelector('main.main') && !document.body.innerText.includes('Connecting')",
    30_000,
  );
  other = (await fakeLink(server.base, ann.token, { memory: 'Spare' })).link;
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
}, 300_000);
afterAll(async () => {
  await chrome?.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server?.close();
  await dir?.cleanup();
}, 60_000);

describe.skipIf(!ready)('the dashboard in light and dark', () => {
  it('serves the theme script under /app/assets, and every page loads it before its stylesheets', async () => {
    const res = await fetch(`${server.base}/app/assets/theme.v1.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toContain('immutable');
    const vendored = join(ROOT, 'vendor/mypi-client/apps/web/public/assets/theme.v1.js');
    expect(await res.text()).toBe(readFileSync(vendored, 'utf8'));
    for (const entry of ['index', 'docs', 'computer', 'pair']) {
      const html = readFileSync(join(DIST, `${entry}.html`), 'utf8');
      const script = html.indexOf('<script src="/app/assets/theme.v1.js"></script>');
      expect(script, entry).toBeGreaterThan(0);
      expect(script, entry).toBeLessThan(html.indexOf('rel="stylesheet"'));
      expect(html, entry).toContain('<meta name="color-scheme" content="light dark" />');
      expect(html.match(/<meta name="theme-color" media=/g), entry).toHaveLength(2);
    }
  });

  it('shows every page at 1280 and 390 wide, light and dark: no error, no sideways scroll, its own background in each scheme', async () => {
    await keepLive();
    const problems: string[] = [];
    for (const size of SIZES) {
      await chrome.resize(size);
      for (const page of pages()) problems.push(...(await visit(page, size)));
    }
    expect(problems).toEqual([]);
  }, 300_000);

  it("says a run's state in the client's words", async () => {
    await keepLive();
    await chrome.resize(SIZES[0]!);
    const texts = (selector: string) =>
      chrome.evaluate<string[]>(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.className + ': ' + el.innerText.trim())`,
      );
    await open(pages().find((p) => p.name === 'project-work')!);
    expect(await texts('.work-rows .work-row > .badge')).toEqual([
      'badge warn: running',
      'badge good: done',
    ]);
    await open(pages().find((p) => p.name === 'project-run')!);
    expect(await texts('.run-head h2 .badge')).toEqual(['badge good: done']);
    // The result reads like the client's run page: its headings, in its order.
    expect(
      await chrome.evaluate<string[]>(
        "[...document.querySelectorAll('article.run h3[id^=\"run-\"]')].map((h) => h.innerText.replace(/\\d+$/, '').trim())",
      ),
    ).toEqual(['How sure', 'Attempts', 'What this run learned', 'Playbook', 'Report', 'Comments']);
    expect(await texts('.stat-tiles dt')).toEqual([': Started at', ': Best kept', ': Attempts']);
  }, 60_000);

  it('keeps a stored choice of theme over the system scheme after a reload, on each page the build makes', async () => {
    await chrome.resize(SIZES[0]!);
    // One page per HTML entry: index.html, docs.html, pair.html and computer.html.
    const entries = ['today', 'docs', 'pair', 'computer'];
    for (const page of pages().filter((p) => entries.includes(p.name))) {
      await open(page);
      const system = await bySystem();
      for (const [choice, scheme] of [
        ['dark', 'light'],
        ['light', 'dark'],
      ] as const) {
        await chrome.evaluate(
          `localStorage.setItem('mypi.theme', ${JSON.stringify(choice)}); window.stale = true;`,
        );
        await chrome.setScheme(scheme);
        await chrome.reload();
        await chrome.waitFor(`!window.stale && (${page.shows})`, 30_000);
        expect(
          await chrome.evaluate<string>('document.documentElement.dataset.theme ?? ""'),
          page.name,
        ).toBe(choice);
        expect(await background(), `${page.name}: ${choice} chosen, system ${scheme}`).toBe(
          system[choice],
        );
      }
    }
  }, 120_000);

  it('changes the theme from Account at once, and Auto follows the system again', async () => {
    await chrome.resize(SIZES[0]!);
    const before = chrome.errors.length;
    await open(pages().find((p) => p.name === 'account')!);
    const system = await bySystem();
    await chrome.setScheme('light');
    const choice = (label: string) =>
      `[...document.querySelectorAll("main [role='radiogroup'][aria-label='Theme'] [role='radio']")].find((b) => b.innerText === ${JSON.stringify(label)})`;
    const state = () =>
      chrome.evaluate<{ stored: string | null; checked: string[]; bars: string[] }>(`({
        stored: localStorage.getItem('mypi.theme'),
        checked: [...document.querySelectorAll("main [aria-label='Theme'] [aria-checked='true']")].map((b) => b.innerText),
        bars: [...document.querySelectorAll("meta[name='theme-color']")].map((m) => m.content),
      })`);
    const auto = await state();
    expect(auto).toMatchObject({ stored: null, checked: ['Auto'] });
    await chrome.evaluate(`${choice('Dark')}.click()`);
    await chrome.evaluate(PAINTED);
    expect(await background()).toBe(system.dark);
    // The browser's own bars take the page's colour, whichever scheme the system has.
    expect(await state()).toEqual({
      stored: 'dark',
      checked: ['Dark'],
      bars: [system.dark, system.dark],
    });
    await chrome.evaluate(`${choice('Auto')}.click()`);
    await chrome.evaluate(PAINTED);
    expect(await background()).toBe(system.light);
    expect(await state()).toEqual(auto);
    expect(chrome.errors.slice(before)).toEqual([]);
  }, 60_000);
});
