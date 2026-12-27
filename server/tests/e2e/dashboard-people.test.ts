// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTeam, joinTeam } from '@mypi/platform';
import type { TodayFeed } from '../../vendor/mypi-client/packages/shared/src/types.js';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { fakeLink, type FakeLink, type Sse } from '../helpers/links.js';
import {
  acme,
  PULL,
  threadThatEnds,
  type Acme,
  type Computer,
  type Ends,
} from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// People, a teammate, a thread and Your MyPi on the dashboard (0.35, STEP3 A8), and threads on its
// Today, in a real browser: Ann asks Ben and reads his answer; Ben answers in his own words, with his
// computer off and with it online. Each page and state is looked at in both schemes, 1280 and 390
// wide: nothing cut off, no error. MYPI_UI_SHOTS=DIR saves each.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 860, mobile: false },
  { width: 390, height: 844, mobile: true },
];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RETRY = 'Uploads are tried 5 times, with longer waits, for up to 6 hours.';
const QUESTION = 'How often does the api retry an upload, and can I retry one after a day?';
const DRAFT = 'Only you see this draft: We retry 8 times from January.';
const TOKEN = ['ghp', 'abcdefghij0123456789abcdefghij012345'].join('_');

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
let chrome: Chrome;

const j = (value: unknown) => JSON.stringify(value);
const says = (text: string) => `!!document.querySelector('main')?.innerText.includes(${j(text)})`;
const has = (selector: string) => `!!document.querySelector(${j(selector)})`;
/** What the page says, a line for each block. */
const main = async () =>
  (await chrome.evaluate<string>("document.querySelector('main').innerText")).replace(/\n+/g, '\n');
const texts = (selector: string) =>
  chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${j(selector)})].map((e) => e.innerText.trim())`,
  );
const value = (selector: string) =>
  chrome.evaluate<string>(`document.querySelector(${j(selector)}).value`);
const set = (selector: string, text: string) =>
  chrome.evaluate(`(() => {
    const field = document.querySelector(${j(selector)});
    Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${j(text)});
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  })()`);
/** Press a button or a link by its words, once it is there and may be pressed. */
async function press(words: string, within = 'main') {
  const found = `[...document.querySelectorAll(${j(within)} + ' :is(button, a)')].find((b) => b.innerText.trim() === ${j(words)} && !b.disabled)`;
  await chrome.waitFor(`!!${found}`);
  await chrome.evaluate(`${found}.click()`);
}
/** Choose a person on People. */
const choose = (name: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll('main .person-row')].find((row) => row.querySelector('strong').innerText === ${j(name)}).click()`,
  );
