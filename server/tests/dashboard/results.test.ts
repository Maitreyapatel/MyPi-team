// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import {
  headline,
  isNew,
  lastWeekText,
  markOf,
  mondayOf,
  proofText,
  resultsText,
  rulesText,
  saidText,
  speaksOfLastWeek,
  timeText,
  titleOf,
  triesText,
  unseenText,
  valueText,
  waitText,
  whereText,
  type Line,
  type TeamResults,
} from '../../apps/dashboard/src/results/model.js';

// The words of a team's Results (0.37): on the page and in the copied text. They say what was counted, and name nobody.
const DAY = 86_400_000;
const MONDAY = Date.UTC(2026, 10, 2);
const NOW = MONDAY + 2 * DAY;
const sums = (checked: number, partly = 0, none = 0, back = 0) => ({
  finished: checked + partly + none,
  checked,
  partly,
  none,
  back,
});
const line = (over: Partial<Line> = {}): Line => ({
  at: NOW - DAY,
  project: 'p_api',
  title: 'Retry failed uploads',
  goal: 'g_1',
  run: null,
  pull: { number: 7, url: 'https://github.com/acme/api/pull/7' },
  branch: null,
  value: null,
  attempts: null,
  proof: { state: 'checked', by: 'session', command: 'pnpm test uploads' },
  approved: false,
  back: null,
  reopened: false,
  ...over,
});
const none = { hours: null, count: 0 };
const results = (over: Partial<TeamResults> = {}): TeamResults => ({
  places: [
    { id: 'p_api', name: 'api' },
    { id: 'p_web', name: 'web' },
  ],
  project: null,
  github: true,
  unseen: [],
  began: [],
  lines: { better: 0, waiting: 0, without: 0, looked: 0 },
  period: { weeks: 4, from: MONDAY - 21 * DAY, to: NOW },
  sums: sums(0),
  before: null,
  weeks: [{ from: MONDAY, checked: 0, other: 0 }],
  better: [],
  waiting: [],
  finished: [],
  earlier: [],
  projects: [],
  without: [],
  looked: [],
  tries: { measured: 0, kept: 0 },
  review: {
    opened: 0,
    approved: 0,
    all: none,
    withCard: none,
    withoutCard: none,
    before: null,
    unread: 0,
  },
  rules: { made: 0, again: 0, newest: [] },
  ...over,
});

describe('the first sentence', () => {
  it('says every kind, and only what there is', () => {
    const say = (...n: Parameters<typeof sums>) => saidText(headline(sums(...n)));
    expect(say(0)).toBe('Nothing was finished in this time, as far as MyPi knows.');
    expect(say(1)).toBe('1 piece of work was finished. It is checked.');
    expect(say(5)).toBe('5 pieces of work were finished. All 5 are checked.');
    expect(say(9, 0, 3, 1)).toBe(
      '12 pieces of work were finished. 9 are checked and 3 not, as far as MyPi knows. 1 was taken back later.',
    );
    expect(say(1, 1, 1, 2)).toBe(
      '3 pieces of work were finished. 1 is checked, 1 only in part and 1 not, as far as MyPi knows. 2 were taken back later.',
    );
    expect(say(0, 0, 1)).toBe(
      '1 piece of work was finished. It is not checked, as far as MyPi knows.',
    );
    expect(say(0, 0, 4)).toBe(
      '4 pieces of work were finished. They are not checked, as far as MyPi knows.',
    );
    expect(say(0, 2, 1)).toBe(
      '3 pieces of work were finished. 2 are checked in part and 1 not, as far as MyPi knows.',
    );
    expect(say(0, 1)).toBe('1 piece of work was finished. 1 is checked in part.');
  });
  it('each number that leads somewhere is the number of those lines', () => {
    const some = sums(9, 2, 3, 1);
    for (const { text, show } of headline(some)) {
      if (!show) continue;
      const n = Number(/\d+/.exec(text)![0]);
      expect(n, text).toBe(show === 'all' ? some.finished : some[show]);
    }
  });
});

