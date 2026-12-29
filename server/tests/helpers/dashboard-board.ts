// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A board as in the design's pictures (STEP4, step4/board.png), written into a server's database: for the looks of the
// dashboard's pages (tests/e2e/dashboard-board*.test.ts). Pictures (MYPI_UI_SHOTS) name teams in place of people.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { Goal, GoalCheck, GoalEvent } from '@mypi/protocol';
import type { Scheme } from './chrome.js';
import { a, chrome, DAY, HOUR, MINUTE, server, SHOTS } from './dashboard-people.js';
import { board } from './goals.js';
import type { Computer } from './threads.js';

export const WIDE = { width: 1360, height: 800, mobile: false };
export const PHONE = { width: 390, height: 844, mobile: true };
const NAMES = SHOTS
  ? { ann: 'Frontend', ben: 'Backend', chen: 'Data', dara: 'Design' }
  : { ann: 'Ann', ben: 'Ben', chen: 'Chen', dara: 'Dara' };
/** What the people of the board are called: as they are, or as teams in a picture. */
export const WHO = NAMES;
export function nameThem() {
  const rename = server.ctx.db.prepare('UPDATE users SET name = ? WHERE id = ?');
  for (const key of ['ann', 'ben', 'chen', 'dara'] as const) {
    rename.run(NAMES[key], a[key].who.id);
    a[key].who.name = NAMES[key];
  }
}
const ago = (ms: number) => Date.now() - ms;
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334';
const command = (line: string): GoalCheck => ({ kind: 'command', command: line });
const pull = (number: number, state: 'open' | 'merged') => ({
  number,
  state,
  head: SHA,
  headAt: ago(3 * HOUR),
});
type Facts = Partial<
  Pick<
    Goal,
    | 'taken'
    | 'run'
    | 'branch'
    | 'passed'
    | 'failed'
    | 'pull'
    | 'done'
    | 'aside'
    | 'created'
    | 'updated'
  >
>;
type Line = Omit<GoalEvent, 'at'> & { ago: number };
/** Write a goal as somebody, then set what a computer, GitHub and time would have made of it. */
export async function goal(
  author: Computer,
  project: string,
  text: string,
  check: GoalCheck,
  {
    owner,
    offered,
    why,
    mypi = false,
    ...facts
  }: Facts & { owner?: Computer; offered?: Computer; why?: string; mypi?: boolean } = {},
  lines: Line[] = [],
): Promise<string> {
  const made = await board(author).add(project, text, {
    check,
    ...(why ? { why } : {}),
    ...(mypi ? { from: 'mypi' as const } : {}),
  });
  expect(made.status, text).toBe(200);
  const { id } = made.body;
  const { db } = server.ctx;
  const all: Record<string, unknown> = {
    created: ago(DAY),
    updated: ago(HOUR),
    ...(owner ? { owner: owner.who.id, taken: ago(2 * HOUR) } : {}),
    ...(offered ? { offered: offered.who.id } : {}),
    ...facts,
  };
  for (const [field, value] of Object.entries(all))
    db.prepare(`UPDATE goals SET ${field} = ? WHERE id = ?`).run(
      value !== null && typeof value === 'object' ? JSON.stringify(value) : (value as string),
      id,
    );
  db.prepare('UPDATE goal_events SET at = ? WHERE goal = ?').run(ago(DAY), id);
  const event = db.prepare(
    'INSERT INTO goal_events(goal, at, what, who, detail) VALUES (?, ?, ?, ?, ?)',
  );
  if (owner) event.run(id, Number(all.taken), 'take', owner.who.id, null);
  for (const { ago: since, what, who, ...detail } of lines)
    event.run(
      id,
      ago(since),
      what,
      who,
      Object.keys(detail).length ? JSON.stringify(detail) : null,
    );
  return id;
}
/** The whole board of the design. Ann reads both projects and sees all of it. */
export async function exampleBoard() {
  const { ann, ben, chen, dara, api, web } = a;
  const { db } = server.ctx;
  // Design and Data work on the web too.
  const join = db.prepare(
    "INSERT OR IGNORE INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)",
  );
  for (const [project, who] of [
    [web, dara],
    [web, chen],
    [api, dara],
  ] as const)
    join.run(project, who.who.id);
  const look = { kind: 'look', who: ann.who.id } as const;
  const number = (
    name: string,
    unit: string,
    now: number,
    target: number,
    noise: number | null = null,
    key?: string,
  ): GoalCheck => ({
    kind: 'number',
    name,
    unit,
    direction: 'lower',
    now,
    target,
    noise,
    ...(key ? { key } : {}),
  });
  const run = { uid: `${dara.who.id}:t_page`, attempt: 5, of: 10 };
  const ids = {
    signIn: await goal(dara, web, 'A calmer sign-in page', look, {
      owner: dara,
      passed: { how: 'look', by: ann.who.id, at: ago(4 * DAY) },
      pull: pull(205, 'merged'),
      done: { at: ago(4 * DAY), how: 'merged' },
      updated: ago(4 * DAY),
    }),
    prices: await goal(chen, api, 'Prices in every currency', command('pnpm test prices'), {
      owner: chen,
      passed: { how: 'session', at: ago(3 * DAY) },
      pull: pull(209, 'merged'),
      done: { at: ago(3 * DAY), how: 'merged' },
      updated: ago(3 * DAY),
    }),
    drafts: await goal(ann, web, 'Keep drafts when offline', command('pnpm test drafts'), {
      owner: ann,
      passed: { how: 'session', at: ago(4 * HOUR), commit: SHA },
      pull: pull(214, 'open'),
      branch: 'keep-drafts',
      updated: ago(4 * HOUR),
    }),
    query: await goal(
      chen,
      api,
      'One query for the order list',
      number('Time of the order list', 'ms', 1240, 400, 30),
      {
        owner: chen,
        passed: { how: 'fresh', at: ago(3 * HOUR), of: [3, 3], value: 310, commit: SHA },
        updated: ago(3 * HOUR),
      },
    ),
    page: await goal(
      dara,
      web,
      'A smaller first page',
      number('Weight of the first page', 'KB', 412, 300),
      {
        owner: dara,
        run,
        failed: { at: ago(10 * MINUTE), value: 366 },
        updated: ago(3 * MINUTE),
      },
      [
        { ago: 118 * MINUTE, what: 'run', who: null },
        { ago: 70 * MINUTE, what: 'number', who: null, value: 389 },
        { ago: 10 * MINUTE, what: 'number', who: null, value: 366 },
      ],
    ),
    invoices: await goal(ann, api, 'Order numbers on invoices', command('pnpm test invoice'), {
      owner: ann,
      failed: { at: ago(20 * MINUTE) },
      branch: 'order-numbers',
      updated: ago(2 * MINUTE),
    }),
    uploads: await goal(ben, api, 'Retry failed uploads', command('pnpm test uploads'), {
      owner: ben,
      run: { uid: `${ben.who.id}:t_uploads`, attempt: 4, of: 10 },
      updated: ago(MINUTE),
    }),
    imports: await goal(chen, api, 'Say why an import failed', command('pnpm test imports'), {
      why: 'People ask us each week.',
      updated: ago(50 * MINUTE),
    }),
    tests: await goal(
      chen,
      web,
      'Run the tests in half a minute',
      number('Time of the tests', 's', 41, 30, 2, 'test-time'),
      {
        mypi: true,
        why: 'Two test files wait for the same database. They could run side by side.',
        updated: ago(40 * MINUTE),
      },
    ),
  };
  return { ...ids, run };
}
/** Design's run at work, with what it tried: a live card, which the server keeps for ten minutes. */
export const pageRun = (uid: string) =>
  a.dara.v1('PUT', 'live', {
    project: a.web,
    uid,
    card: {
      name: 'first-page',
      goal: 'A smaller first page',
      state: 'running',
      metric: 'size',
      direction: 'minimize',
      baseline: 412,
      best: 366,
      experiments: 5,
      kept: 2,
      steer: true,
      used: [],
      recent: [
        { n: 2, status: 'kept', metric: 389, hypothesis: 'One date library instead of two' },
        { n: 3, status: 'discarded', metric: 389, hypothesis: 'Smaller icons' },
        {
          n: 4,
          status: 'kept',
          metric: 366,
          hypothesis: 'Load the charts only when someone opens them',
        },
        { n: 5, status: 'running', metric: null, hypothesis: 'Load the fonts after the text' },
      ],
    },
  });
