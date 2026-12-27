// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
  TriedFinding,
  TriedRow,
} from '../../vendor/mypi-client/packages/shared/src/research-types.js';
import { groupTried, projectTried, runTried } from '../../apps/dashboard/src/tried/rows.js';
import type { ProjectTriedView, RunView } from '../../apps/dashboard/src/types.js';
import { CLIENT } from '../helpers/cli.js';

// What was tried on the dashboard (0.30): the server's rows as the client's list takes them, and
// the client's grouping, copied because its package reads the client's database.
const at = 1_765_000_000_000;
const attempt = (n: number, extra: Partial<ProjectTriedView> = {}): ProjectTriedView => ({
  n,
  cause: 'The cache is cold on each run',
  change: `Keep the parsed config (${n})`,
  expected: 20,
  measured: 15,
  base: 16,
  result: 'discarded',
  gain: -1,
  agent: 'pi',
  model: null,
  idea: null,
  at: at - n,
  run: { uid: 'u_ann:t_fast', name: 'Faster tests', metric: 'seconds', direction: 'minimize' },
  by: { id: 'u_ann', name: 'Ann', mine: true },
  ...extra,
});
const rows: ProjectTriedView[] = [
  attempt(1, { result: 'kept', measured: 12, gain: 4 }),
  attempt(2),
  attempt(3, {
    cause: null,
    change: 'Run the slow tests last',
    run: { uid: 'u_bob:t_order', name: 'Test order', metric: null, direction: null },
    by: { id: 'u_bob', name: 'Bob', mine: false },
  }),
  attempt(4, { cause: 'The cache is COLD on each run!', idea: 'Cache the config' }),
  attempt(5, { cause: 'Slow disk', measured: null, result: 'rejected', gain: null }),
];

describe('What was tried on the dashboard (0.30)', () => {
  it("makes the server's rows the client's, with who ran each", () => {
    const made = projectTried('p_api', rows);
    expect(made[0]).toMatchObject({
      project: 'p_api',
      task: 'u_ann:t_fast',
      runName: 'Faster tests',
      metric: 'seconds',
      direction: 'minimize',
      result: 'kept',
      origin: 'u_ann:t_fast',
      // The client's list says "by you": here there is no "this computer".
      by: { mine: false, name: 'you' },
    });
    expect(made[2]).toMatchObject({ origin: 'u_bob:t_order', by: { mine: false, name: 'Bob' } });
    expect(made[3]?.idea).toBe('Cache the config');
    // The server's order, newest first, stays the order of ids.
    expect(made.map((r) => r.id)).toEqual([5, 4, 3, 2, 1]);
  });

  it('groups by cause, or by change without one; measured and never kept is a dead end', () => {
    const findings = groupTried(projectTried('p_api', rows));
    expect(findings.map((f) => [f.cause, f.rows.map((r) => r.n), f.kept, f.deadEnd])).toEqual([
      ['The cache is cold on each run', [1, 2, 4], 1, false],
      ['Run the slow tests last', [3], 0, true],
      ['Slow disk', [5], 0, false],
    ]);
    expect(findings[0]?.bestGain).toBe(4);
  });

  it('gives a result its own attempts, saying no one, as its page says whose run it is', () => {
    const run: RunView = {
      uid: 'u_ann:t_fast',
      project: 'p_api',
      author: { id: 'u_ann', name: 'Ann' },
      mine: true,
      updated: at,
      comments: 0,
      data: { name: 'Faster tests', metric: 'seconds', direction: 'up', tried: rows.slice(0, 2) },
    };
    const own = runTried('p_api', run);
    expect(own.map((r) => [r.task, r.n, r.origin, r.by])).toEqual([
      ['u_ann:t_fast', 1, '', undefined],
      ['u_ann:t_fast', 2, '', undefined],
    ]);
    // A direction the client does not know is none.
    expect(own[0]?.direction).toBeNull();
    expect(runTried('p_api', { ...run, data: { name: 'Before 0.30' } })).toEqual([]);
  });

  const built = resolve(CLIENT, 'packages/research/dist/tried.js');
  it.skipIf(!existsSync(built))("groups exactly as the client's own `groupTried`", async () => {
    const client = (await import(pathToFileURL(built).href)) as {
      groupTried: (rows: TriedRow[]) => TriedFinding[];
    };
    const many = [
      ...projectTried('p_api', rows),
      ...projectTried(
        'p_api',
        ['Batch the writes', 'batch THE writes!', 'Batch all the writes now', 'Ünïcode cause'].map(
          (cause, i) => attempt(10 + i, { cause, at: at - 100 - i, result: 'kept', gain: i }),
        ),
      ),
    ];
    expect(groupTried(many)).toEqual(client.groupTried(many));
    expect(groupTried([])).toEqual(client.groupTried([]));
  });
});