describe('a line', () => {
  it('says how it was checked, or that it was not', () => {
    const text = (proof: Partial<Line['proof']>, approved = false) =>
      proofText({ proof: { state: 'checked', by: null, ...proof }, approved });
    expect(text({ by: 'fresh', command: 'pnpm test', of: [3, 3] })).toBe(
      'pnpm test passed, 3 of 3 in a fresh copy',
    );
    expect(text({ by: 'session', command: 'pnpm test' })).toBe('pnpm test passed');
    expect(text({ by: 'fresh' })).toBe('its check passed, in a fresh copy');
    expect(text({ by: 'session' })).toBe('its check passed in a session');
    expect(text({ by: 'look' })).toBe('a person looked at it');
    expect(text({ by: 'card' })).toBe('its evidence is complete');
    expect(text({ state: 'partly', why: 'before' })).toBe('changed after its check');
    expect(text({ state: 'partly', why: 'part' })).toBe('only a part of it was checked');
    expect(text({ state: 'none' })).toBe('no check known');
    expect(text({ state: 'none' }, true)).toBe('no check known, approved by a reviewer');
    expect(text({ state: 'none', why: 'failed' })).toBe('its own check failed last');
    expect(text({ state: 'none', why: 'refused' })).toBe('who was to look at it said: not yet');
    expect(text({ state: 'partly', why: 'unknown' })).toBe(
      'its check passed, on which commit is not known',
    );
  });
  it('is called by its goal or run, else by its pull request', () => {
    expect(titleOf(line())).toBe('Retry failed uploads');
    expect(titleOf(line({ title: null, branch: 'fix/sums' }))).toBe('#7 fix/sums');
    expect(titleOf(line({ title: null }))).toBe('#7');
    expect(titleOf(line({ title: null, pull: null }))).toBe('A piece of work');
  });
  it('taken back shows first, whatever its check said', () => {
    expect(markOf(line({ back: 9 })).word).toBe('Taken back');
    expect(markOf(line()).word).toBe('Checked');
    expect(markOf(line({ proof: { state: 'none', by: null } })).word).toBe('Not checked');
  });
  it('shows a number before and after with its unit', () => {
    const value = { name: 'Order list', unit: 'ms', from: 1240, to: 310 };
    expect(valueText(value)).toBe('Order list: 1,240 → 310 ms');
    expect(valueText(value, 'Order list')).toBe('1,240 → 310 ms');
    expect(valueText({ name: '', unit: '%', from: 71, to: 83.25 })).toBe('71% → 83.25%');
    expect(valueText({ name: '', unit: '', from: 0.5, to: 0.25 })).toBe('0.5 → 0.25');
  });
  it('waits for something, since a day', () => {
    expect(waitText({ at: NOW - 6 * DAY, next: 'review' }, NOW)).toBe(
      'waits for a review, for 6 days',
    );
    expect(waitText({ at: NOW - DAY, next: 'merge' }, NOW)).toBe(
      'approved, and not merged, for 1 day',
    );
    expect(waitText({ at: NOW - 1, next: 'pull' }, NOW)).toBe(
      'no pull request seen, for less than a day',
    );
    expect(waitText({ at: NOW - 3 * DAY, next: 'unseen' }, NOW)).toBe(
      'checked 3 days ago, MyPi does not see whether it was merged',
    );
  });
  it('a time in words that a person would use', () => {
    expect([0.4, 1, 3.17, 47.99, 48, 130].map(timeText)).toEqual([
      '24 min',
      '1 h',
      '3 h 10 min',
      '47 h 59 min',
      '2 days',
      '5 days',
    ]);
  });
});

it('what was learned, or nothing', () => {
  expect(rulesText({ made: 0, again: 0 })).toBeNull();
  expect(rulesText({ made: 1, again: 0 })).toBe('1 new team rule.');
  expect(rulesText({ made: 3, again: 1 })).toBe('3 new team rules, a rule was said again once.');
  expect(rulesText({ made: 0, again: 4 })).toBe('Rules were said again 4 times.');
  expect(triesText({ measured: 0, kept: 0 })).toBeNull();
  expect(triesText({ measured: 34, kept: 3 })).toBe(
    'MyPi’s runs measured 34 attempts and kept 3. Nobody has to try the rest again.',
  );
  expect(triesText({ measured: 2, kept: 2 })).toBe('MyPi’s runs measured 2 attempts and kept 2.');
});

