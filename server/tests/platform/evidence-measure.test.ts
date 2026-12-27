// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, describe, expect, it } from 'vitest';
import {
  FEWEST,
  hasCard,
  hoursToApproval,
  measure,
  median,
  type MeasuredPull,
} from '../../packages/platform/src/evidence-measure.js';

// The numbers of a team's Evidence panel (0.33, STEP1 E10), from rows alone: medians, the cut at
// five, times as UTC instants, an approval before a pull request was marked ready, and one that
// was closed and opened again.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Noon UTC on 1 Dec 2026. */
const T = Date.UTC(2026, 11, 1, 12);
/** A pull request opened at `opened`, never a draft, with what a test says on top. */
const pull = (opened: number, over: Partial<MeasuredPull> = {}): MeasuredPull => ({
  opened,
  ready: opened,
  approved: null,
  closed: null,
  draft: false,
  card: null,
  // A card is posted when the pull request opens, unless a test says otherwise.
  cardAt: over.card ? opened : null,
  ...over,
});
/** One approved `hours` after it opened. */
const approvedAfter = (hours: number, over: Partial<MeasuredPull> = {}) =>
  pull(T, { approved: T + hours * HOUR, ...over });
const ALL = { from: 0, to: null };

describe('the median', () => {
  it('is the middle value, or the mean of the two middle ones', () => {
    expect(median([9, 1, 5, 3, 7])).toEqual({ hours: 5, count: 5 });
    expect(median([1, 2, 3, 4, 10, 20])).toEqual({ hours: 3.5, count: 6 });
    // Order does not matter, and values are compared as numbers, not as text.
    expect(median([10, 9, 100, 2, 11])).toEqual({ hours: 10, count: 5 });
  });

  it('is not given for fewer than five: the count says how many there were', () => {
    expect(FEWEST).toBe(5);
    expect(median([])).toEqual({ hours: null, count: 0 });
    expect(median([1, 2, 3, 4])).toEqual({ hours: null, count: 4 });
    expect(median([1, 2, 3, 4, 5])).toEqual({ hours: 3, count: 5 });
  });

  it('cuts each half of the panel at five on its own', () => {
    const rows = [
      ...[1, 2, 3, 4, 5].map((h) => approvedAfter(h, { card: 'complete' })),
      ...[10, 20, 30, 40].map((h) => approvedAfter(h)),
    ];
    const m = measure(rows, ALL);
    expect(m.withCard).toEqual({ hours: 3, count: 5 });
    expect(m.withoutCard).toEqual({ hours: null, count: 4 });
    // All nine together make a number.
    expect(m.all).toEqual({ hours: 5, count: 9 });
  });
});

describe('hours to the first approval', () => {
  it('runs from opened, or from marked ready, to the first approval', () => {
    expect(hoursToApproval(pull(T, { approved: T + 90 * 60_000 }))).toBe(1.5);
    // Opened as a draft, marked ready a day later, approved two hours after that.
    expect(hoursToApproval(pull(T, { ready: T + DAY, approved: T + DAY + 2 * HOUR }))).toBe(2);
    expect(hoursToApproval(pull(T))).toBeNull();
  });

  it('counts an approval given before it was marked ready from when it opened', () => {
    // Approved while still a draft, 5 hours after it opened; marked ready the next day.
    const early = pull(T, { ready: T + DAY, approved: T + 5 * HOUR });
    expect(hoursToApproval(early)).toBe(5);
    // Never a negative wait, and never a wait from the day it was marked ready.
    const m = measure([early, ...[1, 2, 3, 4].map((h) => approvedAfter(h))], ALL);
    expect(m.withoutCard).toEqual({ hours: 3, count: 5 });
    // Approved while a draft, and still a draft: approved, measured from when it opened.
    const draft = pull(T, { ready: null, draft: true, approved: T + 7 * HOUR });
    expect(hoursToApproval(draft)).toBe(7);
    expect(measure([draft], ALL)).toMatchObject({ approved: 1, drafts: 0 });
  });

  it('works on UTC instants: a night across midnight and a change of month are plain hours', () => {
    // Opened at 23:30 UTC on 30 Nov, approved at 01:30 UTC on 1 Dec.
    const opened = Date.UTC(2026, 10, 30, 23, 30);
    const late = pull(opened, { approved: Date.UTC(2026, 11, 1, 1, 30) });
    expect(hoursToApproval(late)).toBe(2);
    // Across the day Europe's clocks go back (25 Oct 2026): still 24 hours, not 25.
    const autumn = Date.UTC(2026, 9, 24, 12);
    expect(hoursToApproval(pull(autumn, { approved: autumn + DAY }))).toBe(24);
  });
});

