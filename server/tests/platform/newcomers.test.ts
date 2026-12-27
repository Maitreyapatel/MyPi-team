// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PullResponse, PushResult } from '@mypi/protocol';
import { exportTeam, joinTeam, openDb } from '@mypi/platform';
import { restoreFrom } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import { mergeProject, pull as pullOf } from '../../packages/platform/src/records.js';
import { leaveTeam } from '../../packages/platform/src/teams.js';
import {
  app,
  cloudServer,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// A deleted record tells a newcomer nothing (0.34.2, newcomers.ts): who never had a note is not sent
// that it is gone. Whoever may have had it still is, and every computer's place in the log is as before.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let team: { id: string; slug: string };
let api: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  bob = await signUp(server, 'Bob');
  team = (await app<typeof team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
  joinTeam(server.ctx.db, team.id, bob.id);
  api = await project('api', team.id);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
async function project(name: string, where?: string) {
  const body = { name, remote: `github.com/acme/${name}`, ...(where ? { team: where } : {}) };
  return (await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', body, 3)).body.id;
}
async function push(who: Person, ...ops: Record<string, unknown>[]) {
  const sent = await v1<{ results: PushResult[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops },
    3,
  );
  expect(sent.body.results.filter((result) => !result.ok)).toEqual([]);
}
const add = (where: string, uid: string, extra: Record<string, unknown> = {}) =>
  op(where, { kind: 'note', uid, patch: note(`The note ${uid}`, extra) });
const remove = (where: string, uid: string, patch?: Record<string, unknown>) =>
  op(where, { kind: 'note', uid, deleted: true, ...(patch ? { patch } : {}) });
/** What a computer that has nothing yet is sent: a new one, or any after a restore. */
const pull = async (who: Person) =>
  (await v1<PullResponse>(server.base, who.token, 'GET', 'pull?since=', undefined, 3)).body;
const uids = async (who: Person) => (await pull(who)).records.map((r) => r.uid).sort();
const comes = async (name: string) => {
  const who = await signUp(server, name);
  joinTeam(server.ctx.db, team.id, who.id);
  return who;
};

describe('who never had a note is not sent that it is gone', () => {
  it('when it went before they came; who was there still hears of it', async () => {
    await push(ann, add(api, 'n_stays'), add(api, 'n_gone'));
    await push(
      bob,
      op(api, { kind: 'comment', uid: 'c_gone', patch: { on: 'note:n_stays', text: 'Really?' } }),
    );
    await push(ann, remove(api, 'n_gone', { kept: true }));
    await push(bob, op(api, { kind: 'comment', uid: 'c_gone', deleted: true }));
    const chen = await comes('Chen');
    expect(await uids(chen)).toEqual(['n_stays']);
    // Nor is anybody named who is in nothing she was sent.
    expect((await pull(chen)).users).toEqual({ [ann.id]: 'Ann' });
    for (const who of [ann, bob]) expect(await uids(who)).toEqual(['c_gone', 'n_gone', 'n_stays']);
    // From now on she hears of what goes, like everyone.
    await push(ann, remove(api, 'n_stays'));
    expect(await uids(chen)).toEqual(['n_stays']);
    expect((await pull(chen)).records[0]).toMatchObject({ deleted: true, author: ann.id });
  });

  it('when their team got the project later: by a move, and by a merge into theirs', async () => {
    // A computer asks who she is, and so she has a project of her own (0.20).
    await v1(server.base, ann.token, 'GET', 'me', undefined, 3);
    const [moves, merges] = [await project('moves'), await project('merges')];
    for (const where of [moves, merges]) {
      await push(ann, add(where, `n_${where}`), add(where, `k_${where}`));
      await push(ann, remove(where, `k_${where}`, { kept: true }));
      // One that reads as about her is kept to her own project as it goes to the team.
      await push(ann, add(where, `p_${where}`, { type: 'preference' }));
    }
    const to = { team: team.id };
    const moved = await v1(server.base, ann.token, 'POST', `projects/${moves}/move`, to, 3);
    expect(moved.status).toBe(200);
    mergeProject(server.ctx.db, merges, api, ann.id);
    const bobs = await pull(bob);
    expect(bobs.records.map((r) => r.uid).sort()).toEqual([`n_${merges}`, `n_${moves}`].sort());
    expect(JSON.stringify(bobs)).not.toContain('kept');
    // Ann's other computers have them, and are told.
    expect(await uids(ann)).toEqual(
      expect.arrayContaining([`k_${merges}`, `k_${moves}`, `p_${merges}`, `p_${moves}`]),
    );
  });

  it('in the team’s handbook too', async () => {
    const book = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', `teams/${team.id}/handbook`, {}, 3)
    ).body.id;
    await push(ann, add(book, 'h_gone'), add(book, 'h_stays'));
    await push(ann, remove(book, 'h_gone'));
    expect(await uids(await comes('Chen'))).toEqual(['h_stays']);
    expect(await uids(bob)).toEqual(['h_gone', 'h_stays']);
  });

  it('and every computer goes on from the same place, in the same order, page by page', async () => {
    for (let i = 0; i < 12; i++) await push(ann, add(api, `n_${i}`));
    for (const i of [0, 1, 2, 5, 11]) await push(ann, remove(api, `n_${i}`));
    const chen = await comes('Chen');
    for (let i = 12; i < 15; i++) await push(ann, add(api, `n_${i}`));
    for (const size of [1, 2, 3, 5, 500]) {
      const at = { ann: { [api]: 0 }, chen: { [api]: 0 } } as Record<
        string,
        Record<string, number>
      >;
      const got = { ann: [] as string[], chen: [] as string[] };
      for (let page = 0; page < 40; page++) {
        const all = pullOf(server.ctx.db, ann.id, { [api]: at.ann![api]! }, size);
        const hers = pullOf(server.ctx.db, chen.id, { [api]: at.chen![api]! }, size);
        expect(hers.more, `${size}`).toBe(all.more);
        expect(hers.cursors[api], `${size}`).toBe(all.cursors[api]);
        got.ann.push(...all.records.filter((r) => !r.deleted).map((r) => r.uid));
        got.chen.push(...hers.records.map((r) => r.uid));
        at.ann = all.cursors;
        at.chen = hers.cursors;
        if (!all.more) break;
      }
      expect(got.chen).toEqual(got.ann);
      expect(got.chen).toHaveLength(10);
    }
  });
});

describe('who may have had it is sent it, as before', () => {
  it('someone who left and came back: a computer that was off all the while has it still', async () => {
    const { db } = server.ctx;
    const chen = await comes('Chen');
    await push(ann, add(api, 'n_1'));
    expect(await uids(chen)).toEqual(['n_1']);
    leaveTeam(db, team.id, chen.id, chen.id);
    await push(ann, remove(api, 'n_1'));
    joinTeam(db, team.id, chen.id);
    expect(await uids(chen)).toEqual(['n_1']);
  });

  it('a note that was here before one of its id was merged in', async () => {
    const other = await project('other');
    await push(ann, add(api, 'n_1'), add(other, 'n_1'));
    expect(await uids(bob)).toEqual(['n_1']);
    await push(ann, add(other, 'n_1', { type: 'lesson' }), remove(other, 'n_1'));
    mergeProject(server.ctx.db, other, api, ann.id);
    const [one] = (await pull(bob)).records;
    expect(one).toMatchObject({ uid: 'n_1', deleted: true });
  });

  it('anyone, for what is from before a restore', async () => {
    await push(ann, add(api, 'n_1'));
    await push(ann, remove(api, 'n_1'));
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 14, 'server');
    await server.close();
    restoreFrom(join(dir.path, 'server'), copy);
    server = await cloudServer(dir.path);
    const chen = await comes('Chen');
    // The history that the restore took back may have had her in it.
    expect(await uids(chen)).toEqual(['n_1']);
    await push(ann, add(api, 'n_2'));
    await push(ann, remove(api, 'n_2'));
    expect(await uids(await comes('Dara'))).toEqual(['n_1']);
  });

  it('anyone, on a server that the team moved to: its log came without who came and went', async () => {
    await push(ann, add(api, 'n_1'));
    await push(ann, remove(api, 'n_1'));
    const chen = await comes('Chen');
    expect(await uids(chen)).toEqual([]);
    const copy = join(dir.path, 'copy');
    exportTeam(server.ctx.db, team.slug, copy);
    const db = openDb(copy);
    try {
      expect(pullOf(db, chen.id, {}).records.map((r) => r.uid)).toEqual(['n_1']);
    } finally {
      db.close();
    }
  });

  it('someone whose coming the log does not name', async () => {
    await push(ann, add(api, 'n_1'));
    await push(ann, remove(api, 'n_1'));
    const chen = await comes('Chen');
    server.ctx.db.prepare("DELETE FROM audit WHERE action = 'team.join'").run();
    expect(await uids(chen)).toEqual(['n_1']);
  });
});
