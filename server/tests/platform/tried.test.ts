// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PushResult } from '@mypi/protocol';
import {
  app,
  cloudServer,
  joinByInvite,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// What was tried (0.30, feature `run-tried`): run records carry their measured attempts, and a
// project's page lists them, newest first, with the run and who ran it. Only members see them.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let carl: Person;
let project = '';
let diary = '';
const DAY = 86_400_000;
/** One measured attempt, as a 0.30 client sends it. */
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  n,
  cause: 'The cache is cold on each run',
  change: `Keep the parsed config between runs (${n})`,
  expected: 20,
  measured: 15,
  base: 16,
  result: 'discarded',
  gain: -1,
  agent: 'pi',
  model: null,
  at: Date.now() - n * 60_000,
  ...extra,
});
interface Tried {
  n: number;
  change: string;
  cause: string | null;
  result: string;
  at: number;
  idea: string | null;
  run: { uid: string; name: string | null; metric: string | null; direction: string | null };
  by: { id: string; name: string; mine: boolean };
}
const tried = async (who: Person, where = project) =>
  app<{ tried: Tried[] }>(server.base, who.cookie, 'GET', `projects/${where}/tried`);
const send = async (who: Person, uid: string, patch: Record<string, unknown>, where = project) => {
  const res = await v1<{ results: PushResult[] }>(server.base, who.token, 'POST', 'push', {
    ops: [op(where, { kind: 'run', uid: `${who.id}:${uid}`, patch })],
  });
  return res.body.results[0]!;
};

beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  carl = await signUp(server, 'Carl');
  const team = await app<{ id: string }>(server.base, ann.cookie, 'POST', 'teams', {
    name: 'Harbour',
  });
  const invite = await app<{ link: string }>(
    server.base,
    ann.cookie,
    'POST',
    `teams/${team.body.id}/invites`,
    { role: 'member', days: 7 },
  );
  bob = await joinByInvite(server, invite.body.link, 'Bob');
  const create = async (name: string, extra: Record<string, unknown> = {}) =>
    (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
        name,
        remote: `github.com/harbour/${name}`,
        ...extra,
      })
    ).body.id;
  project = await create('api', { team: team.body.id });
  diary = await create('diary');
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});

