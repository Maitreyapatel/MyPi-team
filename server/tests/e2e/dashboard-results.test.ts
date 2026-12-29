// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mondayOf } from '../../apps/dashboard/src/results/model.js';
import { nameThem, PHONE, see, WHO } from '../helpers/dashboard-board.js';
import {
  a,
  chrome,
  DAY,
  go,
  has,
  main,
  open,
  press,
  ready,
  says,
  SHOTS,
  texts,
} from '../helpers/dashboard-people.js';
import { exampleResults } from '../helpers/dashboard-results.js';

// The Results page of a team (0.37) in a real browser: before there is anything, then with a team's work, wide and on a
// phone, light and dark. Ann is in both projects.
beforeAll(() => {
  if (ready) nameThem();
});
const TEAM = '#/results/acme';
const lines = (title: string) =>
  chrome.evaluate<string[]>(
    `(() => {
      const block = [...document.querySelectorAll('main .result-block')].find((b) => b.querySelector('h2').innerText.startsWith(${JSON.stringify(title)}));
      return [...(block?.querySelectorAll('.result-lines > li') ?? [])].map((li) => li.innerText.trim().replace(/\\s*\\n\\s*/g, ' | '));
    })()`,
  );

describe.skipIf(!ready)('the results of a team', () => {
  it('says what will stand here, and the one next step, when there is nothing yet', async () => {
    await open(a.ann, '#/');
    await press('Results', '.shell-places');
    await chrome.waitFor(says('Nothing to show yet.'));
    expect(await main()).toContain('put a goal on the board');
    expect(await main()).not.toContain('0 pieces');
    // Dara owns the team, and is in no project of it yet.
    await open(a.dara, TEAM);
    await chrome.waitFor(says('It begins with a project.'));
    await see('results-new');
  }, 45_000);

  it('answers the four questions, and every number leads to its lines', async () => {
    await exampleResults();
    await open(a.ann, TEAM);
    await chrome.waitFor(has('main .result-say'));
    expect(await texts('main .result-say')).toEqual([
      '12 pieces of work were finished. 9 are checked, 1 only in part and 2 not, as far as MyPi knows. 1 was taken back later.',
    ]);
    expect(await lines('Got better')).toEqual([
      'One query for the order list | its check passed, 3 of 3 in a fresh copy, after 14 attempts | Order list: 1,240 → 310 ms | api | #209',
      'Run the tests in half a minute | its check passed, 3 of 3 in a fresh copy | Time of the tests: 41 → 28 s | web | #118',
    ]);
    const waiting = await lines('Checked, not used yet');
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toContain(
      'A smaller first page | waits for a review, for 6 days | First page: 412 → 296 KB',
    );
    expect(waiting[1]).toContain('#216 fix/quiet-logs | approved, and not merged, for 2 days');
    expect(await lines('Finished')).toHaveLength(10);
    await press('Show all 12');
    expect(await lines('Finished')).toHaveLength(12);
    await press('2', 'main .result-say');
    const none = await lines('Finished');
    expect(none).toHaveLength(2);
    expect(none[0]).toMatch(
      /^↩ \| Taken back: \| #124 feat\/currency-cache \| taken back by #126 · no check known, approved by a reviewer \| web/,
    );
    expect(none[1]).toMatch(
      /^– \| Not checked: \| #214 fix\/invoice-sum \| no check known, approved by a reviewer \| api/,
    );
    await press('1', 'main .result-say');
    expect((await lines('Finished'))[0]).toContain('changed after its check');
    expect(await texts('main .result-table tbody tr')).toEqual([
      expect.stringMatching(/^api\s+8\s+7 of 8\s+0$/),
      expect.stringMatching(/^web\s+4\s+2 of 4\s+1$/),
    ]);
    const page = await main();
    for (const words of [
      '2 new team rules, a rule was said again once.',
      'A second cache for prices',
      'Where the checkout spends its time',
      'There is no table of people here, and no way to make one.',
    ])
      expect(page).toContain(words);
    // Nobody is named anywhere on it.
    for (const name of Object.values(WHO)) expect(page).not.toMatch(new RegExp(`\\b${name}\\b`));
    await press('12 pieces', 'main .result-say');
    await see('results');
  }, 60_000);

  it('for another time or one project alone, at an address of its own', async () => {
    await press('12 weeks');
    await chrome.waitFor(
      says('pieces of work were finished') + ` && location.hash === '${TEAM}?weeks=12'`,
    );
    await chrome.waitFor("!document.querySelector('main .result-weeks .outside')");
    const bars = await chrome.evaluate<number>(
      "[...document.querySelectorAll('main .result-weeks .end')].reduce((n, e) => n + Number(e.textContent), 0)",
    );
    expect((await texts('main .result-say'))[0]).toMatch(new RegExp(`^${bars} pieces of work`));
    await press('Table');
    expect(await texts('main .rule-weeks-table tbody tr')).toHaveLength(12);
    await go(`${TEAM}?project=${a.web}`);
    await chrome.waitFor(says('4 pieces of work were finished.'));
    expect(await chrome.evaluate(has('main .result-table'))).toBe(false);
    await go(`${TEAM}?weeks=1`);
    await chrome.waitFor(says('The week before:'));
  }, 45_000);

  it('copies as text that names nobody, and prints as a page without the frame', async () => {
    await open(a.ann, TEAM);
    await chrome.waitFor(has('main .result-say'));
    await chrome.evaluate(
      "Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text) => { window.copied = text; return Promise.resolve(); } } })",
    );
    await press('Copy as text');
    await chrome.waitFor('!!window.copied');
    const text = await chrome.evaluate<string>('window.copied');
    if (SHOTS) writeFileSync(join(SHOTS, 'results-copied.txt'), text);
    expect(text).toMatch(/^Acme, api, web: \w+ \d+ to today\n12 pieces of work were finished\./);
    expect(text).toContain('- One query for the order list (api): Order list: 1,240 → 310 ms');
    expect(text).toContain('- A smaller first page (web), waits for a review, for 6 days');
    expect(text).toContain('approved pull requests, half had their first approval within');
    for (const name of Object.values(WHO)) expect(text).not.toMatch(new RegExp(`\\b${name}\\b`));
  }, 45_000);

  it('on paper it is the page alone, in dark ink', async () => {
    await chrome.setScheme('dark');
    await chrome.asOnPaper(true);
    const hidden = await chrome.evaluate<string[]>(
      `['.shell-side', '.foot', 'main .result-tools', 'main .result-how'].filter((s) => document.querySelector(s).checkVisibility())`,
    );
    expect(hidden).toEqual([]);
    expect(
      await chrome.evaluate("getComputedStyle(document.querySelector('main .result-say')).color"),
    ).toBe('rgb(23, 28, 25)');
    const paper = await chrome.paper();
    expect(paper.subarray(0, 5).toString()).toBe('%PDF-');
    if (SHOTS) writeFileSync(join(SHOTS, 'results.pdf'), paper);
    await chrome.asOnPaper(false);
    await chrome.setScheme('light');
  }, 45_000);

  it('Today has one line on the last week, until its page was open', async () => {
    // Tuesday noon of this week, whatever day it is.
    await chrome.clock(mondayOf(Date.now()) + 1.5 * DAY);
    await open(a.ann, '#/');
    await chrome.evaluate('localStorage.clear()');
    await open(a.ann, '#/');
    await chrome.waitFor(has('main .results-line'));
    expect((await texts('main .results-line p'))[0]).toMatch(
      /^Last week in your projects of Acme: \d+ pieces? of work finished, \w+ checked\.$/,
    );
    await see('results-today');
    await press('See results');
    await chrome.waitFor(says('The week before:'));
    await go('#/');
    await chrome.waitFor(has('main .today'));
    expect(await chrome.evaluate(has('main .results-line'))).toBe(false);
  }, 45_000);

  it('the team’s own page leads here, and a phone finds it under More', async () => {
    await go('#/t/acme');
    await press('Results of Acme');
    await chrome.waitFor(has('main .result-say'));
    await chrome.resize(PHONE);
    await press('More', '.shell-tabs');
    await press('Results', '.shell-sheet');
    await chrome.waitFor(has('main .result-say') + " && !document.querySelector('.shell-sheet')");
  }, 45_000);
});
