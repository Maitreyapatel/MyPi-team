// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import {
  groupsOf,
  nextNumbers,
  ofTenText,
  timeText,
} from '../../apps/dashboard/src/thread-weeks.js';
import type { ThreadSum, ThreadWeeks } from '../../apps/dashboard/src/types.js';

// The words of a team's measure of its threads (0.35, STEP3 A10), and which rows it has.
const none: ThreadSum = { weeks: [null, null, null, null, null], all: null };
const some = (all: number): ThreadSum => ({ weeks: [null, null, null, null, 10], all });
const sums = (extra: object = {}): ThreadWeeks['sums'] => ({
  ...{ asked: none, by_mypi: none, passed: none, by_person: none, taken_back: none },
  ...{ requested: none, started: none, proposed: none, merged: null },
  ...extra,
});

describe('a team’s threads, in numbers', () => {
  it('has the questions and the work, each only when there is a number to show', () => {
    expect(groupsOf({ sums: null })).toEqual([]);
    expect(groupsOf({ sums: sums() })).toEqual([]);
    const [questions, ...rest] = groupsOf({ sums: sums({ asked: some(30) }) });
    expect(rest).toEqual([]);
    expect(questions!.rows.map((row) => row.label)).toEqual([
      'Asked',
      'Answered by a MyPi',
      'Taken back after that',
      'Passed to a person',
      'Answered by a person',
    ]);
  });
  it('says what was merged only where something can say it', () => {
    const work = (merged: ThreadSum | null) =>
      groupsOf({ sums: sums({ requested: some(20), merged }) })[0]!.rows.map((row) => row.label);
    expect(work(null)).toEqual(['Asked for', 'Started', 'Pull request opened']);
    expect(work(none)).toEqual(['Asked for', 'Started', 'Pull request opened', 'Merged']);
  });
  it('reads as people read it', () => {
    expect([ofTenText(6), ofTenText(null)]).toEqual(['6 in 10', null]);
    expect([1, 5, 47, 48, 80].map(timeText)).toEqual([
      'About 1 hour',
      'About 5 hours',
      'About 47 hours',
      'About 2 days',
      'About 3 days',
    ]);
    expect(timeText(null)).toBeNull();
    // On Wednesday 23 December the last week that is over began on the 14th.
    expect(nextNumbers([Date.UTC(2026, 11, 7), Date.UTC(2026, 11, 14)])).toBe('Dec 28');
  });
});