describe('What was tried (0.30)', () => {
  it('keeps the attempts a run record carries, at most 40', async () => {
    expect(
      await send(ann, 't_fast', {
        name: 'Faster tests',
        metric: 'seconds',
        direction: 'minimize',
        tried: [
          row(1, { result: 'kept', measured: 12, gain: 4, idea: 'Cache the config' }),
          row(2),
        ],
      }),
    ).toMatchObject({ ok: true });
    const many = Array.from({ length: 41 }, (_, i) => row(i + 1));
    const refused = await send(ann, 't_many', { name: 'Too many', tried: many });
    expect(refused).toMatchObject({ ok: false });
    expect(refused.error).toContain('"tried" is not valid');
  });

  it('lists them newest first, with the run and who ran it', async () => {
    expect(
      await send(bob, 't_slow', {
        name: 'Slower start',
        metric: 'ms',
        direction: 'minimize',
        tried: [row(3, { cause: null, change: 'Lazy imports', at: Date.now() })],
      }),
    ).toMatchObject({ ok: true });
    const res = await tried(ann);
    expect(res.status).toBe(200);
    expect(res.body.tried.map((t) => [t.run.uid, t.n])).toEqual([
      [`${bob.id}:t_slow`, 3],
      [`${ann.id}:t_fast`, 1],
      [`${ann.id}:t_fast`, 2],
    ]);
    expect(res.body.tried[0]).toMatchObject({
      cause: null,
      change: 'Lazy imports',
      result: 'discarded',
      run: { name: 'Slower start', metric: 'ms', direction: 'minimize' },
      by: { id: bob.id, name: 'Bob', mine: false },
    });
    expect(res.body.tried[1]).toMatchObject({
      result: 'kept',
      idea: 'Cache the config',
      run: { name: 'Faster tests', metric: 'seconds' },
      by: { id: ann.id, name: 'Ann', mine: true },
    });
    // Bob sees the same list, his own attempts as his.
    expect((await tried(bob)).body.tried.map((t) => t.by.mine)).toEqual([true, false, false]);
  });

  it('leaves out a row it cannot show, and keeps the rest of its record', async () => {
    expect(
      await send(ann, 't_odd', {
        name: 'Odd rows',
        tried: [
          row(4, { change: '' }),
          row(5, { result: 'maybe' }),
          row(6, { n: 'six' }),
          row(7, { measured: 'fast', at: 'yesterday', agent: '  claude-code  ' }),
        ],
      }),
    ).toMatchObject({ ok: true });
    const odd = (await tried(ann)).body.tried.filter((t) => t.run.uid === `${ann.id}:t_odd`);
    expect(odd).toHaveLength(1);
    expect(odd[0]).toMatchObject({ n: 7, measured: null, agent: 'claude-code' });
    // A row without a time of its own takes its record's.
    expect(odd[0]!.at).toBeGreaterThan(Date.now() - 60_000);
  });

  it('gives a result its own attempts, and leaves them out of the lists', async () => {
    const page = await app<{ run: { data: { tried?: Tried[] } } }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${project}/runs/${encodeURIComponent(`${ann.id}:t_odd`)}`,
    );
    expect(page.body.run.data.tried?.map((t) => t.n)).toEqual([7]);
    const lists = [
      await app<{ runs: { data: Record<string, unknown> }[] }>(
        server.base,
        ann.cookie,
        'GET',
        'runs',
      ),
      await app<{ runs: { data: Record<string, unknown> }[] }>(
        server.base,
        ann.cookie,
        'GET',
        `projects/${project}/runs`,
      ),
    ];
    for (const list of lists) {
      expect(list.body.runs.length).toBeGreaterThan(0);
      for (const run of list.body.runs) expect(run.data).not.toHaveProperty('tried');
    }
  });

  it('leaves out attempts older than 90 days, and lists at most 400', async () => {
    expect(
      await send(ann, 't_old', {
        name: 'Long ago',
        tried: [row(8, { at: Date.now() - 100 * DAY, change: 'An old idea' })],
      }),
    ).toMatchObject({ ok: true });
    expect((await tried(ann)).body.tried.map((t) => t.change)).not.toContain('An old idea');
    for (let i = 0; i < 11; i++)
      expect(
        await send(ann, `t_bulk${i}`, {
          name: `Bulk ${i}`,
          tried: Array.from({ length: 40 }, (_, j) => row(j + 1, { at: Date.now() - DAY })),
        }),
      ).toMatchObject({ ok: true });
    const all = (await tried(ann)).body.tried;
    expect(all).toHaveLength(400);
    // The newest come first: the four from before stay, and 396 of the 440 from a day ago.
    expect(all.map((t) => t.run.uid)).toContain(`${bob.id}:t_slow`);
    expect(all.filter((t) => t.run.uid.includes(':t_bulk'))).toHaveLength(396);
    const at = all.map((t) => t.at);
    expect(at).toEqual([...at].sort((a, b) => b - a));
  });

  it('lists nothing for a run from a client before 0.30, which sends no rows', async () => {
    expect(await send(ann, 't_029', { name: 'From 0.29', state: 'done' }, diary)).toMatchObject({
      ok: true,
    });
    expect((await tried(ann, diary)).body).toEqual({ tried: [] });
  });

  it('shows a teammate only the projects you share, and an outsider nothing', async () => {
    expect(
      await send(ann, 't_diary', { name: 'Diary', tried: [row(9, { change: 'Private' })] }, diary),
    ).toMatchObject({ ok: true });
    expect((await tried(ann, diary)).body.tried.map((t) => t.change)).toEqual(['Private']);
    for (const [who, where] of [
      [bob, diary],
      [carl, diary],
      [carl, project],
    ] as const) {
      const res = await tried(who, where);
      expect(res.status, `${who.name} in ${where}`).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('Keep the parsed config');
      expect(JSON.stringify(res.body)).not.toContain('Private');
    }
  });
});
