// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, serverCli } from '@mypi/platform';
import {
  evidenceProblem,
  type EvidenceV2,
  type PullResponse,
  type PushResult,
} from '@mypi/protocol';
import {
  app,
  cloudServer,
  joinByInvite,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// A deleted account's name leaves the evidence in research results (0.34), as it leaves the cards
// (evidence-post.test.ts): in its teams' projects and its own results anywhere, and on teammates'
// computers, which pull the changed records again. What the server keeps of old pushes has no names.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let eve: Person;
let team: string;
/** The team's project, one more that Bob is only a guest of, and Eve's own. */
let api: string;
let guest: string;
let eves: string;

const push = async (who: { token: string }, ops: unknown[]) => {
  const { body } = await v1<{ results: PushResult[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops },
    3,
  );
  expect(body.results.filter((result) => !result.ok)).toEqual([]);
  return body.results;
};
/** What a computer pulls of one project after a number. */
const pull = async (who: { token: string }, project: string, since: number) => {
  const path = `pull?since=${project}:${since}`;
  const { body } = await v1<PullResponse>(server.base, who.token, 'GET', path, undefined, 3);
  return { ...body, records: body.records.filter((r) => r.project === project) };
};
/** A run's evidence that names Bob everywhere a record can name a person. */
const evidence = (person: string): EvidenceV2 => ({
  v: 2,
  source: 'run',
  ref: 'parser-speed',
  goal: 'Make the parser faster for Bob the builder',
  repo: 'github.com/acme/api',
  branch: null,
  base: null,
  covers: { commit: null, files: [], total: 0 },
  checks: [],
  measure: null,
  tried: [],
  attempts: 0,
  kept: 0,
  opinion: null,
  relied: {
    shared: [
      { text: 'The parser keeps a cache', author: 'Bob', at: 1 },
      { text: 'Benchmarks run warm', author: 'Ann', at: 1 },
    ],
    private: 0,
    shown: 2,
  },
  repeats: [{ by: 'Bob', at: 1, base: null, head: null, noise: null, verdict: 'passed' }],
  gaps: [],
  who: { person, agent: 'pi', model: null },
  made: 1,
  client: '0.34.0',
  rules: [
    { n: 1, uid: 'r1', first: 'Say why', author: 'Bob', paths: ['src/'], had: true },
    { n: 2, uid: 'r2', first: 'Keep it small', author: 'Ann', paths: ['src/'], had: true },
  ],
  knows: [
    { name: 'Ann', why: 'wrote 2 rules for src/' },
    { name: 'Bob', why: 'wrote 1 rule for src/' },
  ],
});
/** The notes that evidence names, in a project: a team reads only of those it has (0.34.2). */
const notes = (project: string) => [
  op(project, { kind: 'note', uid: `${project}-n1`, patch: note('The parser keeps a cache') }),
  op(project, { kind: 'note', uid: `${project}-n2`, patch: note('Benchmarks run warm') }),
  op(project, { kind: 'note', uid: 'r1', patch: note('Say why', { type: 'convention' }) }),
  op(project, { kind: 'note', uid: 'r2', patch: note('Keep it small', { type: 'convention' }) }),
];
const run = (who: Person, project: string, name: string, record: EvidenceV2 | null) =>
  op(project, {
    kind: 'run',
    uid: `${who.id}:${name}`,
    patch: { name, state: 'done', ...(record ? { evidence: record } : {}) },
  });
/** The rows whose text holds the name as a JSON value, by table: what a copy would give away. */
const named = (db = server.ctx.db) =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'notes_fts%'")
      .all() as { name: string }[]
  )
    .filter(({ name }) =>
      /\\?"Bob\\?"/.test(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())),
    )
    .map(({ name }) => name);

beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
  team = (await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' })).body
    .id;
  const { link } = (
    await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team}/invites`, {})
  ).body;
  bob = await joinByInvite(server, link, 'Bob');
  const create = async (who: Person, name: string, where?: string) =>
    (
      await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        ...(where ? { team: where } : {}),
      })
    ).body.id;
  api = await create(ann, 'api', team);
  eves = await create(eve, 'robot');
  // Eve's team has a project Bob is invited to alone: he is no member of the team.
  const other = (
    await v1<{ id: string }>(server.base, eve.token, 'POST', 'teams', { name: 'Eve Corp' })
  ).body.id;
  guest = await create(eve, 'arm', other);
  server.ctx.db
    .prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)")
    .run(guest, bob.id);
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});

describe('a deleted account’s name in research results', () => {
  it('leaves the evidence, and teammates’ computers get the results again', async () => {
    await push(ann, notes(api));
    await push(eve, notes(guest));
    const [annsPush] = await push(ann, [run(ann, api, 'speed', evidence('Ann'))]);
    await push(ann, [run(ann, api, 'plain', null)]);
    await push(bob, [run(bob, api, 'bobs', evidence('Bob'))]);
    await push(eve, [run(eve, guest, 'guest', evidence('Eve'))]);
    // Eve's own project names a Bob too: another one, for all the server knows.
    await push(eve, [run(eve, eves, 'own', evidence('Eve'))]);
    const before = await pull(ann, api, 0);
    const cursor = before.cursors[api]!;
    const live: string[] = [];
    server.ctx.live.send = (project, event) => void live.push(`${event} ${project}`);

    const gone = await app(server.base, bob.cookie, 'POST', 'account/delete', {
      confirm: bob.email,
    });
    expect(gone.status).toBe(200);

    // Ann's computer hears of it, and pulls the two results that changed: not the third.
    expect(live).toEqual(expect.arrayContaining([`nudge ${api}`, `nudge ${guest}`]));
    const after = await pull(ann, api, cursor);
    const byName = new Map(after.records.map((r) => [String(r.data.name), r]));
    expect([...byName.keys()].sort()).toEqual(['bobs', 'speed']);
    // The same answer tells it what Bob is called now, whatever it kept beside his notes.
    expect(after.users[bob.id]).toBe('Former member');
    const speed = byName.get('speed')!;
    const old = before.records.find((r) => r.data.name === 'speed')!;
    expect(speed).toMatchObject({ version: old.version + 1, author: ann.id, updated: old.updated });
    const record = speed.data.evidence as EvidenceV2;
    expect(evidenceProblem(record)).toBeNull();
    expect(record.who.person).toBe('Ann');
    expect(record.relied.shared.map((n) => n.author)).toEqual(['Former member', 'Ann']);
    expect(record.repeats.map((r) => r.by)).toEqual(['Former member']);
    expect(record.rules.map((r) => r.author)).toEqual(['Former member', 'Ann']);
    expect(record.knows.map((k) => k.name)).toEqual(['Ann']);
    // Nothing else of the result changed: a run's own words stay as its author wrote them.
    expect(record.goal).toBe('Make the parser faster for Bob the builder');
    expect({ ...speed.data, evidence: 0 }).toEqual({ ...old.data, evidence: 0 });
    // Bob's own result stays with the team, by "Former member".
    const bobs = byName.get('bobs')!.data.evidence as EvidenceV2;
    expect(bobs.who.person).toBe('Former member');
    // The project he was a guest of too.
    const [guests] = (await pull(eve, guest, 0)).records;
    expect(JSON.stringify(guests)).not.toMatch(/"Bob"/);
    // Eve's private project is none of his: it stays as she wrote it.
    const [own] = (await pull(eve, eves, 0)).records;
    expect((own!.data.evidence as EvidenceV2).repeats.map((r) => r.by)).toEqual(['Bob']);
    server.ctx.db.prepare('DELETE FROM records WHERE project = ?').run(eves);
    // Nowhere else in the database. The activity log says a result changed, and names nobody.
    expect(named()).toEqual([]);
    expect(
      server.ctx.db
        .prepare(
          "SELECT actor, target FROM audit WHERE action = 'run.update' AND project = ? ORDER BY target",
        )
        .all(api),
    ).toEqual(
      [`${ann.id}:speed`, `${bob.id}:bobs`].sort().map((target) => ({ actor: null, target })),
    );
    // Ann's computer sending that push again gets the result as it is now, without the name.
    const [again] = await push(ann, [
      { ...run(ann, api, 'speed', evidence('Ann')), opId: annsPush!.opId },
    ]);
    expect(again!.record!.version).toBe(speed.version);
    expect((again!.record!.data.evidence as EvidenceV2).rules[0]!.author).toBe('Former member');
    // Ann can still change her result: the next version follows.
    const [next] = await push(ann, [
      op(api, { kind: 'run', uid: `${ann.id}:speed`, patch: { verdict: 'Faster.' } }),
    ]);
    expect(next!.record!.version).toBe(speed.version + 1);
  });

  it('`users delete` does the same from the command line', async () => {
    await push(ann, [run(ann, api, 'speed', evidence('Ann'))]);
    await push(bob, [
      run(bob, api, 'bobs', evidence('Bob')),
      op(api, { kind: 'note', uid: 'n1', patch: note('Benchmarks run warm.') }),
    ]);
    await server.close();
    const live = join(dir.path, 'server');
    await serverCli(['users', 'delete', bob.email, '--dir', live], { program: 'mypi-cloud' });
    const db = openDb(live);
    try {
      // In no record and no kept answer (the activity log of this command is not looked at here).
      expect(named(db).filter((table) => table !== 'audit')).toEqual([]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM applied WHERE user = ?').get(bob.id)).toEqual({
        n: 0,
      });
      expect(
        db.prepare("SELECT uid, version FROM records WHERE kind = 'run' ORDER BY uid").all(),
      ).toEqual([`${ann.id}:speed`, `${bob.id}:bobs`].sort().map((uid) => ({ uid, version: 2 })));
    } finally {
      db.close();
    }
  });
});
