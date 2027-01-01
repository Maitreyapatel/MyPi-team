// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import { atLeast, ordered, planStart, startLabel } from '../../apps/dashboard/src/start/model.js';

// Where work starts from MyPi Cloud (0.39, STEP2B A6): the default first; the first start asks when there is none.
const desk = { link: 'L_desk', name: 'Desk' };
const lap = { link: 'L_lap', name: 'Laptop' };

describe('where work starts', () => {
  it('starts on your default when it can, with the others in the menu', () => {
    expect(planStart([desk, lap], 'L_lap')).toEqual({
      first: lap,
      others: [desk],
      asks: false,
      defaultAway: false,
    });
    expect(ordered([desk, lap], 'L_lap')).toEqual([lap, desk]);
    expect(startLabel('Start a run', lap)).toBe('Start a run on Laptop');
  });

  it('asks the first time, when there is no default and more than one could', () => {
    expect(planStart([desk, lap], null)).toEqual({
      first: null,
      others: [desk, lap],
      asks: true,
      defaultAway: false,
    });
    expect(startLabel('Start a run', null)).toBe('Start a run');
  });

  it('with one computer, starts there and asks nothing', () => {
    expect(planStart([desk], null)).toMatchObject({ first: desk, asks: false });
  });

  it('says so when your default cannot start it now, and asks among the others', () => {
    expect(planStart([desk, lap], 'L_gone')).toMatchObject({
      first: null,
      asks: true,
      defaultAway: true,
    });
    expect(planStart([desk], 'L_gone')).toMatchObject({ first: desk, defaultAway: true });
    expect(planStart([], 'L_desk')).toMatchObject({ first: null, asks: false, defaultAway: true });
  });

  it('knows a MyPi that names each folder’s project: 0.39 and later', () => {
    expect(atLeast('0.39.0', '0.39.0')).toBe(true);
    expect(atLeast('0.40.1', '0.39.0')).toBe(true);
    expect(atLeast('1.0.0', '0.39.0')).toBe(true);
    expect(atLeast('0.38.2', '0.39.0')).toBe(false);
    expect(atLeast('0.9.9', '0.39.0')).toBe(false);
    expect(atLeast('', '0.39.0')).toBe(false);
  });
});