describe('a window of pull requests', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('counts every pull request opened in it once: approved, open, a draft, or closed', () => {
    const rows = [
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((h) => approvedAfter(h)),
      pull(T),
      pull(T + HOUR),
      pull(T, { ready: null, draft: true }),
      pull(T, { closed: T + 3 * HOUR }),
    ];
    const m = measure(rows, ALL);
    expect(m).toMatchObject({ opened: 13, approved: 9, open: 2, drafts: 1, closed: 1 });
    expect(m.approved + m.open + m.drafts + m.closed).toBe(m.opened);
    // Merged without an approval is closed without one: never dropped, never approved.
    const merged = pull(T, { closed: T + HOUR });
    expect(measure([merged], ALL)).toMatchObject({ opened: 1, approved: 0, closed: 1 });
  });

  it('counts one closed and opened again as open, and its approval from when it first asked', () => {
    // Opened, closed, opened again: GitHub then says it is not closed. Approved after that.
    const again = pull(T, { closed: null, approved: T + 30 * HOUR });
    const waiting = pull(T + HOUR, { closed: null });
    const m = measure([again, waiting], ALL);
    expect(m).toMatchObject({ opened: 2, approved: 1, open: 1, closed: 0 });
    expect(hoursToApproval(again)).toBe(30);
  });

  it('takes a pull request by when it opened, from the window’s first instant up to its end', () => {
    const from = T;
    const to = T + 30 * DAY;
    const rows = [pull(from - 1), pull(from), pull(to - 1), pull(to)];
    expect(measure(rows, { from, to }).opened).toBe(2);
    expect(measure(rows, { from, to: null }).opened).toBe(3);
  });

  it('gives the same numbers in any time zone', () => {
    const rows = [
      ...[1, 2, 3, 4, 5].map((h) => approvedAfter(h, { card: 'complete' })),
      pull(Date.UTC(2026, 10, 30, 23, 30), { approved: Date.UTC(2026, 11, 1, 1, 30) }),
    ];
    const window = { from: Date.UTC(2026, 10, 30, 23), to: null };
    process.env.TZ = 'UTC';
    const there = measure(rows, window);
    process.env.TZ = 'Pacific/Kiritimati';
    expect(measure(rows, window)).toEqual(there);
    process.env.TZ = 'America/Adak';
    expect(measure(rows, window)).toEqual(there);
    expect(there.opened).toBe(6);
  });

  it('counts the cards, the complete ones, and splits the hours by card', () => {
    const rows = [
      approvedAfter(2, { card: 'complete' }),
      approvedAfter(4, { card: 'partial' }),
      approvedAfter(6, { card: 'none' }),
      approvedAfter(8, { card: 'complete' }),
      approvedAfter(10, { card: 'complete' }),
      pull(T, { card: 'complete' }),
      ...[20, 22, 24, 26, 28, 30].map((h) => approvedAfter(h)),
    ];
    const m = measure(rows, ALL);
    expect(m).toMatchObject({ opened: 12, approved: 11, open: 1, cards: 6, complete: 4 });
    expect(m.withCard).toEqual({ hours: 6, count: 5 });
    expect(m.withoutCard).toEqual({ hours: 25, count: 6 });
  });

  it('counts an approved pull request with a card only when the card came before the approval', () => {
    const rows = [
      // Posted an hour after it opened, approved two hours after: with a card.
      approvedAfter(2, { card: 'complete', cardAt: T + HOUR }),
      // Posted after the approval: it did not help the review, so it counts without one.
      approvedAfter(2, { card: 'complete', cardAt: T + 3 * HOUR }),
      // Posted at the very moment of the approval: not before it.
      approvedAfter(4, { card: 'partial', cardAt: T + 4 * HOUR }),
      // A card with no time: not counted as before.
      approvedAfter(6, { card: 'complete', cardAt: null }),
      // Never approved: counted by whether it has a card now, posted whenever.
      pull(T, { card: 'complete', cardAt: T + 30 * DAY }),
      pull(T, { card: 'none', cardAt: null }),
      pull(T),
    ];
    const m = measure(rows, ALL);
    expect(m).toMatchObject({ opened: 7, approved: 4, open: 3, cards: 3, complete: 2 });
    expect(m.withCard.count).toBe(1);
    expect(m.withoutCard.count).toBe(3);
    expect(hasCard({ card: 'complete', cardAt: T, approved: T + 1 })).toBe(true);
    expect(hasCard({ card: 'complete', cardAt: T + 1, approved: T + 1 })).toBe(false);
    expect(hasCard({ card: null, cardAt: T, approved: T + 1 })).toBe(false);
    expect(hasCard({ card: 'none', cardAt: null, approved: null })).toBe(true);
  });

  it('holds nothing but counts and hours: no name, nothing to rank a person by', () => {
    const m = measure([approvedAfter(1)], ALL);
    expect(Object.keys(m).sort()).toEqual(
      [
        'all',
        'approved',
        'cards',
        'closed',
        'complete',
        'drafts',
        'open',
        'opened',
        'withCard',
        'withoutCard',
      ].sort(),
    );
  });
});
