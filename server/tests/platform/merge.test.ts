// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MeResponse, PullResponse, PushResult, TeamProjectInfo } from '@mypi/protocol';
import {
  cloudServer,
  joinByInvite,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// 0.25: a project of your private workspace merges into another of yours (a folder that moved to
// another disk made two). Its records move with their authors and votes; it points there after.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let team: { id: string; slug: string };
const call = <T>(who: Person | string, method: string, path: string, body?: unknown) =>
  v1<T>(server.base, typeof who === 'string' ? who : who.token, method, path, body, 3);
const create = async (who: Person, remote: string, extra: Record<string, unknown> = {}) =>
  (
    await call<TeamProjectInfo>(who, 'POST', 'projects', {
      name: remote.split(/[:/]/).pop(),
      remote,
      ...extra,
    })
  ).body;
const push = async (who: Person | string, ops: Record<string, unknown>[]) =>
  (await call<{ results: PushResult[] }>(who, 'POST', 'push', { ops })).body.results;
const pull = async (who: Person | string) =>
  (await call<PullResponse>(who, 'GET', 'pull?since=')).body;
const follow = (who: Person | string) => call<MeResponse>(who, 'GET', 'me?merged=1');
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  team = (await call<typeof team>(ann, 'POST', 'teams', { name: 'Acme' })).body;
  const link = (await call<{ link: string }>(ann, 'POST', `teams/${team.id}/invites`, {})).body
    .link;
  bob = await joinByInvite(server, link, 'Bob');
  await follow(ann);
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});

describe('merging a private project', () => {
  it('moves every record into the other project, which keeps its id; the old one points there', async () => {
    const old = await create(ann, 'folder:aaaaaaaaaaaaaaaaaaaa');
    const next = await create(ann, 'github.com/ann/smarty');
    expect(
      (
        await push(ann, [
          op(old.id, {
            kind: 'note',
            uid: 'n_old1',
            patch: note('Rewards come from the judge model'),
          }),
          op(old.id, { kind: 'note', uid: 'n_old2', patch: note('Runs need both GPUs') }),
          op(old.id, {
            kind: 'vote',
            uid: `n_old1:${ann.id}`,
            patch: { note: 'n_old1', value: 1 },
          }),
          op(next.id, { kind: 'note', uid: 'n_new1', patch: note('Training uses vLLM') }),
        ])
      ).map((r) => r.ok),
    ).toEqual([true, true, true, true]);
    const before = await pull(ann);
    const merged = await call<TeamProjectInfo>(ann, 'POST', `projects/${old.id}/merge`, {
      into: next.id,
      seen: Math.max(...before.records.filter((r) => r.project === old.id).map((r) => r.seq)),
    });
    expect(merged.status).toBe(200);
    expect(merged.body.id).toBe(next.id);
    const after = await pull(ann);
    const there = after.records.filter((r) => r.project === next.id);
    expect(there.map((r) => r.uid).sort()).toEqual(
      ['n_new1', 'n_old1', `n_old1:${ann.id}`, 'n_old2'].sort(),
    );
    expect(after.records.filter((r) => r.project === old.id)).toEqual([]);
    // Moved records pull again: their seq is newer than anything this computer has seen.
    const top = Math.max(...before.records.map((r) => r.seq));
    expect(there.filter((r) => r.uid.startsWith('n_old')).every((r) => r.seq > top)).toBe(true);
    // A computer that follows merges sees where it went; the plain list leaves it out.
    const mine = (await follow(ann)).body.projects.find((p) => p?.id === old.id);
    expect(mine?.mergedInto).toBe(next.id);
    const plain = (await call<MeResponse>(ann, 'GET', 'me')).body.projects.map((p) => p?.id);
    expect(plain).not.toContain(old.id);
    // A push to the old project is refused as moved; creating its key again is refused.
    const late = await push(ann, [
      op(old.id, { kind: 'note', uid: 'n_late', patch: note('late') }),
    ]);
    expect(late[0]).toMatchObject({ ok: false, code: 'moved' });
    expect(
      (await call(ann, 'POST', 'projects', { name: 'x', remote: 'folder:aaaaaaaaaaaaaaaaaaaa' }))
        .status,
    ).toBe(409);
  });

  it('into a team project: notes that look personal go to your own project, research notes wait for an OK', async () => {
    const mine = await create(ann, 'folder:bbbbbbbbbbbbbbbbbbbb');
    const shared = await create(ann, 'github.com/acme/api', { team: team.id });
    await push(ann, [
      op(mine.id, {
        kind: 'note',
        uid: 'n_p1',
        patch: note('I prefer small pull requests', { type: 'preference' }),
      }),
      op(mine.id, {
        kind: 'note',
        uid: 'n_p2',
        patch: note('The api retries uploads three times'),
      }),
      op(mine.id, {
        kind: 'note',
        uid: 'n_p3',
        patch: note('Batching halves the latency', { source: 'research' }),
      }),
    ]);
    const res = await call(ann, 'POST', `projects/${mine.id}/merge`, { into: shared.id });
    expect(res.status).toBe(200);
    const bobs = (await pull(bob)).records.filter((r) => r.project === shared.id);
    expect(
      bobs
        .filter((r) => !r.deleted)
        .map((r) => r.uid)
        .sort(),
    ).toEqual(['n_p2', 'n_p3']);
    // The personal one never was the team's, so Bob is not even told that it is gone (0.34.2). Ann's
    // other computers have it, and are.
    expect(bobs.find((r) => r.uid === 'n_p1')).toBeUndefined();
    const anns = (await pull(ann)).records.filter((r) => r.project === shared.id);
    expect(anns.find((r) => r.uid === 'n_p1')).toMatchObject({
      deleted: true,
      data: { kept: true },
    });
    expect(bobs.find((r) => r.uid === 'n_p3')!.data.held).toBe(true);
    const own = (await follow(ann)).body.projects.find((p) => p?.remote === 'me:')!;
    const kept = (await pull(ann)).records.filter((r) => r.project === own.id);
    expect(kept.map((r) => r.uid)).toContain('n_p1.me');
  });
});

