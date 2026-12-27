// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The words of a team's measure of its threads (0.35, TeamThreads.tsx). Pure functions, tested in
// tests/dashboard/thread-weeks.test.ts.
import { hoursText } from './evidence.js';
import { weekDay } from './rule-weeks.js';
import type { ThreadSum, ThreadWeeks } from './types.js';

type Name = keyof NonNullable<ThreadWeeks['sums']>;
const GROUPS: { name: string; rows: [Name, string][] }[] = [
  {
    name: 'Questions',
    rows: [
      ['asked', 'Asked'],
      ['by_mypi', 'Answered by a MyPi'],
      ['taken_back', 'Taken back after that'],
      ['passed', 'Passed to a person'],
      ['by_person', 'Answered by a person'],
    ],
  },
  {
    name: 'Work',
    rows: [
      ['requested', 'Asked for'],
      ['started', 'Started'],
      ['proposed', 'Pull request opened'],
      ['merged', 'Merged'],
    ],
  },
];
export interface SumRow {
  label: string;
  sum: ThreadSum;
}
/**
 * The rows of the table, questions and then work. A group with no number at all is left out, and
 * so is "Merged" while nothing can say it: only GitHub does, to a team that connected it.
 */
export const groupsOf = ({ sums }: Pick<ThreadWeeks, 'sums'>): { name: string; rows: SumRow[] }[] =>
  GROUPS.map(({ name, rows }) => ({
    name,
    rows: rows.flatMap(([key, label]) => {
      const sum = sums?.[key];
      return sum ? [{ label, sum }] : [];
    }),
  })).filter(({ rows }) =>
    rows.some(({ sum }) => sum.all !== null || sum.weeks.some((n) => n !== null)),
  );
/** "6 in 10", or null when there are too few to say. */
export const ofTenText = (ofTen: number | null) => (ofTen === null ? null : `${ofTen} in 10`);
/** "About 5 hours", and from two days on "About 3 days"; or null. */
export const timeText = (hours: number | null) =>
  hours === null
    ? null
    : `About ${hours < 48 ? hoursText(hours) : `${Math.round(hours / 24)} days`}`;
/** The Monday on which this week is over, so its numbers can come: "Dec 28". */
export const nextNumbers = (weeks: number[]) => weekDay(weeks.at(-1)! + 14 * 86_400_000);