/** Two agents change the same file: both people said yes to that for the project. */
export async function sameFile(path = 'src/orders.ts') {
  Object.assign(server.ctx, { filesFrom: 0 });
  for (const who of [a.ann, a.ben]) {
    expect((await who.v1('PUT', `projects/${a.api}/files/yes`, { on: true })).status).toBe(200);
    const sent = await who.v1('POST', `projects/${a.api}/files`, {
      files: [{ path, ago: 20 * MINUTE }],
    });
    expect(sent.status).toBe(200);
  }
}
/**
 * The open page, wide and on a phone, light and dark: nothing cut off, every control with a name, no error, a
 * background of its own in each scheme, and a picture of all of it when asked.
 */
export async function see(name: string) {
  await chrome.waitFor("!document.querySelector('.toast')");
  for (const size of [WIDE, PHONE]) {
    const at = `${name} at ${size.width}`;
    await chrome.resize(size);
    const grounds: string[] = [];
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await chrome.setScheme(scheme);
      const seen = await chrome.evaluate<{ over: number; ground: string; odd: string[] }>(`(() => ({
        over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ground: getComputedStyle(document.body).backgroundColor,
        odd: [...document.querySelectorAll('main :is(.board-page, .results-page) :is(button, a[href], input, select, textarea)')]
          // What is folded away has no words yet.
          .filter((el) => el.checkVisibility())
          .flatMap((el) => {
            const label = el.getAttribute('aria-label') || el.innerText?.trim() || el.closest('label')?.innerText.trim() ||
              (el.id && document.querySelector('label[for="' + el.id + '"]')?.innerText) || '';
            return [
              ...(label ? [] : ['a ' + el.localName + ' with no name']),
              ...(el.matches('button, a.button') && el.scrollWidth > el.clientWidth + 1 ? ['cut off: ' + label] : []),
            ];
          }),
      }))()`);
      expect(seen.over, at).toBeLessThanOrEqual(0);
      expect(seen.odd, at).toEqual([]);
      grounds.push(seen.ground);
      if (SHOTS) {
        // A window as tall as the page: what sticks to its edge then stands where the page ends.
        const tall = await chrome.evaluate<number>('document.documentElement.scrollHeight');
        await chrome.resize({ ...size, height: Math.max(tall, size.height) });
        writeFileSync(
          join(SHOTS, `${name}-${scheme}-${size.width}.png`),
          await chrome.screenshot(true),
        );
        await chrome.resize(size);
      }
    }
    expect(grounds[0], at).not.toBe(grounds[1]);
  }
  await chrome.setScheme('light');
  await chrome.resize(WIDE);
  expect(chrome.errors, name).toEqual([]);
}