describe('what is refused', () => {
  it('another person, a team project as the one to merge away, your own project, a stale view', async () => {
    const a = await create(ann, 'folder:cccccccccccccccccccc');
    const b = await create(ann, 'folder:dddddddddddddddddddd');
    // Bob is not a member of Ann's private projects.
    expect((await call(bob, 'POST', `projects/${a.id}/merge`, { into: b.id })).status).toBe(404);
    const shared = await create(ann, 'github.com/acme/web', { team: team.id });
    expect((await call(ann, 'POST', `projects/${shared.id}/merge`, { into: b.id })).status).toBe(
      409,
    );
    const me = (await follow(ann)).body.projects.find((p) => p?.remote === 'me:')!;
    expect((await call(ann, 'POST', `projects/${a.id}/merge`, { into: me.id })).status).toBe(409);
    expect((await call(ann, 'POST', `projects/${a.id}/merge`, { into: a.id })).status).toBe(404);
    await push(ann, [op(a.id, { kind: 'note', uid: 'n_c1', patch: note('A fresh note') })]);
    expect(
      (await call(ann, 'POST', `projects/${a.id}/merge`, { into: b.id, seen: 0 })).status,
    ).toBe(409);
  });

  it('while another computer of yours does not follow merges yet', async () => {
    const laptop = await signInComputer(server.base, ann.cookie, 'the old laptop');
    // The old laptop syncs, but never asks for merged projects (MyPi before 0.25).
    await call(laptop.token, 'GET', 'me');
    const a = await create(ann, 'folder:eeeeeeeeeeeeeeeeeeee');
    const b = await create(ann, 'folder:ffffffffffffffffffff');
    const refused = await call<{ error: string }>(ann, 'POST', `projects/${a.id}/merge`, {
      into: b.id,
    });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('the old laptop');
    await follow(laptop.token);
    expect((await call(ann, 'POST', `projects/${a.id}/merge`, { into: b.id })).status).toBe(200);
  });

  it('a project deleted later takes the projects merged into it along', async () => {
    const a = await create(ann, 'folder:gggggggggggggggggggg');
    const b = await create(ann, 'folder:hhhhhhhhhhhhhhhhhhhh');
    expect((await call(ann, 'POST', `projects/${a.id}/merge`, { into: b.id })).status).toBe(200);
    expect((await call(ann, 'DELETE', `projects/${b.id}`)).status).toBe(200);
    const ids = (await follow(ann)).body.projects.map((p) => p?.id);
    expect(ids).not.toContain(a.id);
    expect(ids).not.toContain(b.id);
  });
});
