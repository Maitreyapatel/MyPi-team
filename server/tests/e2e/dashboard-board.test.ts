// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { beforeAll, describe, expect, it } from 'vitest';
import {
  exampleBoard,
  goal,
  nameThem,
  pageRun,
  sameFile,
  see,
  WHO,
} from '../helpers/dashboard-board.js';
import {
  a,
  chrome,
  go,
  has,
  MINUTE,
  open,
  press,
  ready,
  says,
  server,
  texts,
} from '../helpers/dashboard-people.js';

// The board on the dashboard (0.36, STEP4) as Ann sees it, in every state, wide and on a phone, light and dark. What she
// does there is in dashboard-board-acts.test.ts.
let ids: Awaited<ReturnType<typeof exampleBoard>>;
beforeAll(async () => {
  if (!ready) return;
  nameThem();
  ids = await exampleBoard();
  await sameFile();
  await pageRun(ids.run.uid);
}, 60_000);

describe.skipIf(!ready)('the board on the dashboard, wide and on a phone, light and dark', () => {
  it('has the goals of both projects in four columns, under Work', async () => {
    await open(a.ann, '#/work?who=team');
    await chrome.waitFor(says('3 at work, 2 to take'));
    // The address that the team's runs had until 0.36 leads there.
    expect(await chrome.evaluate('location.hash')).toBe('#/board');
    expect(await texts('.shell-places a[aria-current="page"]')).toEqual(['Board']);
    await chrome.waitFor(
      says(`Heads-up: your agent and ${WHO.ben}'s are both changing src/orders.ts.`),
    );
    const column = async (name: string) =>
      (await texts(`main .board-column.of-${name} a.board-card`)).map((card) =>
        card.replace(/\s*\n\s*/g, ' | '),
      );
    const letter = (name: string) => name[0]!;
    expect(await column('take')).toEqual([
      'Run the tests in half a minute | now 41 s ± 2, under 30 s wanted | web | found by MyPi',
      `Say why an import failed | done when pnpm test imports passes | api | written by ${WHO.chen}`,
    ]);
    expect(await column('work')).toEqual([
      `Retry failed uploads | attempt 4 of 10 | ${letter(WHO.ben)} | ${WHO.ben} | api`,
      `Order numbers on invoices | pnpm test invoice fails | ${letter(WHO.ann)} | ${WHO.ann} | api`,
      `A smaller first page | attempt 5 of 10 | ${letter(WHO.dara)} | ${WHO.dara} | web`,
    ]);
    expect(await column('checked')).toEqual([
      `One query for the order list | ✓ 1,240 ms, now 310 ms, 3 of 3 in a fresh copy | ${letter(WHO.chen)} | ${WHO.chen} | api`,
      `Keep drafts when offline | ✓ pnpm test drafts passed | ${letter(WHO.ann)} | ${WHO.ann} | #214 is open`,
    ]);
    expect((await column('done')).map((card) => card.split(' | ').at(-1))).toEqual([
      '#209',
      '#205',
    ]);
    // The columns stand beside each other here, and on a phone below each other with "At work" first.
    const tops = () =>
      chrome.evaluate<number[]>(
        `[...document.querySelectorAll('main .board-column')].map((c) => Math.round(c.getBoundingClientRect().top))`,
      );
    expect(new Set(await tops()).size).toBe(1);
    await see('board');
    await chrome.resize({ width: 390, height: 844, mobile: true });
    const [take, work, checked, done] = await tops();
    expect([work, checked, take, done]).toEqual([...(await tops())].sort((x, y) => x - y));
    await chrome.resize({ width: 1360, height: 800, mobile: false });
  }, 45_000);

  it('a goal at work shows what its run tried, and takes a word for it', async () => {
    await go(`#/board/${ids.page}`);
    await chrome.waitFor(says('Load the fonts after the text'));
    expect(await texts('main .board-steps .now')).toEqual(['At work']);
    expect(await texts('main .board-ideas li > :last-child')).toEqual([
      'trying it now',
      'kept, 366 KB',
      '389 KB, no real gain',
      'kept, 389 KB',
    ]);
    expect(await texts('main .board-events span span')).toEqual([
      `${WHO.dara} wrote it`,
      `${WHO.dara} took it`,
      'The run began',
      '389 KB',
      '366 KB',
    ]);
    await see('goal-at-work');
  }, 45_000);

  it('a goal to take says why, and the two ways to take it', async () => {
    await go(`#/board/${ids.tests}`);
    await chrome.waitFor(says('Two test files wait for the same database.'));
    expect(await texts('main .board-facts dd')).toEqual([
      'Time of the tests, under 30 s',
      '41 s ± 2',
      'Two test files wait for the same database. They could run side by side.',
    ]);
    // No computer of hers is here, so the line for a terminal is.
    expect(await texts('main .board-ways .copy-line code')).toEqual([
      `mypi board take ${(await chrome.evaluate<string>(`document.querySelector('main .goal-head p').innerText`)).split('#')[1]} --run`,
    ]);
    await see('goal-to-take');
  }, 45_000);

  it('one that is checked is Ann’s to finish; one that is open for a look has two buttons', async () => {
    await go(`#/board/${ids.drafts}`);
    await chrome.waitFor(says('MyPi saw it pass in a session'));
    expect(
      await chrome.evaluate(
        `document.querySelector('main a[href*="/pull/"]').getAttribute('href')`,
      ),
    ).toBe('https://github.com/acme/web/pull/214');
    await see('goal-checked');
    const look = await goal(
      a.dara,
      a.web,
      'A page for an empty basket',
      {
        kind: 'look',
        who: a.ann.who.id,
      },
      { owner: a.dara, updated: Date.now() - 5 * MINUTE },
    );
    await go(`#/board/${look}`);
    await chrome.waitFor(says('You are the one who looks at it.'));
    await see('goal-look');
  }, 45_000);

  it('the form, with somebody who looks and with a command, and a goal in place of a page that is gone', async () => {
    await go('#/board');
    await press('New goal');
    await chrome.waitFor(says('Who looks'));
    await see('board-new');
    await chrome.evaluate(
      `[...document.querySelectorAll('.board-kinds label')].find((l) => l.innerText.includes('command')).click()`,
    );
    await chrome.waitFor(says('The command'));
    await see('board-new-command');
    await go('#/board/g_nothing0000000000');
    await chrome.waitFor(says('No such goal'));
    chrome.errors.length = 0;
    await see('goal-gone');
  }, 45_000);

  it('what is not on the board: goals set aside, and the runs of before', async () => {
    await goal(
      a.ann,
      a.web,
      'A map on the start page',
      { kind: 'look' },
      {
        aside: { at: Date.now(), by: a.ann.who.id },
      },
    );
    await go('#/board/older');
    await chrome.waitFor(says('A map on the start page'));
    await see('board-older');
    // A run of a computer that knows no goals.
    await a.ben.v1('PUT', 'live', {
      project: a.api,
      uid: `${a.ben.who.id}:t_old`,
      card: {
        name: 'faster deploys',
        state: 'running',
        metric: 'seconds',
        baseline: 120,
        best: 95,
        experiments: 3,
        steer: true,
      },
    });
    await go('#/board/results');
    await chrome.waitFor(has('main .work-rows .board-say'));
    // Design's run has its goal on the board, so it is not here as well.
    expect(await texts('main .work-rows strong')).toEqual(['faster deploys']);
    await see('board-results');
    await go('#/board');
    await chrome.waitFor(says('5 at work, 2 to take'));
    expect(await texts('main .board-column.of-work strong')).toContain('faster deploys');
  }, 45_000);

  it('Today has the goal that is offered, and the one to look at', async () => {
    const offered = await goal(
      a.ben,
      a.api,
      'Say in the mail which order it is about',
      { kind: 'command', command: 'pnpm test mail' },
      {
        owner: a.ben,
        offered: a.ann,
        why: 'You know the mails best.',
        updated: Date.now() - MINUTE,
      },
    );
    server.ctx.db.exec('DELETE FROM threads');
    await open(a.ann, '#/');
    await chrome.waitFor(
      says(`${WHO.ben} offers you a goal: Say in the mail which order it is about`),
    );
    expect(await texts('main .need .tag')).toEqual(['Goal', 'Goal']);
    await see('today-goals');
    await go(`#/board/${offered}`);
    await chrome.waitFor(says(`${WHO.ben} offers you this goal.`));
    await see('goal-offered');
  }, 45_000);

  it('someone in no team is told how a board begins, and has no entry for it', async () => {
    await open(a.eve, '#/board');
    await chrome.waitFor(says('A board is for a team'));
    expect(await texts('.shell-places ul ul a')).toEqual(['Research runs']);
    await see('board-no-team');
  }, 45_000);
});
