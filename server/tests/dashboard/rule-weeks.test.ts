// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import { countAxis, weekDay, weekName, weeksText } from '../../apps/dashboard/src/rule-weeks.js';

// A team's two weekly lines (0.34, STEP2 R12): whole numbers on the axis, zeros that read as
// zeros, and the totals in one sentence. No name anywhere.
const week = (day: number, made: number, again: number) => ({
  from: Date.UTC(2026, 11, day),
  made,
  again,
});

describe('a team’s two weekly lines', () => {
  it('counts on whole numbers from 0, to at least 4, with at most 5 lines', () => {
    expect(countAxis(0)).toEqual({ top: 4, step: 1 });
    expect(countAxis(3)).toEqual({ top: 4, step: 1 });
    expect(countAxis(5)).toEqual({ top: 5, step: 1 });
    expect(countAxis(6)).toEqual({ top: 6, step: 2 });
    expect(countAxis(11)).toEqual({ top: 15, step: 5 });
    expect(countAxis(240)).toEqual({ top: 250, step: 50 });
    for (const most of [0, 1, 7, 19, 33, 101, 999, 4321, 12_345]) {
      const { top, step } = countAxis(most);
      expect(Number.isInteger(step) && top % step === 0, String(most)).toBe(true);
      expect(top).toBeGreaterThanOrEqual(Math.max(4, most));
      expect(top / step).toBeLessThanOrEqual(5);
    }
  });

  it('names the weeks by their Monday, the last one as this week', () => {
    const weeks = [week(7, 1, 0), week(14, 2, 1)];
    expect(weekDay(weeks[0]!.from)).toBe(
      new Date(weeks[0]!.from).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      }),
    );
    expect(weekName(weeks, 0)).toBe(`Week of ${weekDay(weeks[0]!.from)}`);
    expect(weekName(weeks, 1)).toBe(`This week, from ${weekDay(weeks[1]!.from)}`);
  });

  it('says both totals, zeros too', () => {
    expect(weeksText([week(7, 1, 0), week(14, 2, 1)])).toBe(
      'In the last 2 weeks: 3 team rules made, and rules said again 1 time.',
    );
    expect(weeksText(Array.from({ length: 12 }, (_, i) => week(i + 1, 0, 0)))).toBe(
      'In the last 12 weeks: 0 team rules made, and rules said again 0 times.',
    );
  });
});