describe('the copied text', () => {
  it('is short, and has the parts there are', () => {
    const text = resultsText(
      results({
        sums: sums(1, 0, 1),
        finished: [
          line(),
          line({
            title: null,
            branch: 'fix/sums',
            pull: { number: 9, url: null },
            proof: { state: 'none', by: null },
          }),
        ],
        better: [
          line({
            title: 'Order list',
            value: { name: 'Order list', unit: 'ms', from: 1240, to: 310 },
          }),
        ],
        waiting: [
          {
            ...line({ project: 'p_web', title: 'A smaller first page' }),
            at: NOW - 6 * DAY,
            next: 'review',
          },
        ],
        without: [{ project: 'p_web', run: 'u:r', title: 'Lazy fonts', at: NOW }],
        review: {
          opened: 9,
          approved: 8,
          all: { hours: 3.17, count: 8 },
          withCard: none,
          withoutCard: none,
          before: { hours: 11, count: 20 },
          unread: 0,
        },
        rules: { made: 2, again: 0, newest: [] },
      }),
      'Payments',
      NOW,
    );
    expect(text.split('\n')).toEqual([
      expect.stringMatching(/^Payments, api, web: \S+ \S+ to today$/),
      '2 pieces of work were finished. 1 is checked and 1 not, as far as MyPi knows.',
      '',
      'Got better',
      '- Order list (api): 1,240 → 310 ms',
      '',
      'Checked, not used yet',
      '- A smaller first page (web), waits for a review, for 6 days',
      '',
      'Finished without a full check',
      '- #9 fix/sums (api): no check known',
      '',
      'Tried without gain',
      '- Lazy fonts (web)',
      '',
      'Of 8 approved pull requests, half had their first approval within 3 h 10 min. Before MyPi: 11 h.',
      '2 new team rules.',
    ]);
  });
  it('is two lines when there is nothing more, and names the project when it is about one', () => {
    const text = resultsText(results({ project: 'p_web' }), 'Payments', NOW);
    expect(text.split('\n')).toEqual([
      expect.stringMatching(/^Payments, web: /),
      'Nothing was finished in this time, as far as MyPi knows.',
    ]);
  });
  it('cuts long lists, and says how many more there are in all, not only in the answer', () => {
    const waiting = Array.from({ length: 8 }, () => ({ ...line(), next: 'review' as const }));
    const lines = { better: 0, waiting: 240, without: 0, looked: 0 };
    expect(resultsText(results({ waiting, lines }), 'Payments', NOW)).toContain('- and 235 more');
    const finished = Array.from({ length: 8 }, () => line({ proof: { state: 'none', by: null } }));
    expect(resultsText(results({ finished, sums: sums(0, 0, 260) }), 'Payments', NOW)).toContain(
      '- and 255 more',
    );
  });
  it('says which projects it is about, and what cannot be known', () => {
    const many = ['api', 'web', 'ops', 'app', 'docs'].map((name) => ({ id: `p_${name}`, name }));
    expect(whereText({ places: many, project: null }, 'Payments')).toBe('Payments, 5 projects');
    expect(whereText({ places: many, project: 'p_ops' }, 'Payments')).toBe('Payments, ops');
    expect(whereText({ places: [], project: null }, 'Payments')).toBe('Payments');
    const some = results({ unseen: ['p_web'], began: [{ project: 'p_api', at: MONDAY }] });
    expect(unseenText(some)).toEqual([
      'MyPi does not see the pull requests of web. What was merged there may be missing.',
      expect.stringMatching(
        /^Pull requests count from the day they were connected: api from \S+ 2\.$/,
      ),
    ]);
    expect(resultsText(some, 'Payments', NOW)).toContain('What was merged there may be missing.');
  });
});

it('a team is new until anything at all is there', () => {
  expect(isNew(results())).toBe(true);
  expect(isNew(results({ weeks: [{ from: MONDAY, checked: 0, other: 1 }] }))).toBe(false);
  expect(isNew(results({ rules: { made: 1, again: 0, newest: [] } }))).toBe(false);
  expect(isNew(results({ review: { ...results().review, opened: 1 } }))).toBe(false);
});

it('Today speaks of the last week from Monday to Wednesday, until its page was open', () => {
  expect(mondayOf(NOW)).toBe(MONDAY);
  expect(mondayOf(MONDAY)).toBe(MONDAY);
  expect(mondayOf(MONDAY - 1)).toBe(MONDAY - 7 * DAY);
  expect(speaksOfLastWeek(MONDAY, null)).toBe(true);
  expect(speaksOfLastWeek(MONDAY + 3 * DAY - 1, MONDAY - 1)).toBe(true);
  expect(speaksOfLastWeek(MONDAY + 3 * DAY, null)).toBe(false);
  expect(speaksOfLastWeek(NOW, MONDAY + 5)).toBe(false);
  expect(lastWeekText('Payments', sums(4, 1))).toBe(
    'Last week in your projects of Payments: 5 pieces of work finished, 4 checked.',
  );
  expect(lastWeekText('Payments', sums(4))).toBe(
    'Last week in your projects of Payments: 4 pieces of work finished, all checked.',
  );
  expect(lastWeekText('Payments', sums(1))).toBe(
    'Last week in your projects of Payments: 1 piece of work finished, 1 checked.',
  );
});
