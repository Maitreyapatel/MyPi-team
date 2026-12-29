// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PullResponse, PushResult } from '@mypi/protocol';
import { createTeam, joinTeam } from '@mypi/platform';
import { leaveTeam } from '../../packages/platform/src/teams.js';
import { forgetAccount } from '../../packages/platform/src/accounts.js';
import { restoreFrom, transaction } from '../../packages/platform/src/db.js';
import { takeBackAlong } from '../../packages/platform/src/records.js';
import { cloudServer, note, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Ann shares a project with her team. The list she says yes to (`mypi team share`) has the notes that are in use. The
// words she had corrected, and what she had marked wrong, went along unseen until 0.35.7. The server holds them back
// for every MyPi, since an older one sends the project as it is.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let ben: Person;
let team: string;
const call = <T>(who: Person, method: string, path: string, body?: object) =>
  v1<T>(server.base, who.token, method, path, body, 3);
const create = async (remote: string, into?: string) =>
  (
    await call<{ id: string }>(ann, 'POST', 'projects', {
      name: 'api',
      remote,
      ...(into ? { team: into } : {}),
    })
  ).body.id;
const push = async (who: Person, ...ops: object[]) => {
  const { results } = (await call<{ results: PushResult[] }>(who, 'POST', 'push', { ops })).body;
  expect(results.filter((r) => !r.ok)).toEqual([]);
};
const say = (project: string, uid: string, more: object) =>
  op(project, { kind: 'note', uid, patch: { ...note('x'), ...more } });
/** Notes in use, and what was in the way: old words, a wrong one, a vote and a comment on it. */
async function fill(project: string) {
  await push(
    ann,
    say(project, 'n1', { text: 'QUARTZ is a mess, and Ben wrote it' }),
    say(project, 'n2', { text: 'The parser needs work' }),
    say(project, 'n3', { text: 'QUARTZ was never right' }),
    say(project, 'n4', { text: 'Staging runs on port 4310', status: 'pinned' }),
    op(project, { kind: 'comment', uid: 'c1', patch: { on: 'note:n3', text: 'QUARTZ, really?' } }),
    op(project, { kind: 'comment', uid: 'c2', patch: { on: 'note:n4', text: 'Since May' } }),
  );
  await push(
    ann,
    op(project, { kind: 'note', uid: 'n1', patch: { status: 'superseded', supersededBy: 'n2' } }),
    op(project, { kind: 'note', uid: 'n3', patch: { status: 'retired' } }),
  );
}
const pulled = async (who: Person) => (await call<PullResponse>(who, 'GET', 'pull')).body.records;
const words = async (who: Person) =>
  (await pulled(who))
    .filter((r) => !r.deleted && ['note', 'comment'].includes(r.kind))
    .map((r) => String(r.data.text))
    .sort();
const IN_USE = ['Since May', 'Staging runs on port 4310', 'The parser needs work'];
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  [ann, ben] = [await signUp(server, 'Ann'), await signUp(server, 'Ben')];
  team = String(createTeam(server.ctx.db, ann.id, 'Acme').id);
  joinTeam(server.ctx.db, team, ben.id);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

it('a project that moves into a team leaves behind what is out of use', async () => {
  const project = await create('github.com/acme/api');
  await fill(project);
  expect((await call(ann, 'POST', `projects/${project}/move`, { team })).status).toBe(200);
  expect(await words(ben)).toEqual(IN_USE);
  expect(JSON.stringify(await pulled(ben))).not.toContain('QUARTZ');
  // Her own computers hear that it is gone from there. Nothing says that she keeps it, which would take more along.
  const gone = (await pulled(ann)).filter((r) => r.deleted);
  expect(gone.map((r) => [r.uid, r.data])).toEqual([
    ['n1', {}],
    ['n3', {}],
    ['c1', {}],
  ]);
});

/** What a computer of hers reads of a note, in this order. */
const reads = (records: PullResponse['records'], uid: string) =>
  records
    .filter((r) => r.kind === 'note' && r.uid === uid)
    .map((r) => (r.deleted ? `v${r.version} gone` : `v${r.version} ${String(r.data.status)}`));
const from = async (who: Person, since: string) =>
  (await call<PullResponse>(who, 'GET', `pull?since=${since}`)).body;

it('her other computer, which was closed as she tidied up and shared, hears what she did before it hears that it is gone', async () => {
  const project = await create('github.com/acme/api');
  await push(ann, say(project, 'n1', { text: 'QUARTZ is a mess' }));
  const asleep = (await from(ann, '')).cursors[project]!;
  await push(ann, say(project, 'n2', { text: 'The parser needs work' }));
  await push(
    ann,
    op(project, { kind: 'note', uid: 'n1', patch: { status: 'superseded', supersededBy: 'n2' } }),
  );
  await call(ann, 'POST', `projects/${project}/move`, { team });
  const woke = await from(ann, `${project}:${asleep}`);
  expect(reads(woke.records, 'n1')).toEqual(['v2 superseded', 'v3 gone']);
  expect(woke.records.find((r) => r.uid === 'n1')!.data).toMatchObject({
    text: 'QUARTZ is a mess',
    supersededBy: 'n2',
  });
  // Once it has read that, nothing of it comes again. A teammate hears nothing of it.
  expect((await from(ann, `${project}:${woke.cursors[project]}`)).records).toEqual([]);
  expect(JSON.stringify(await pulled(ben))).not.toMatch(/QUARTZ|"n1"/);
  // It is hers: it is in her own download, and in no other.
  const all = (sql: string) => server.ctx.db.prepare(sql).all() as Record<string, unknown>[];
  expect(all('SELECT uid, user FROM left_behind')).toEqual([{ uid: 'n1', user: ann.id }]);
  // She shares it after all: what it said then is of no use to anyone.
  await push(ann, say(project, 'n1', { text: 'The parser is slow' }));
  expect(all('SELECT uid FROM left_behind')).toEqual([]);
  expect(reads(await pulled(ann), 'n1')).toEqual(['v4 active']);
});

it('and so when it merges into a project of the team, which that computer has not seen yet', async () => {
  const into = await create('github.com/acme/api', team);
  const private_ = await create(`gitroot:${'a'.repeat(40)}`);
  await fill(private_);
  await call(ann, 'GET', 'me?merged=1');
  await call(ann, 'POST', `projects/${private_}/merge`, { into });
  expect(reads(await pulled(ann), 'n1')).toEqual(['v2 superseded', 'v3 gone']);
  expect(reads(await pulled(ann), 'n3')).toEqual(['v2 retired', 'v3 gone']);
  expect(JSON.stringify(await pulled(ben))).not.toContain('QUARTZ');
});

it('a note that the team has already is not taken away by a private copy that stayed behind', async () => {
  const into = await create('github.com/acme/api', team);
  const private_ = await create(`gitroot:${'a'.repeat(40)}`);
  await push(ann, say(into, 'n1', { text: 'The parser reads YAML' }));
  await push(ann, say(private_, 'n1', { text: 'The parser reads YAML' }));
  await push(ann, op(private_, { kind: 'note', uid: 'n1', patch: { status: 'retired' } }));
  await call(ann, 'GET', 'me?merged=1');
  await call(ann, 'POST', `projects/${private_}/merge`, { into });
  expect(reads(await pulled(ben), 'n1')).toEqual(['v1 active']);
  expect(server.ctx.db.prepare('SELECT count(*) AS n FROM left_behind').get()).toEqual({ n: 0 });
});

it('what stayed behind goes after 30 days, with its project, and with the account', async () => {
  const { db } = server.ctx;
  const left = () => (db.prepare('SELECT count(*) AS n FROM left_behind').get() as { n: number }).n;
  const shared = async (name: string) => {
    const project = await create(`github.com/acme/${name}`);
    await push(ann, say(project, `n_${name}`, { text: 'QUARTZ is a mess' }));
    await push(ann, op(project, { kind: 'note', uid: `n_${name}`, patch: { status: 'retired' } }));
    expect((await call(ann, 'POST', `projects/${project}/move`, { team })).status).toBe(200);
    return project;
  };
  await shared('one');
  expect(left()).toBe(1);
  db.prepare('UPDATE left_behind SET at = at - ?').run(31 * 86_400_000);
  const two = await shared('two');
  // The next call that changes anything drops what is past its time.
  await push(ben, op(two, { kind: 'note', uid: 'b1', patch: note('Deploys go out on Friday') }));
  expect(left()).toBe(1);
  expect((await call(ann, 'DELETE', `projects/${two}`)).status).toBe(200);
  expect(left()).toBe(0);
  // Forgotten on her own computer, after it stayed behind: at once.
  const four = await shared('four');
  expect(left()).toBe(1);
  await push(ann, op(four, { kind: 'note', uid: 'n_four', deleted: true }));
  expect(left()).toBe(0);
  expect(reads(await pulled(ann), 'n_four')).toEqual(['v3 gone']);
  await shared('three');
  expect(left()).toBe(1);
  forgetAccount(db, ann.id);
  expect(left()).toBe(0);
});

describe('what stayed behind', () => {
  let project: string;
  const left = () => server.ctx.db.prepare('SELECT uid, data FROM left_behind').all();
  beforeEach(async () => {
    project = await create('github.com/acme/api');
    await push(ann, say(project, 'n1', { text: 'QUARTZ is a mess' }));
    await push(ann, op(project, { kind: 'note', uid: 'n1', patch: { status: 'retired' } }));
    await call(ann, 'POST', `projects/${project}/move`, { team });
    expect(left()).toHaveLength(1);
  });

  it.each(['she leaves the project', 'an owner takes her out of it'])(
    'goes when %s',
    async (how) => {
      server.ctx.db.prepare("UPDATE members SET role = 'owner' WHERE user = ?").run(ben.id);
      const who = how.startsWith('she') ? ann : ben;
      const gone = await call(who, 'DELETE', `projects/${project}/members/${ann.id}`, {});
      expect(gone.status).toBe(200);
      expect(left()).toEqual([]);
    },
  );

  it('goes when she leaves the team', () => {
    server.ctx.db.prepare("UPDATE team_members SET role = 'owner' WHERE user = ?").run(ben.id);
    leaveTeam(server.ctx.db, team, ann.id, ann.id);
    expect(left()).toEqual([]);
  });

  it('is not sent after 30 days, though nobody has written anything since, and goes at the next start', async () => {
    server.ctx.db.prepare('UPDATE left_behind SET at = at - ?').run(31 * 86_400_000);
    expect(reads(await pulled(ann), 'n1')).toEqual(['v3 gone']);
    await server.close();
    server = await cloudServer(dir.path);
    expect(left()).toEqual([]);
  });

  it('does not come back with a copy: her computers know more of the note by then', async () => {
    const [data, copy] = [join(dir.path, 'server'), join(dir.path, 'copy.sqlite')];
    server.ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    copyFileSync(join(data, 'server.sqlite'), copy);
    await push(ann, op(project, { kind: 'note', uid: 'n1', deleted: true }));
    expect(left()).toEqual([]);
    await server.close();
    restoreFrom(data, copy);
    server = await cloudServer(dir.path);
    expect(left()).toEqual([]);
    expect(reads(await pulled(ann), 'n1')).toEqual(['v3 gone']);
  });
});

it('so does one that is merged into a project of the team', async () => {
  const into = await create('github.com/acme/api', team);
  const from = await create(`gitroot:${'a'.repeat(40)}`);
  await fill(from);
  // The computer follows merges, as every MyPi since 0.25.
  await call(ann, 'GET', 'me?merged=1');
  expect((await call(ann, 'POST', `projects/${from}/merge`, { into })).status).toBe(200);
  expect(await words(ben)).toEqual(IN_USE);
  expect(JSON.stringify(await pulled(ben))).not.toContain('QUARTZ');
});

it('and between her own projects all of it comes along', async () => {
  const into = await create('github.com/acme/api');
  const from = await create(`gitroot:${'a'.repeat(40)}`);
  await fill(from);
  await call(ann, 'GET', 'me?merged=1');
  expect((await call(ann, 'POST', `projects/${from}/merge`, { into })).status).toBe(200);
  expect((await words(ann)).filter((text) => text.includes('QUARTZ'))).toHaveLength(3);
});

/** As a server from before 0.35.7 moved it: the team changed, and nothing was looked at. */
function movedBefore(project: string) {
  const { db } = server.ctx;
  db.prepare('UPDATE projects SET team = ? WHERE id = ?').run(team, project);
  db.prepare(
    "INSERT INTO members(project, user, role, joined, via) VALUES (?, ?, 'member', 1, 'team')",
  ).run(project, ben.id);
  db.prepare("INSERT INTO audit(at, actor, project, action) VALUES (?, ?, ?, 'project.move')").run(
    Date.now(),
    ann.id,
    project,
  );
}

it('what went along before 0.35.7 is taken back at the next start, and nothing else', async () => {
  const project = await create('github.com/acme/api');
  await fill(project);
  movedBefore(project);
  expect(JSON.stringify(await pulled(ben))).toContain('QUARTZ');
  await new Promise((r) => setTimeout(r, 5));
  // Since then she corrected a note that the team has, and Ben wrote one that he marked wrong: that is theirs.
  await push(ann, say(project, 'n5', { text: 'Staging runs on port 4311' }));
  await push(
    ann,
    op(project, { kind: 'note', uid: 'n4', patch: { status: 'superseded', supersededBy: 'n5' } }),
  );
  await push(ben, say(project, 'n6', { text: 'Deploys go out on Friday' }));
  await push(ben, op(project, { kind: 'note', uid: 'n6', patch: { status: 'retired' } }));
  // The first start of this version on data from before it.
  server.ctx.db.exec("DELETE FROM meta WHERE key = 'took_back'");
  await server.close();
  server = await cloudServer(dir.path);
  expect(await words(ben)).toEqual(
    [...IN_USE, 'Staging runs on port 4311', 'Deploys go out on Friday'].sort(),
  );
  expect(JSON.stringify((await pulled(ben)).filter((r) => !r.deleted))).not.toContain('QUARTZ');
  // Her computers hear what it said last, and then that it is gone.
  expect(reads(await pulled(ann), 'n3')).toEqual(['v2 retired', 'v3 gone']);
  // Another start finds nothing more to do.
  const seq = () =>
    (server.ctx.db.prepare('SELECT max(seq) AS n FROM audit').get() as { n: number }).n;
  const before = seq();
  await server.close();
  server = await cloudServer(dir.path);
  expect(seq()).toBe(before);
  // Went back to the release before for a while, and a project came to the team then: the next start sees to that.
  const later = await create('github.com/acme/web');
  await push(ann, say(later, 'n7', { text: 'QUARTZ is a mess' }));
  await push(ann, op(later, { kind: 'note', uid: 'n7', patch: { status: 'retired' } }));
  movedBefore(later);
  expect(reads(await pulled(ben), 'n7')).toEqual(['v2 retired']);
  await server.close();
  server = await cloudServer(dir.path);
  expect(reads(await pulled(ben), 'n7')).toEqual(['v3 gone']);
});

it('what a teammate said about such a note stays theirs', async () => {
  const project = await create('github.com/acme/api');
  await push(ann, say(project, 'n1', { text: 'QUARTZ is old' }));
  await push(ann, op(project, { kind: 'note', uid: 'n1', patch: { status: 'retired' } }));
  movedBefore(project);
  const says = { on: 'note:n1', text: 'I still see this on staging' };
  await push(ben, op(project, { kind: 'comment', uid: 'c1', patch: says }));
  await push(ann, op(project, { kind: 'comment', uid: 'c2', patch: says }));
  server.ctx.db.exec("DELETE FROM meta WHERE key = 'took_back'");
  await server.close();
  server = await cloudServer(dir.path);
  const now = await pulled(ben);
  expect(now.filter((r) => r.kind === 'comment').map((r) => [r.uid, r.deleted])).toEqual([
    ['c1', false],
    ['c2', true],
  ]);
  expect(reads(now, 'n1')).toEqual(['v3 gone']);
});

it('and one that merged into the team’s project before, unless it was replaced there since', async () => {
  const into = await create('github.com/acme/api', team);
  const { db } = server.ctx;
  // As a server from before did it: each record got a line of its own in the log, and its number.
  for (const uid of ['n1', 'n2']) await push(ann, say(into, uid, { text: 'QUARTZ is old' }));
  const line = db.prepare(
    "INSERT INTO audit(at, actor, project, action, target) VALUES (?, ?, ?, 'note.merge', ?)",
  );
  const set = db.prepare(
    "UPDATE records SET seq = ?, data = json_set(data, '$.status', ?) WHERE uid = ?",
  );
  set.run(Number(line.run(Date.now(), ann.id, into, 'n1').lastInsertRowid), 'retired', 'n1');
  set.run(Number(line.run(Date.now(), ann.id, into, 'n2').lastInsertRowid), 'active', 'n2');
  // Within the same second.
  await push(ann, op(into, { kind: 'note', uid: 'n2', patch: { status: 'retired' } }));
  db.exec("DELETE FROM meta WHERE key = 'took_back'");
  await server.close();
  server = await cloudServer(dir.path);
  expect(reads(await pulled(ben), 'n1')).toEqual(['v2 gone']);
  expect(reads(await pulled(ben), 'n2')).toEqual(['v2 retired']);
});

it('a start with a long log is quick, the first one too', async () => {
  const { db } = server.ctx;
  const project = 'p_big0000001';
  const NOTES = 5000;
  db.exec('BEGIN');
  db.prepare(
    "INSERT INTO projects(id, name, remote, team, created, created_by) VALUES (?, 'api', 'github.com/acme/big', ?, 1, ?)",
  ).run(project, team, ann.id);
  const log = db.prepare(
    'INSERT INTO audit(at, actor, project, action, target) VALUES (?, ?, ?, ?, ?)',
  );
  const record = db.prepare(
    `INSERT INTO records(kind, uid, project, author, updated_by, version, data, seq, created, updated)
     VALUES ('note', ?, ?, ?, ?, 1, ?, ?, 1, 1)`,
  );
  for (let i = 0; i < 40_000; i++)
    log.run(1, ann.id, project, i === 20_000 ? 'project.move' : 'note.update', `n_${i % NOTES}`);
  const { top } = db.prepare('SELECT max(seq) AS top FROM audit').get() as { top: number };
  for (let i = 0; i < NOTES; i++)
    record.run(
      `n_${i}`,
      project,
      ann.id,
      ann.id,
      JSON.stringify({ text: `Part ${i}`, type: 'fact', status: i % 3 ? 'active' : 'superseded' }),
      // Two thirds of them were changed since it moved.
      top - 40_000 + (i % 2 ? 100 + i : 30_000 + i),
    );
  db.exec("DELETE FROM meta WHERE key = 'took_back'");
  db.exec('COMMIT');
  const before = performance.now();
  // In one transaction, as at a start.
  expect(transaction(db, () => takeBackAlong(db))).toBe(833);
  const took = performance.now() - before;
  // It took 13 seconds as it asked the log about each note.
  console.log(`took ${Math.round(took)} ms`);
  expect(took).toBeLessThan(2000);
  expect(takeBackAlong(db)).toBe(0);
}, 45_000);
