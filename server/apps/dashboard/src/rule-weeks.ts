// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The words and the axis of a team's two weekly lines (0.34, TeamRules.tsx). Pure functions,
// tested in tests/dashboard/rule-weeks.test.ts.
import { plural } from './format.js';
import type { RuleWeek } from './types.js';

/** "Dec 14": a week's Monday, as the server counts it (UTC). */
export const weekDay = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** The week's name in the readout and the table. The last one is still under way. */
export const weekName = (weeks: RuleWeek[], index: number) =>
  index === weeks.length - 1
    ? `This week, from ${weekDay(weeks[index]!.from)}`
    : `Week of ${weekDay(weeks[index]!.from)}`;
/**
 * The top of the count axis and its step: whole numbers only, at least 4, at most 5 lines. A team
 * with nothing still has an axis from 0 to 4, so its zeros read as zeros.
 */
export function countAxis(most: number): { top: number; step: number } {
  for (const step of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]) {
    const top = Math.max(4, Math.ceil(most / step) * step);
    if (top / step <= 5) return { top, step };
  }
  const step = 10 ** Math.ceil(Math.log10(most / 5));
  return { top: Math.ceil(most / step) * step, step };
}
/** Both lines' totals, in one sentence. */
export function weeksText(weeks: RuleWeek[]): string {
  const made = weeks.reduce((n, week) => n + week.made, 0);
  const again = weeks.reduce((n, week) => n + week.again, 0);
  return `In the last ${weeks.length} weeks: ${plural(made, 'team rule')} made, and rules said again ${plural(again, 'time')}.`;
}
