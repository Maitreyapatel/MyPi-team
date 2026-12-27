// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { exportTeam, issueToken, openDb } from '@mypi/platform';
import { LIMITS, noteUseProblem, type NoteUseAnswer, type NoteUseCount } from '@mypi/protocol';
import {
  app,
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
import { forgetKeptSums, USE_LIMITS, useOf } from '../../packages/platform/src/note-use.js';
import { tempDir } from '../helpers/tmp.js';

// 0.34 (feature `note-use`, STEP2 R9): how often shared notes reached and helped agents. Each
// computer sends its own totals by uid; a total replaces the one before from that sign-in. The
// server answers with sums over every sign-in, and how often a reviewer said a note again. Nobody
// is shown one computer's or one person's counts.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let eve: Person;
let team: { id: string; slug: string };
/** The team's project, its handbook, Ann's private project and Eve's team's project. */
let api: string;
let handbook: string;
let diary: string;
let evesProject: string;

const push = (who: { token: string }, ops: unknown[]) =>
  v1<{ results: { ok: boolean; error?: string }[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops },
    3,
  );
const count = (uid: string, reached: number, cited: number): NoteUseCount => ({
  uid,
  reached,
  cited,
});
/** A computer sends its counts (a minute apart from its last call: the limit is one a minute). */
const send = (who: { token: string }, ...counts: NoteUseCount[]) => {
  server.ctx.hits.clear();
  return v1<NoteUseAnswer>(server.base, who.token, 'POST', 'notes/use', { counts });
};
const read = (who: { token: string }, project: string) =>
  v1<NoteUseAnswer>(server.base, who.token, 'GET', `projects/${project}/notes/use`);
/** A project's sums as they are read once the minute they are kept is over. */
const sums = (who: { token: string }, project: string) => {
  server.ctx.hits.clear();
  forgetKeptSums(server.ctx.db);
  return read(who, project);
};
const sum = (uid: string, reached: number, cited: number, again = 0) => ({
  uid,
  reached,
  cited,
  again,
});
const tokenOf = (who: Person) =>
  (
    server.ctx.db
      .prepare("SELECT id FROM tokens WHERE user = ? AND kind = 'device' ORDER BY created DESC")
      .get(who.id) as { id: string }
  ).id;
const rows = () => server.ctx.db.prepare('SELECT * FROM note_use ORDER BY uid, token').all();

beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
  team = (
    await v1<{ id: string; slug: string }>(server.base, ann.token, 'POST', 'teams', {
      name: 'Acme',
    })
  ).body;
  const link = (
    await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
  ).body.link;
  bob = await joinByInvite(server, link, 'Bob');
  const create = async (who: Person, name: string, where?: string) =>
    (
      await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        ...(where ? { team: where } : {}),
      })
    ).body.id;
  api = await create(ann, 'api', team.id);
  diary = await create(ann, 'diary');
  handbook = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', `teams/${team.id}/handbook`, {}, 3)
  ).body.id;
  const rule = (text: string) => note(text, { type: 'convention' });
  const pushed = await push(ann, [
    op(api, { kind: 'note', uid: 'n_reset', patch: rule('Reset the database for each test.') }),
    op(api, { kind: 'note', uid: 'n_names', patch: rule('Name each test after the behaviour.') }),
    op(handbook, { kind: 'note', uid: 'n_why', patch: rule('Commit messages say why.') }),
    op(diary, { kind: 'note', uid: 'n_diary', patch: note('Keep a diary of slow tests.') }),
  ]);
  expect(pushed.body.results.every((r) => r.ok)).toBe(true);
  const evesTeam = (
    await v1<{ id: string }>(server.base, eve.token, 'POST', 'teams', { name: 'Eve Corp' })
  ).body;
  evesProject = await create(eve, 'robot', evesTeam.id);
  await push(eve, [
    op(evesProject, { kind: 'note', uid: 'n_eve', patch: rule('Calibrate the arm first.') }),
  ]);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('counts of use for shared notes (note-use)', () => {
  it('is offered always, with no GitHub App', async () => {
    const info = (await (await fetch(`${server.base}/v1/info`)).json()) as { features: string[] };
    expect(info.features).toContain('note-use');
    expect(server.ctx.githubApp).toBeNull();
  });

  it("adds up two people's computers, and answers with sums only", async () => {
    const first = await send(ann, count('n_reset', 3, 1), count('n_names', 2, 0));
    expect(first).toEqual({
      status: 200,
      body: { sums: [sum('n_names', 2, 0), sum('n_reset', 3, 1)] },
    });
    // Bob's computer sends one note; the answer has the sums of the project's other notes too.
    const second = await send(bob, count('n_reset', 5, 2));
    expect(second.body).toEqual({ sums: [sum('n_names', 2, 0), sum('n_reset', 8, 3)] });
    // Every reader gets the same sums, and nothing else: no computer and no person.
    for (const who of [ann, bob]) expect((await sums(who, api)).body).toEqual(second.body);
    for (const s of second.body.sums) expect(Object.keys(s)).toEqual(Object.keys(sum('', 0, 0)));
    expect(JSON.stringify(second.body)).not.toMatch(/"reached":5|"cited":2,|laptop|Bob|Ann/);
    // A computer's next totals replace its last ones: 4 and 5, not 3, 4 and 5.
    expect((await send(ann, count('n_reset', 4, 1))).body.sums).toContainEqual(
      sum('n_reset', 9, 3),
    );
    // The same totals again change nothing.
    expect((await send(ann, count('n_reset', 4, 1))).body.sums).toContainEqual(
      sum('n_reset', 9, 3),
    );
    // A total that went down (a computer that forgot) is taken as it is.
    expect((await send(ann, count('n_reset', 0, 0))).body.sums).toContainEqual(
      sum('n_reset', 5, 2),
    );
    // One row for each sign-in and note.
    expect(rows()).toEqual([
      { token: tokenOf(ann), project: api, uid: 'n_names', reached: 2, cited: 0 },
      ...[
        { token: tokenOf(ann), project: api, uid: 'n_reset', reached: 0, cited: 0 },
        { token: tokenOf(bob), project: api, uid: 'n_reset', reached: 5, cited: 2 },
      ].sort((a, b) => (a.token < b.token ? -1 : 1)),
    ]);
  });

  it("passes over a private note, another team's note and a uid of nothing, without a word", async () => {
    await send(bob, count('n_reset', 5, 2));
    const answer = await send(
      ann,
      count('n_diary', 9, 9),
      count('n_eve', 9, 9),
      count('n_nothing', 9, 9),
      count('n_reset', 1, 0),
    );
    expect(answer).toEqual({ status: 200, body: { sums: [sum('n_reset', 6, 2)] } });
    expect(rows()).toHaveLength(2);
    // Eve is in no project of Ann's team: her counts for its notes are passed over too.
    expect(await send(eve, count('n_reset', 7, 7), count('n_why', 7, 7))).toEqual({
      status: 200,
      body: { sums: [] },
    });
    // Her own team's note of hers counts, apart.
    expect((await send(eve, count('n_eve', 1, 1))).body).toEqual({ sums: [sum('n_eve', 1, 1)] });
    expect((await sums(ann, api)).body).toEqual({ sums: [sum('n_reset', 6, 2)] });
    // Sums are read only by members, and a private project has none.
    expect((await sums(eve, api)).status).toBe(404);
    expect((await sums(ann, diary)).body).toEqual({ sums: [] });
    expect((await sums(ann, evesProject)).status).toBe(404);
  });

  it('refuses what the protocol refuses, in its words, and takes one call a minute', async () => {
    const refused = async (body: unknown) => {
      server.ctx.hits.clear();
      const res = await v1<{ error: { message: string } }>(
        server.base,
        ann.token,
        'POST',
        'notes/use',
        body,
      );
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(res.body.error.message).toBe(noteUseProblem(body));
      return res.body.error.message;
    };
    const many = Array.from({ length: LIMITS.noteUsePerCall + 1 }, (_, i) => count(`n_${i}`, 1, 1));
    expect(await refused({ counts: many })).toBe('Send 1 to 500 counts in one call.');
    expect(await refused({ counts: [count('n_reset', LIMITS.noteUseCount + 1, 0)] })).toBe(
      'Counts are whole numbers from 0 to 1,000,000.',
    );
    await refused({ counts: [] });
    await refused({ counts: [count('n_reset', 1, 1)], also: 1 });
    await refused({ counts: [{ ...count('n_reset', 1, 1), who: 'Ann' }] });
    await refused({ counts: [count('n_reset', 1.5, 1)] });
    await refused({ counts: [count('n_reset', -1, 1)] });
    await refused({ counts: [count('n_reset', 1, 1), count('n_reset', 2, 2)] });
    await refused({ counts: [count('bad uid', 1, 1)] });
    expect(rows()).toEqual([]);
    // The most a call may carry is taken.
    const most = Array.from({ length: LIMITS.noteUsePerCall }, (_, i) =>
      count(i ? `n_${'x'.repeat(190)}${i}` : 'n_reset', LIMITS.noteUseCount, LIMITS.noteUseCount),
    );
    expect((await send(ann, ...most)).body).toEqual({
      sums: [sum('n_reset', LIMITS.noteUseCount, LIMITS.noteUseCount)],
    });
    // A second call within the minute is refused, and keeps nothing. Other calls go on.
    const again = await v1<{ error: { message: string } }>(
      server.base,
      ann.token,
      'POST',
      'notes/use',
      { counts: [count('n_names', 1, 1)] },
    );
    expect(again).toEqual({
      status: 429,
      body: { error: { message: 'Too many requests. Wait a minute.' } },
    });
    expect(rows()).toHaveLength(1);
    expect((await sums(ann, api)).status).toBe(200);
    // Another computer has a minute of its own.
    expect((await v1(server.base, bob.token, 'POST', 'notes/use', { counts: [] })).status).toBe(
      400,
    );
  });

  it('drops a sign-in’s counts when it is signed out, removed or its account deleted; signed in again it counts once', async () => {
    await send(ann, count('n_reset', 3, 1));
    await send(bob, count('n_reset', 5, 2));
    expect((await sums(bob, api)).body).toEqual({ sums: [sum('n_reset', 8, 3)] });
    // Ann signs her laptop out: its counts go.
    expect((await v1(server.base, ann.token, 'POST', 'auth/revoke', {})).status).toBe(200);
    expect((await sums(bob, api)).body).toEqual({ sums: [sum('n_reset', 5, 2)] });
    // She signs it in again: it sends all its totals again, and they count once.
    const laptop = await signInComputer(server.base, ann.cookie, "Ann's laptop");
    await send(laptop, count('n_reset', 3, 1));
    expect((await sums(bob, api)).body).toEqual({ sums: [sum('n_reset', 8, 3)] });
    // She removes that computer on the dashboard: its counts go.
    const removed = await app(server.base, ann.cookie, 'DELETE', `devices/${tokenOf(ann)}`);
    expect(removed.status).toBe(200);
    expect((await sums(bob, api)).body).toEqual({ sums: [sum('n_reset', 5, 2)] });
    // Bob deletes his account: his computer's counts go with it.
    const desktop = await signInComputer(server.base, ann.cookie, "Ann's desktop");
    await send(desktop, count('n_reset', 1, 0));
    expect((await sums(desktop, api)).body).toEqual({ sums: [sum('n_reset', 6, 2)] });
    const deleted = await app(server.base, bob.cookie, 'POST', 'account/delete', {
      confirm: bob.email,
    });
    expect(deleted.status).toBe(200);
    expect((await sums(desktop, api)).body).toEqual({ sums: [sum('n_reset', 1, 0)] });
    expect(rows()).toHaveLength(1);
  });

  it('keeps a project’s sums for a minute, and a sign-in reads them twice a minute at most', async () => {
    // The clock stands still: a minute that turns over mid-test would start each limit again.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    await send(ann, count('n_reset', 3, 1), count('n_names', 1, 0));
    server.ctx.hits.clear();
    // Counts that change behind the server's back do not show while the sums are kept.
    const reached = server.ctx.db.prepare('UPDATE note_use SET reached = ? WHERE uid = ?');
    reached.run(30, 'n_reset');
    reached.run(10, 'n_names');
    expect((await read(ann, api)).body.sums).toEqual([sum('n_names', 1, 0), sum('n_reset', 3, 1)]);
    expect((await read(ann, api)).status).toBe(200);
    // The third read of one project within the minute is refused; no other project's, and no
    // other sign-in's. A computer reads each of its projects once, one after the other.
    expect(await read(ann, api)).toEqual({
      status: 429,
      body: { error: { message: 'Too many requests. Wait a minute.' } },
    });
    expect((await read(ann, handbook)).status).toBe(200);
    expect((await read(bob, api)).status).toBe(200);
    // A computer that sends counts reads its own notes afresh, with the kept sums of the rest.
    expect((await send(bob, count('n_reset', 5, 2))).body.sums).toEqual([
      sum('n_names', 1, 0),
      sum('n_reset', 35, 3),
    ]);
    expect((await read(ann, api)).body.sums).toContainEqual(sum('n_reset', 35, 3));
    // An outsider's tries are told nothing, and count against no one's reads.
    for (let i = 0; i < 3; i++) expect((await read(eve, api)).status).toBe(404);
    // A minute on, everything is added up again.
    clock.mockReturnValue(now + USE_LIMITS.keepMs);
    expect((await read(ann, api)).body.sums).toEqual([
      sum('n_names', 10, 0),
      sum('n_reset', 35, 3),
    ]);
    clock.mockRestore();
  });

  it('keeps the sums of a few projects only, the newest read', async () => {
    const limits = { ...USE_LIMITS };
    Object.assign(USE_LIMITS, { projects: 1 });
    try {
      await send(ann, count('n_reset', 3, 1), count('n_why', 2, 0));
      expect((await sums(ann, api)).body.sums).toEqual([sum('n_reset', 3, 1)]);
      server.ctx.db.prepare('UPDATE note_use SET reached = 9').run();
      // The handbook's take the place of the project's, which are then added up again.
      expect((await read(ann, handbook)).body.sums).toEqual([sum('n_why', 9, 0)]);
      expect((await read(ann, api)).body.sums).toEqual([sum('n_reset', 9, 1)]);
      Object.assign(USE_LIMITS, { projects: 50, sums: 1 });
      server.ctx.db.prepare('UPDATE note_use SET reached = 11').run();
      expect((await read(bob, handbook)).body.sums).toEqual([sum('n_why', 11, 0)]);
      expect((await read(bob, api)).body.sums).toEqual([sum('n_reset', 11, 1)]);
    } finally {
      Object.assign(USE_LIMITS, limits);
    }
  });

  it('adds up only the notes a page asks for, from the index', async () => {
    await send(ann, count('n_reset', 3, 1), count('n_names', 2, 0), count('n_why', 1, 0));
    const { db } = server.ctx;
    expect([...useOf(db, api, ['n_reset', 'n_nothing']).values()]).toEqual([sum('n_reset', 3, 1)]);
    // Another project's note, and none at all, give nothing.
    expect(useOf(db, api, ['n_why']).size).toBe(0);
    expect(useOf(db, api, []).size).toBe(0);
    expect(useOf(db, diary, ['n_diary']).size).toBe(0);
    // A page reads them as they are, whatever is kept for the whole project.
    db.prepare('UPDATE note_use SET reached = 7').run();
    expect(useOf(db, api, ['n_reset']).get('n_reset')).toEqual(sum('n_reset', 7, 1));
    // Both ways of asking are answered from the index alone: no row of the table is read.
    for (const only of ['', "AND uid IN (SELECT value FROM json_each('[]'))"]) {
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT uid, SUM(reached), SUM(cited) FROM note_use WHERE project = ? ${only} GROUP BY uid`,
        )
        .all(api) as { detail: string }[];
      expect(plan.map((step) => step.detail).join('\n')).toContain(
        'USING COVERING INDEX note_use_note',
      );
    }
  });

  it('counts the newest 20 sign-ins of one person for a project', async () => {
    const { db } = server.ctx;
    const computers = Array.from({ length: USE_LIMITS.signIns + 3 }, (_, i) => ({
      token: issueToken(db, bob.id, 'device', `Bob's computer ${i}`).token,
    }));
    await send(ann, count('n_reset', 1, 0));
    await send(bob, count('n_reset', 1, 0), count('n_why', 1, 0));
    for (const computer of computers) await send(computer, count('n_reset', 1, 0));
    // Ann's one and Bob's newest 20. Bob's laptop and his first three computers count no more.
    expect((await sums(ann, api)).body.sums).toEqual([sum('n_reset', USE_LIMITS.signIns + 1, 0)]);
    // An older one that sends again does not come back in.
    await send(computers[0]!, count('n_reset', 500, 0));
    expect((await sums(ann, api)).body.sums).toEqual([sum('n_reset', USE_LIMITS.signIns + 1, 0)]);
    // For another project, the sign-ins that sent counts there are the ones that count.
    expect((await sums(ann, handbook)).body.sums).toEqual([sum('n_why', 1, 0)]);
    // Once newer ones are gone, an older one counts with what it sends from then on.
    db.prepare(
      "DELETE FROM tokens WHERE label IN ('Bob''s computer 21', 'Bob''s computer 22')",
    ).run();
    await send(computers[0]!, count('n_reset', 500, 0));
    expect((await sums(ann, api)).body.sums).toEqual([
      sum('n_reset', USE_LIMITS.signIns - 1 + 500, 0),
    ]);
  });

  it('drops a deleted note’s counts, and its sums with them', async () => {
    await send(ann, count('n_reset', 3, 1), count('n_names', 2, 1));
    const gone = await push(ann, [op(api, { kind: 'note', uid: 'n_names', deleted: true })]);
    expect(gone.body.results[0]).toMatchObject({ ok: true });
    expect((await sums(ann, api)).body).toEqual({ sums: [sum('n_reset', 3, 1)] });
    expect(rows()).toHaveLength(1);
    // A count for it now is passed over.
    expect((await send(ann, count('n_names', 4, 1))).body).toEqual({ sums: [] });
  });

  it('counts a rule said again in its project, a team rule in the handbook', async () => {
    const said = server.ctx.db.prepare(
      'INSERT INTO github_said_again(uid, project, number, at) VALUES (?, ?, ?, ?)',
    );
    said.run('n_reset', api, 7, 1);
    said.run('n_reset', api, 9, 2);
    said.run('n_why', handbook, 7, 1);
    // A row of a note that is not there counts for nothing.
    said.run('n_gone', api, 7, 1);
    expect((await sums(bob, api)).body).toEqual({ sums: [sum('n_reset', 0, 0, 2)] });
    // A team rule's counts and its "said again" sit under the handbook, which every member reads.
    expect((await send(bob, count('n_why', 2, 1))).body).toEqual({
      sums: [sum('n_why', 2, 1, 1)],
    });
    expect((await sums(ann, handbook)).body).toEqual({ sums: [sum('n_why', 2, 1, 1)] });
    expect((await sums(eve, handbook)).status).toBe(404);
  });

  it('gives a team’s download the sums, never a computer’s counts; a moved team counts again', async () => {
    await send(ann, count('n_reset', 3, 1));
    await send(bob, count('n_reset', 5, 2));
    const download = await app<{
      projects: { project: { id: string }; use: unknown[] }[];
    }>(server.base, ann.cookie, 'GET', `teams/${team.id}/export`);
    expect(download.status).toBe(200);
    const use = Object.fromEntries(download.body.projects.map((p) => [p.project.id, p.use]));
    expect(use).toEqual({ [api]: [sum('n_reset', 8, 3)], [handbook]: [] });
    for (const who of [ann, bob]) expect(download.text).not.toContain(tokenOf(who));
    expect(download.text).not.toMatch(/"reached": 5|"reached": 3|laptop/);
    // A person's own download has the same sums.
    const own = await app<{ projects: { project: { id: string }; use: unknown[] }[] }>(
      server.base,
      ann.cookie,
      'GET',
      'account/export',
    );
    expect(own.body.projects.find((p) => p.project.id === api)?.use).toEqual([
      sum('n_reset', 8, 3),
    ]);
    expect(own.body.projects.find((p) => p.project.id === diary)?.use).toEqual([]);
    // The team moved to a server of its own: no sign-in goes, so no computer's counts do. Each
    // computer signs in there and sends all of its totals again.
    const folder = join(dir.path, 'moved');
    exportTeam(server.ctx.db, team.slug, folder);
    const moved = openDb(folder);
    try {
      expect(moved.prepare('SELECT COUNT(*) AS n FROM note_use').get()).toEqual({ n: 0 });
      expect(moved.prepare('SELECT COUNT(*) AS n FROM tokens').get()).toEqual({ n: 0 });
    } finally {
      moved.close();
    }
  });
});