/** The browser logs a call the server refused, as it should here, by itself: nothing else. */
function refused(status: number) {
  expect(chrome.errors.length).toBeGreaterThan(0);
  for (const error of chrome.errors) expect(error).toContain(`status of ${status}`);
  chrome.errors.length = 0;
}
/** Open a page of the dashboard as someone, from the start: nothing typed before is left. */
async function open(who: Computer, hash: string) {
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
const go = (hash: string) => chrome.evaluate(`location.hash = ${j(hash)}`);
/**
 * The open page at both sizes and in both schemes: nothing cut off, and a picture when asked, with
 * the element `at` finds in it.
 */
async function look(name: string, at?: string) {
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
function age(thread: string, created: number, updated = created) {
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
const ask = async (from: Computer, to: Computer, text: string, extra: object = {}) =>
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

describe.skipIf(!ready)('Ann, on the dashboard', () => {
  let asked = '';

  it('finds People in the rail: who is in the team, by name, and whether their MyPi answers', async () => {
    await open(a.ann, '#/');
    await press('People', '.shell-foot');
    await chrome.waitFor(says('Open threads'));
    expect(await texts('.shell-foot a[aria-current="page"]')).toEqual(['People']);
    expect(await texts('main .person-main')).toEqual([
      'You: Your MyPi\nOff: teammates cannot ask it yet',
      'Ben\nTheir MyPi answers and takes on work',
      'Chen\nNot answering yet',
      'Dara\nTheir MyPi answers',
    ]);
    // Only what goes on: the request. No counts, and not when anyone was here.
    expect(await texts('main .thread-title')).toEqual([
      'Add a “retry” button to the failed uploads',
    ]);
    expect(await main()).not.toMatch(/last seen|active|\d+ (threads|notes|answers)/i);
    await look('people');
  }, 60_000);

  it('opens Ben: your threads, what he shared where both read, and the box; and asks him', async () => {
    await choose('Ben');
    await chrome.waitFor(says('What Ben shared'));
    expect(await texts('main .thread-rows .badge')).toEqual(['passed on', 'answered']);
    expect(await texts('main .shared-notes .quoted')).toEqual([
      RETRY,
      'Every change to an order has a test.',
      'Run npm run routes after you change a route.',
    ]);
    expect(await chrome.evaluate(has('main .shared-notes a[href$="/knowledge/n_retry"]'))).toBe(
      true,
    );
    await look('person');
    await set('.ask-box textarea', QUESTION);
    await set('.ask-box select[aria-label="Project"]', 'github.com/acme/api');
    await look('person-typed');
    // What was typed stays while she looks at another page of the dashboard.
    await go('#/people');
    await chrome.waitFor(says('Open threads'));
    await go(`#/people/${a.ben.who.id}`);
    await chrome.waitFor(has('.ask-box textarea'));
    expect(await value('.ask-box textarea')).toBe(QUESTION);
    await set('.ask-box select[aria-label="Project"]', 'github.com/acme/api');
    await press('Ask', '.ask-box');
    await chrome.waitFor("location.hash.startsWith('#/threads/')");
    asked = decodeURIComponent(
      (await chrome.evaluate<string>('location.hash')).replace('#/threads/', ''),
    );
    await chrome.waitFor(says("Asking Ben's MyPi…"));
    const [head] = await texts('main .thread-head');
    expect(head!.replace(/\s+/g, ' ')).toBe(
      "People › Ben You asked Ben's MyPi asking Acme · about api · just now",
    );
    expect((await a.ben.read(asked)).body).toMatchObject({
      project: 'github.com/acme/api',
      messages: [{ text: QUESTION, via: 'person' }],
    });
    await look('thread-asking');
  }, 90_000);

  it('reads that it waits for his computer, then the answer of his MyPi, without pressing anything', async () => {
    age(asked, 3 * MINUTE);
    await chrome.waitFor(says("Waiting for Ben's computer."), 15_000);
    await look('thread-waiting');
    await a.ben.claim(asked);
    await a.ben.answer(
      asked,
      'An upload is tried 5 times, with longer waits, for up to 6 hours. After that it is marked failed, and nothing tries it again by itself.',
      {
        sources: [
          { kind: 'note', uid: 'n_retry', project: 'api', text: RETRY, at: 1 },
          { kind: 'page' },
        ],
      },
    );
    await chrome.waitFor(says('nothing tries it again by itself'), 15_000);
    const [, answer] = await texts('main .said');
    expect(answer).toContain("Ben's MyPi");
    expect(answer).toContain(`It comes from\n${RETRY}\nNote · api`);
    expect(answer).toContain("Ben's page");
    expect(await main()).not.toMatch(/draft/i);
    await chrome.waitFor("document.querySelector('.thread-sub .badge').innerText === 'answered'");
    // Read here: her computers know, and Today has no news of it.
    for (let i = 0; i < 50 && !(await a.ann.read(asked)).body.seen; i++)
      await new Promise((done) => setTimeout(done, 100));
    const { seen, seq } = (await a.ann.read(asked)).body;
    expect(seen).toBe(seq);
    await look('thread-answered');
    await go('#/');
    await chrome.waitFor(says('Nothing needs you right now.'));
  }, 90_000);

  it('writes more, takes it back, and keeps what is refused in the box', async () => {
    await go(`#/threads/${asked}`);
    await chrome.waitFor(has('#own-words'));
    await set('#own-words', `Does ${TOKEN} still work?`);
    await press('Send', '.own-words');
    await chrome.waitFor(says('Not sent: it seems to contain'));
    expect(await value('#own-words')).toContain(TOKEN);
    refused(400);
    await set('#own-words', 'Could you run it more often than that?');
    await press('Send', '.own-words');
    await chrome.waitFor(says('Could you run it more often than that?'));
    await chrome.waitFor("document.querySelector('#own-words').value === ''");
    // The keyboard is at what was just said.
    await chrome.waitFor("document.activeElement?.matches('li.said.mine')");
    await a.ben.claim(asked);
    await a.ben.move(asked, 'waiting', 'passed');
    await chrome.waitFor(says("I've passed this to Ben."), 25_000);
    await look('thread-passed');
    await press('Take back');
    await look('thread-take-back', 'main .sure');
    await press('Take back', 'main .sure');
    await chrome.waitFor(`!${says('Could you run it more often than that?')}`);
    // The answer before it stands again, so Ben is asked nothing, and it is no news to her.
    await chrome.waitFor("document.querySelector('.thread-sub .badge').innerText === 'answered'");
    expect((await a.ben.read(asked)).body).toMatchObject({ state: 'answered', messages: [{}, {}] });
    const today = await a.ann.app<{ needs: object[] }>('GET', 'today');
    expect(today.body.needs).toEqual([]);
  }, 90_000);

  it('cannot ask someone whose MyPi is off, and may ask one she shares no project with', async () => {
    await go(`#/people/${a.chen.who.id}`);
    await chrome.waitFor(says("Chen's MyPi is not answering yet."));
    expect(await chrome.evaluate(has('.ask-box'))).toBe(false);
    await look('person-not-answering');
    await go(`#/people/${a.dara.who.id}`);
    await chrome.waitFor(says('You and Dara are in no project together.'));
    expect(await texts('.ask-box button')).toEqual(['Ask']);
    await look('person-no-project');
    // A project she names by its address, as it is copied from a browser.
    await set('.ask-box textarea', 'Who decides about the api?');
    await set('.ask-box select[aria-label="Project"]', 'other');
    await chrome.waitFor(has('.ask-box input'));
    await set('.ask-box input', 'https://github.com/acme/other');
    await press('Ask', '.ask-box');
    await chrome.waitFor(says('about github.com/acme/other'));
    await go('#/people/u_nobody');
    await chrome.waitFor(says('Nobody by this address is in your teams.'));
    expect(await texts('main button')).toEqual([]);
    refused(404);
    await look('person-gone');
    await go(`#/people/${a.ann.who.id}`);
    await chrome.waitFor(says('That is you.'));
  }, 90_000);

  it('reads the answer to a request on Today, and deletes the thread for both', async () => {
    const id = await ask(a.ann, a.ben, 'Which port does staging use?', {
      project: 'github.com/acme/api',
    });
    await a.ben.say(id, 'Staging listens on 4310.');
    await open(a.ann, '#/');
    await chrome.waitFor(says('Ben answered: Which port does staging use?'));
    expect(await texts('main .need .tag')).toEqual(['Answer']);
    await look('today-answer');
    await press('Open', 'main .need');
    await chrome.waitFor(says('Staging listens on 4310.'));
    // Read: the count in the rail goes too.
    await chrome.waitFor("!document.querySelector('.shell-places .count.warn')", 15_000);
    // A thread that Ben deletes meanwhile: her words are not lost.
    await set('#own-words', 'And production?');
    await a.ben.v1('DELETE', `threads/${id}`);
    await chrome.waitFor(says('No such thread, or it is not one of yours.'), 25_000);
    expect(await value('main textarea')).toBe('And production?');
    refused(404);
    await look('thread-gone');
    await go(`#/threads/${asked}`);
    await press('Delete thread');
    await look('thread-delete', 'main .sure');
    await press('Delete', 'main .sure');
    await chrome.waitFor(`location.hash === '#/people/${a.ben.who.id}'`);
    expect((await a.ben.read(asked)).status).toBe(404);
  }, 90_000);

  it('follows work she asked for, to the pull request', async () => {
    const id = await ask(a.ann, a.ben, 'Add a filter for failed uploads', {
      kind: 'work',
      project: 'github.com/acme/api',
    });
    await a.ben.move(id, 'waiting', 'passed');
    await open(a.ann, `#/threads/${id}`);
    const badge = (word: string) =>
      chrome.waitFor(
        `document.querySelector('.thread-sub .badge').innerText === ${j(word)}`,
        25_000,
      );
    await badge('passed on');
    for (const [from, to, word, words] of [
      ['passed', 'working', 'working', "Ben's MyPi is working on it."],
      ['working', 'checked', 'checked', 'The work is done. Ben looks at it now.'],
    ] as const) {
      await a.ben.move(id, from, to);
      await open(a.ann, `#/threads/${id}`);
      await badge(word);
      expect(await main()).toContain(words);
      expect(await chrome.evaluate(has('main .said a'))).toBe(false);
      await look(`work-${to}`);
    }
    await go('#/people');
    await a.ben.propose(id);
    await open(a.ann, '#/');
    await chrome.waitFor(says("Ben's MyPi opened a pull request for you."));
    await look('today-pull-request');
    await press('Open', 'main .need');
    await badge('pull request');
    // One link to it, in what Ben's MyPi said: the server wrote that sentence and judged the address.
    expect(
      await chrome.evaluate(
        '[...document.querySelectorAll(\'main a[href*="/pull/"]\')].map(({ href, target, rel, innerText }) => ({ href, target, rel, innerText }))',
      ),
    ).toEqual([
      {
        href: PULL,
        target: '_blank',
        rel: 'noopener noreferrer',
        innerText: 'github.com/acme/api #12',
      },
    ]);
    expect(await main()).toContain('The pull request is open: github.com/acme/api #12');
    await look('work-proposed');
    await set('#own-words', 'Could the filter keep its place in the list?');
    await press('Send', '.own-words');
    await chrome.waitFor(says('Could the filter keep its place in the list?'));
    // Another round: the pull request is still the one there is.
    await badge('asking');
    expect(await chrome.evaluate(has('main .said a[href*="/pull/"]'))).toBe(true);
    await a.ann.v1('DELETE', `threads/${id}`);
    chrome.errors.length = 0;
  }, 120_000);

  it('from the team’s own People tab', async () => {
    await open(a.ann, `#/t/${a.slug}/people`);
    await chrome.waitFor(says('Ask a teammate’s MyPi, or ask for work'));
    await look('team-people');
    await press('Ask a teammate’s MyPi, or ask for work');
    await chrome.waitFor("location.hash === '#/people'");
  }, 60_000);
});

describe.skipIf(!ready)('Ben, on the dashboard', () => {
  let question = '';
  let request = '';
  let laptop: FakeLink;
  let stream: Sse;
  /** What Ben's laptop answers to `today`: it has a draft for Ann's question. */
  const feed = (): TodayFeed => ({
    needs: [
      {
        id: `ask:${question}`,
        kind: 'ask',
        title: 'Ann asks: Will the number of retries stay as it is?',
        detail: DRAFT,
        at: Date.now() - 5 * MINUTE,
        href: `#/threads/${question}`,
        actions: [
          {
            label: 'Send',
            route: 'threads/send',
            body: { id: question },
            confirm: 'Send this draft to Ann as your answer?',
            done: 'Sent.',
          },
          {
            label: 'Drop',
            route: 'threads/drop',
            body: { id: question },
            confirm: 'Drop this draft? The question stays.',
            done: 'Dropped.',
          },
        ],
      },
    ],
    running: [],
    since: {
      at: Date.now() - DAY,
      summary: null,
      runs: [],
      findings: [],
      memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
    },
    start: null,
  });
  /** Every call the laptop got from the dashboard, by its route. */
  const calls: string[] = [];
  /** His laptop, online, with remote use on; it answers `today` and nothing else. */
  async function online() {
    laptop = await fakeLink(server.base, a.ben.token, {
      memory: 'Personal',
      ops: ['today', 'threads/get', 'threads/send', 'threads/drop', 'team/agent'],
    });
    stream = await laptop.open();
    void (async () => {
      for (let at = 0; !stream.ended; await new Promise((done) => setTimeout(done, 20)))
        for (; at < stream.frames.length; at++) {
          const { event, data } = stream.frames[at]!;
          if (event !== 'call') continue;
          const { op } = JSON.parse(String(data.envelope)) as { op: string };
          calls.push(op);
          await laptop.answer(
            String(data.call),
            op === 'today'
              ? { ok: true, value: feed() }
              : { ok: false, error: { message: 'Not here.', code: 'NOT_FOUND' } },
          );
        }
    })();
  }
  /** What pairing leaves in this browser: the computer it trusts, with its key. */
  const pair = () =>
    chrome.evaluate(`new Promise((resolve, reject) => {
      const open = indexedDB.open('mypi-remote', 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('keys');
        open.result.createObjectStore('links');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const put = open.result.transaction('links', 'readwrite').objectStore('links')
          .put(${j({ link: laptop.link, computerKey: laptop.key, label: "Ben's laptop", at: 1 })}, ${j(laptop.link)});
        put.onsuccess = () => { open.result.close(); resolve(true); };
      };
    })`);

  beforeAll(async () => {
    if (!ready) return;
    server.ctx.db.exec('DELETE FROM threads');
    question = await ask(a.ann, a.ben, 'Will the number of retries stay as it is?', {
      project: 'github.com/acme/api',
    });
    await a.ben.claim(question);
    await a.ben.move(question, 'waiting', 'passed');
    age(question, 6 * MINUTE);
    request = await ask(a.ann, a.ben, 'Add a “retry” button to the failed uploads', {
      kind: 'work',
      project: 'github.com/acme/api',
    });
    age(request, 25 * MINUTE);
  }, 60_000);
  afterAll(async () => {
    await stream?.close();
  });

  it('reads on Today what waits for him, with every computer of his off', async () => {
    await open(a.ben, '#/');
    await chrome.waitFor(says('Ann asks: Will the number of retries stay as it is?'));
    expect(await texts('main .need-title')).toEqual([
      'Ann asks: Will the number of retries stay as it is?',
      'Ann requests work: Add a “retry” button to the failed uploads',
    ]);
    expect(await main()).not.toMatch(/draft/i);
    await look('today-ask');
  }, 60_000);

  it('always has an empty box for his own words; a draft may be on his computer', async () => {
    await press('Open', 'main .need');
    await chrome.waitFor(says('Ann asked your MyPi'));
    expect(await texts('main .thread-sub .badge')).toEqual(['needs you']);
    expect(await value('#own-words')).toBe('');
    expect(await main()).toContain('Your MyPi may have a draft on your computer.');
    await look('thread-yours');
  }, 60_000);

  it('with a paired computer online: a link to its page, in the same words; and its item on Today', async () => {
    await online();
    await pair();
    await open(a.ben, `#/threads/${question}`);
    await chrome.waitFor(says("Your MyPi may have a draft on Ben's laptop."), 15_000);
    expect(
      await chrome.evaluate<string>(
        `[...document.querySelectorAll('main .notice a')].find((e) => e.innerText === "Ben's laptop").getAttribute('href')`,
      ),
    ).toBe(`/app/computer/${laptop.link}#/threads/${question}`);
    await look('thread-yours-online');
    // The same for a request, whether or not the laptop has a plan, and it was not asked.
    await go(`#/threads/${request}`);
    await chrome.waitFor(says("Your MyPi may have a plan on Ben's laptop."), 15_000);
    expect(await main()).toContain('Ann asks you for work');
    expect(await main()).toContain('Nothing starts unless you say so.');
    await look('thread-request');
    expect(new Set(calls)).toEqual(new Set(['today']));
    // On Today the laptop's item is there in place of the server's, once, with Send and Drop.
    await go('#/');
    await chrome.waitFor(says(DRAFT));
    const items = await texts('main .need');
    expect(items.filter((text) => text.includes('Will the number of retries'))).toHaveLength(1);
    expect(items[0]).toMatch(/Send\s+Drop\s+Open/);
    expect(items[1]).toContain('Ann requests work');
    await look('today-ask-online');
  }, 90_000);

  it('answers in his own words, and says “Not now” to a request', async () => {
    await go(`#/threads/${question}`);
    await chrome.waitFor(has('#own-words'));
    await set('#own-words', 'For now yes. Ask me again in January, before you build on it.');
    await press('Send', '.own-words');
    await chrome.waitFor(says('answered'));
    await chrome.waitFor("document.activeElement?.matches('li.said.mine')");
    expect((await a.ann.read(question)).body).toMatchObject({
      state: 'answered',
      messages: [{}, { via: 'person', sources: [] }],
    });
    // He has said it himself: no draft is waited for.
    expect(await main()).not.toMatch(/draft/i);
    await look('thread-yours-answered');
    await go(`#/threads/${request}`);
    await press('Not now');
    await press('Not now', 'main .sure');
    await chrome.waitFor(says('not now'));
    expect((await a.ann.read(request)).body.state).toBe('declined');
    await look('thread-declined');
  }, 90_000);

  it('follows the work he let his MyPi do, and says “Not now” also once it is done', async () => {
    const id = await ask(a.ann, a.ben, 'Add a filter for failed uploads', {
      kind: 'work',
      project: 'github.com/acme/api',
    });
    await a.ben.move(id, 'waiting', 'passed');
    for (const [from, to, words] of [
      ['passed', 'working', "Your MyPi is working on it. Watch it, or stop it, on Ben's laptop."],
      ['working', 'failed', "The work did not pass its check. See why on Ben's laptop."],
      ['failed', 'working', "Your MyPi is working on it. Watch it, or stop it, on Ben's laptop."],
      [
        'working',
        'checked',
        "The work passed its check. See it, and open the pull request, on Ben's laptop.",
      ],
    ] as const) {
      await a.ben.move(id, from, to);
      await open(a.ben, `#/threads/${id}`);
      await chrome.waitFor(says(words), 15_000);
      expect(await main()).not.toMatch(/draft|plan/i);
      await look(`work-yours-${to}`);
    }
    await press('Not now');
    await press('Not now', 'main .sure');
    await chrome.waitFor(says('not now'));
    expect((await a.ann.read(id)).body.state).toBe('declined');
    // He starts it after all, and it ends in a pull request.
    await a.ben.move(id, 'declined', 'working');
    await a.ben.move(id, 'working', 'checked');
    await a.ben.propose(id);
    await open(a.ben, `#/threads/${id}`);
    await chrome.waitFor(says('github.com/acme/api #12'));
    await look('work-yours-proposed');
  }, 120_000);

  it('reads what his MyPi answered by itself, and where it may have more to say', async () => {
    const id = await ask(a.ann, a.ben, QUESTION, { project: 'github.com/acme/api' });
    await a.ben.claim(id);
    await go(`#/threads/${id}`);
    await chrome.waitFor(says('Your MyPi is looking at it.'));
    await look('thread-looking');
    await a.ben.answer(id, 'An upload is tried 5 times, for up to 6 hours.', {
      sources: [{ kind: 'note', uid: 'n_retry', project: 'api', text: RETRY, at: 1 }],
    });
    await chrome.waitFor(says('answered by itself'), 15_000);
    await chrome.waitFor(says("Your MyPi may have a draft on Ben's laptop."), 15_000);
    await look('thread-yours-by-itself');
  }, 90_000);

  it('reads whether his MyPi is on in each team, and where to change it', async () => {
    const other = String(createTeam(server.ctx.db, a.ben.who.id, 'Beta Labs').id);
    await open(a.ben, '#/people');
    await chrome.waitFor(says('Beta Labs'));
    expect(await main()).toContain('Nobody else is here yet. Invite a teammate');
    await look('people-two-teams');
    await choose('You: Your MyPi');
    await chrome.waitFor(says('On in Acme'));
    const page = await main();
    expect(page).toContain('Off in Beta Labs');
    expect(page).toContain('Change this at your computer: mypi team agent');
    expect(page).toContain(
      'Acme: on\nAnswer questions: yes\nLook in my code: yes\nTake on work: yes',
    );
    expect(page).toContain('Beta Labs: off');
    await chrome.waitFor(says("what it did are on Ben's laptop."));
    expect(
      await chrome.evaluate(has(`main .notice a[href="/app/computer/${laptop.link}#/you/agent"]`)),
    ).toBe(true);
    expect(await chrome.evaluate(has('main input, main select, main button'))).toBe(false);
    await look('your-mypi');
    // In both teams Ann may be asked from: the box has the team to choose.
    joinTeam(server.ctx.db, other, a.dara.who.id);
    await a.dara.put(other, {});
    await open(a.ben, `#/people/${a.dara.who.id}`);
    await chrome.waitFor(has('.ask-box select[aria-label="Team"]'));
    await set('.ask-box textarea', 'x'.repeat(4001));
    await chrome.waitFor(says('1 character too many.'));
    expect(
      await chrome.evaluate(
        "[...document.querySelectorAll('.ask-box button')].every((b) => b.disabled)",
      ),
    ).toBe(true);
    await look('person-two-teams');
  }, 90_000);
});

describe.skipIf(!ready)('the team’s page', () => {
  const page = async (who: Computer) => {
    await open(who, `#/t/${a.slug}`);
    await chrome.waitFor(says('Questions and requests'));
  };
  const panel = async () =>
    (
      await chrome.evaluate<string>(
        "[...document.querySelectorAll('main section')].find((s) => s.querySelector('h2')?.innerText === 'Questions and requests').innerText",
      )
    ).replace(/\n+/g, '\n');
  it('says that there is too little to say, then the sums, and names nobody', async () => {
    await page(a.ann);
    await chrome.waitFor(says('No numbers yet. The next can come on'));
    await look('team-threads-few', 'main .stack-lg > :last-child');
    let at = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    const now = at;
    const people = [a.ann, a.ben, a.chen, a.dara];
    const some = (n: number, ends: Ends, weeks: number) => {
      for (const asker of people)
        for (const owner of people)
          for (let i = 0; asker !== owner && i < n; i++)
            threadThatEnds(
              server,
              a.team,
              asker,
              owner,
              ends,
              now - (weeks + 1) * 7 * DAY,
              (to) => {
                at = to;
              },
            );
    };
    try {
      for (const [weeks, mypi] of [2, 3, 2, 3, 1].entries()) {
        some(mypi, 'mypi', weeks);
        some(1, 'person', weeks);
        some(1, weeks % 2 ? 'proposed' : 'started', weeks);
      }
      some(1, 'back', 0);
      some(1, 'passed', 1);
      some(1, 'proposed', 0);
      // This week goes on: it is not said.
      some(9, 'mypi', -1);
    } finally {
      clock.mockRestore();
    }
    const rows = () => texts('.thread-weeks tbody tr');
    const read: string[][] = [];
    for (const who of [a.dara, a.ann]) {
      await page(who);
      await chrome.waitFor(has('.thread-weeks tbody'));
      read.push(await rows());
      const said = await panel();
      for (const { who: one } of people) expect(said).not.toContain(one.name);
      expect(said).toContain('nobody’s own part can be worked out');
    }
    // The team's owner reads what a member reads.
    expect(read[0]).toEqual(read[1]);
    expect(read[0]!.map((row) => row.split('\t')[0])).toEqual([
      ...['Questions', 'Asked', 'Answered by a MyPi', 'Taken back after that'],
      ...['Passed to a person', 'Answered by a person'],
      ...['Work', 'Asked for', 'Started', 'Pull request opened'],
    ]);
    const numbers = read[0]!.join(' ').match(/\d+/g)!.map(Number);
    expect(numbers.length).toBeGreaterThan(20);
    for (const n of numbers) expect(n % 5).toBe(0);
    await look('team-threads', '.thread-weeks');
  }, 120_000);
  it('has none of it in a team of two', async () => {
    const two = createTeam(server.ctx.db, a.ann.who.id, 'Two of us');
    joinTeam(server.ctx.db, String(two.id), a.ben.who.id);
    await open(a.ann, `#/t/${String(two.slug)}`);
    await chrome.waitFor(says('Team rules'));
    expect(await main()).not.toContain('Questions and requests');
  }, 60_000);
});

describe.skipIf(!ready)('someone in no team', () => {
  it('has no People in the rail, and reads what would be there', async () => {
    await open(a.eve, '#/');
    await chrome.waitFor(says('Today'));
    expect(await texts('.shell-foot a')).not.toContain('People');
    await go('#/people');
    await chrome.waitFor(says('You are not in a team yet.'));
    await look('people-no-team');
    await go('#/you/agent');
    await chrome.waitFor(says('Your MyPi answers your teammates.'));
    await look('your-mypi-no-team');
  }, 60_000);
});
