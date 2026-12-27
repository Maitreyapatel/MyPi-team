// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PushResult, TeamRecord } from '@mypi/protocol';
import { tempDir } from '../helpers/tmp.js';
import { api, invite, joinWithAccount, testServer } from '../helpers/team.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof testServer>>;
let alice: string;
let bob: string;
let project: string;
let n = 0;
const op = (fields: Record<string, unknown>) => ({
  opId: `op-${Date.now()}-${++n}`,
  project,
  ...fields,
});
async function push(token: string, ops: Record<string, unknown>[]) {
  const res = await api<{ results: PushResult[] }>(server.base, token, 'POST', 'push', { ops });
  return res.body.results;
}
async function pull(token: string, since = '') {
  const res = await api<{
    records: TeamRecord[];
    cursors: Record<string, number>;
    removed: string[];
    users: Record<string, string>;
  }>(server.base, token, 'GET', `pull?since=${since}`);
  return res.body;
}
beforeEach(async () => {
  dir = await tempDir();
  server = await testServer(dir.path);
  alice = (
    await joinWithAccount(invite(dir.path, server.base), { name: 'Alice', email: 'a@example.com' })
  ).token;
  const created = await api<{ id: string; role: string }>(server.base, alice, 'POST', 'projects', {
    name: 'api',
    remote: 'github.com/acme/api',
  });
  project = created.body.id;
  expect(created.body.role).toBe('owner');
  const link = await api<{ link: string }>(
    server.base,
    alice,
    'POST',
    `projects/${project}/invites`,
    {},
  );
  bob = (await joinWithAccount(link.body.link, { name: 'Bob', email: 'b@example.com' })).token;
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('team server records', () => {
  it('shares a note with authorship, idempotently, and pulls by cursor', async () => {
    const create = op({
      kind: 'note',
      uid: 'n_1',
      patch: {
        text: 'Run pnpm test before pushing',
        type: 'command',
        status: 'active',
        source: 'session',
      },
    });
    const [first] = await push(alice, [create]);
    const [again] = await push(alice, [create]);
    expect(first!.ok).toBe(true);
    expect(again!.record!.version).toBe(1); // the same op applied once
    const page = await pull(bob);
    expect(page.records).toHaveLength(1);
    expect(page.records[0]).toMatchObject({ uid: 'n_1', author: expect.stringMatching(/^u_/) });
    expect(page.users[page.records[0]!.author]).toBe('Alice');
    const next = await pull(bob, `${project}:${page.cursors[project]}`);
    expect(next.records).toHaveLength(0);
  });

  it('lets teammates mark a note wrong but not rewrite it, and holds research notes for an OK', async () => {
    await push(alice, [
      op({
        kind: 'note',
        uid: 'n_2',
        patch: {
          text: 'Deploy with fly',
          type: 'fact',
          status: 'active',
          source: 'research',
          held: false,
        },
      }),
    ]);
    let [rec] = (await pull(bob)).records;
    expect(rec!.data.held).toBe(true); // research notes always wait
    const [rewrite] = await push(bob, [
      op({ kind: 'note', uid: 'n_2', patch: { text: 'Deploy with k8s' } }),
    ]);
    expect(rewrite!.error).toContain("Only the author can change a note's text");
    const [selfOk] = await push(alice, [op({ kind: 'note', uid: 'n_2', patch: { held: false } })]);
    expect(selfOk!.error).toContain("can't OK it yourself");
    const [ok] = await push(bob, [op({ kind: 'note', uid: 'n_2', patch: { held: false } })]);
    expect(ok!.ok).toBe(true);
    const [wrong] = await push(bob, [
      op({ kind: 'note', uid: 'n_2', patch: { status: 'retired' } }),
    ]);
    expect(wrong!.record!.data).toMatchObject({ status: 'retired', held: false });
    [rec] = (await pull(alice)).records.filter((r) => r.uid === 'n_2');
    expect(rec!.updatedBy).not.toBe(rec!.author);
  });

  it('blocks secrets and unknown fields on the server too', async () => {
    const [secret] = await push(alice, [
      op({
        kind: 'note',
        uid: 'n_3',
        patch: {
          text: `token ${['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_')}`,
          type: 'fact',
        },
      }),
    ]);
    expect(secret!.error).toContain('Not shared: it seems to contain an API key');
    const [extra] = await push(alice, [
      op({ kind: 'note', uid: 'n_4', patch: { text: 'x', quote: 'from my chat' } }),
    ]);
    expect(extra!.error).toContain('no field "quote"');
    const [vote] = await push(bob, [
      op({ kind: 'vote', uid: 'n_1:someone-else', patch: { note: 'n_1', value: 1 } }),
    ]);
    expect(vote!.error).toContain('vote id');
  });

  it('takes a run whose branch, read whole, looks random (0.32.1)', async () => {
    // An Investigate run's branch scored above the randomness bar as one token, so its record
    // was refused nine times in ten. A branch is judged a folder name at a time now.
    const me = (await api<{ user: { id: string } }>(server.base, alice, 'GET', 'me')).body.user.id;
    const [run] = await push(alice, [
      op({
        kind: 'run',
        uid: `${me}:r_why`,
        patch: {
          name: 'speed-why-467b705',
          state: 'done',
          branch: 'mypi/research/speed-why-467b705-ad0811',
        },
      }),
    ]);
    expect(run!.ok).toBe(true);
  });

  it('keeps both values when two people replace a note at once', async () => {
    await push(alice, [
      op({
        kind: 'note',
        uid: 'n_5',
        patch: { text: 'Use yarn', type: 'convention', status: 'active', supersededBy: null },
      }),
    ]);
    await push(alice, [
      op({
        kind: 'note',
        uid: 'n_5',
        patch: { status: 'superseded', supersededBy: 'n_6' },
        before: { status: 'active', supersededBy: null },
      }),
    ]);
    const [late] = await push(bob, [
      op({
        kind: 'note',
        uid: 'n_5',
        patch: { status: 'superseded', supersededBy: 'n_7' },
        before: { status: 'active', supersededBy: null },
      }),
    ]);
    expect(late!.record!.data.supersededBy).toBe('n_6');
    expect(late!.record!.data.conflict).toMatchObject({ field: 'supersededBy', value: 'n_7' });
  });

  it('removes a member: their pull reports the project gone and their notes can go too', async () => {
    await push(bob, [
      op({ kind: 'note', uid: 'n_8', patch: { text: 'Bob note', type: 'fact', status: 'active' } }),
    ]);
    const me = await api<{ user: { id: string } }>(server.base, bob, 'GET', 'me');
    const notMine = await api(
      server.base,
      bob,
      'DELETE',
      `projects/${project}/members/${(await api<{ user: { id: string } }>(server.base, alice, 'GET', 'me')).body.user.id}`,
      {},
    );
    expect(notMine.status).toBe(403);
    const removed = await api<{ deleted: number }>(
      server.base,
      alice,
      'DELETE',
      `projects/${project}/members/${me.body.user.id}`,
      { notes: 'delete' },
    );
    expect(removed.body.deleted).toBe(1);
    const page = await pull(bob, `${project}:0`);
    expect(page.removed).toEqual([project]);
    expect(page.records).toHaveLength(0);
    const left = (await pull(alice)).records.find((r) => r.uid === 'n_8');
    expect(left!.deleted).toBe(true);
    const [after] = await push(bob, [
      op({ kind: 'note', uid: 'n_9', patch: { text: 'x', type: 'fact' } }),
    ]);
    expect(after!.error).toContain('not a member');
  });
});
