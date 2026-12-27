// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ruleUseLine } from '../../apps/dashboard/src/computer/shared-types.js';
import { CLIENT } from '../helpers/cli.js';

// A team rule's three numbers on its row in a computer's page (0.34, STEP2 R9). The page imports
// `ruleUseLine` from @mypi/shared, whose runtime is not vendored: the shim keeps a copy.
const USES = [
  { reached: 14, cited: 3, again: 1, here: false },
  { reached: 2, cited: 0, again: null, here: true },
  { reached: 2, cited: 1, again: null, here: false },
  null,
  undefined,
];

describe("a team rule's line of numbers", () => {
  it('says the team’s sums, or this computer’s own counts', () => {
    expect(USES.map((use) => ruleUseLine(use))).toEqual([
      'Reached 14 · Cited 3 · Said again 1',
      'Reached 2 · Cited 0 on this computer',
      'Reached 2 · Cited 1 · Said again 0',
      null,
      null,
    ]);
  });

  const built = resolve(CLIENT, 'packages/shared/dist/format.js');
  it.skipIf(!existsSync(built))("says it as the client's own `ruleUseLine`", async () => {
    const client = (await import(pathToFileURL(built).href)) as {
      ruleUseLine: typeof ruleUseLine;
    };
    for (const use of USES) expect(ruleUseLine(use)).toBe(client.ruleUseLine(use));
  });
});
