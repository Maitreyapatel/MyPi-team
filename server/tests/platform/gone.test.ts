// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// "What you delete is gone from this server at once." The privacy page says it (legal.ts), and copies
// aside it has to hold for every table: each thing here is written with words of its own, deleted the way a
// person does, and then looked for in the whole database.
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PullResponse, PushResult } from '@mypi/protocol';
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
import { acme } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let fay: Person;
let project: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  fay = await signUp(server, 'Fay');
  project = await create(fay, 'api');
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

const create = async (who: Person, name: string, team?: string) =>
  (
    await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
      name,
      remote: `github.com/acme/${name}`,
      ...(team ? { team } : {}),
    })
  ).body.id;
const push = async (who: { token: string }, ...ops: object[]) => {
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
/**
 * The tables that hold these words, wherever in a row. The search's own index is asked as a search asks:
 * its tables hold it in a form of their own.
 */
function holding(words: string, db = server.ctx.db): string[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'notes_fts%'")
    .all() as { name: string }[];
  const found = tables
    .map(({ name }) => name)
    .filter((name) =>
      JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())
        .toLowerCase()
        .includes(words.toLowerCase()),
    );
  const hits = db.prepare('SELECT COUNT(*) AS n FROM notes_fts WHERE notes_fts MATCH ?');
  if (Number((hits.get(`"${words}"`) as { n: number }).n)) found.push('notes_fts');
  return found.sort();
}

it('a note, what it said before a change, and what was said about it', async () => {
  const made = op(project, { kind: 'note', uid: 'n1', patch: note('Quartzfirst is the word') });
  await push(fay, made);
  expect(holding('quartzfirst')).toEqual(['notes_fts', 'records']);
  await push(fay, op(project, { kind: 'note', uid: 'n1', patch: { text: 'Quartzsecond is it' } }));
  // The old words are gone with the change. Nobody could get them back, so nobody should find them.
  expect(holding('quartzfirst')).toEqual([]);
  await push(
    fay,
    op(project, { kind: 'comment', uid: 'c1', patch: { on: 'note:n1', text: 'Quartzcomment' } }),
  );
  expect(holding('quartzcomment')).toEqual(['records']);
  await push(fay, op(project, { kind: 'comment', uid: 'c1', deleted: true }));
  expect(holding('quartzcomment')).toEqual([]);
  // In the dashboard, as most people delete.
  const gone = await app(server.base, fay.cookie, 'POST', `projects/${project}/notes/n1`, {
    action: 'delete',
  });
  expect(gone.status).toBe(200);
  expect(holding('quartzsecond')).toEqual([]);

  // The computer that made it sends that call again: it is not done again, and it hears how it is now.
  const [again] = await push(fay, made);
  expect(again!.record).toMatchObject({ uid: 'n1', deleted: true, data: {} });
  expect(holding('quartz')).toEqual([]);
});

it('a result with its report, and a session’s summary', async () => {
  const uid = `${fay.id}:speed`;
  await push(
    fay,
    op(project, { kind: 'run', uid, patch: { name: 'speed', report: 'Quartzreport' } }),
  );
  expect(holding('quartzreport')).toEqual(['records']);
  await push(fay, op(project, { kind: 'run', uid, deleted: true }));
  expect(holding('quartzreport')).toEqual([]);
});

it('a project, a team and an account', async () => {
  const team = (
    await v1<{ id: string }>(server.base, fay.token, 'POST', 'teams', { name: 'Quartzteam' })
  ).body.id;
  const shared = await create(fay, 'quartzshared', team);
  const mine = await create(fay, 'quartzmine');
  for (const [at, where] of [shared, mine, project].entries())
    await push(fay, op(where, { kind: 'note', uid: `q${at}`, patch: note(`Quartznote${at}`) }));
  const drop = (path: string, body?: object) =>
    app(server.base, fay.cookie, path === 'account/delete' ? 'POST' : 'DELETE', path, body);
  expect((await drop(`projects/${mine}`)).status).toBe(200);
  expect(holding('quartznote1')).toEqual([]);
  expect((await drop(`teams/${team}`)).status).toBe(200);
  expect(holding('quartznote0')).toEqual([]);
  expect((await drop('account/delete', { confirm: 'fay@example.com' })).status).toBe(200);
  expect(holding('quartz')).toEqual([]);
  expect(holding('fay@example.com')).toEqual([]);
  // Nor what her computer was called, and what she was.
  expect(holding('a laptop')).toEqual([]);
  expect(holding('"fay"')).toEqual([]);
});

it('what a release from before 0.35.1 kept of old calls, from the first start on', async () => {
  const made = op(project, { kind: 'note', uid: 'n1', patch: note('Quartzold is the word') });
  const [first] = await push(fay, made);
  // As 0.35.0 kept it: the whole answer, with the note in it.
  const keep = () =>
    server.ctx.db
      .prepare('UPDATE applied SET result = ? WHERE op = ?')
      .run(JSON.stringify(first), made.opId);
  keep();
  await push(fay, op(project, { kind: 'note', uid: 'n1', deleted: true }));
  expect(holding('quartzold')).toEqual(['applied']);
  // Until then, a repeated call gets the answer it got from that release.
  expect((await push(fay, made))[0]).toEqual(first);
  await server.close();
  server = await cloudServer(dir.path);
  expect(holding('quartzold')).toEqual([]);
  const [again] = await push(fay, made);
  expect(again).toMatchObject({ opId: made.opId, ok: true, record: { uid: 'n1', deleted: true } });
});

it('and the names it kept in the log of what was deleted', async () => {
  const team = (
    await v1<{ id: string }>(server.base, fay.token, 'POST', 'teams', { name: 'Quartzteam' })
  ).body.id;
  const kept = await create(fay, 'quartzkept');
  const gone = await create(fay, 'quartzgone');
  const { db } = server.ctx;
  db.prepare('DELETE FROM teams WHERE id = ?').run(team);
  db.prepare('DELETE FROM projects WHERE id = ?').run(gone);
  db.prepare(
    "INSERT INTO audit(at, actor, action, target, detail) VALUES (1, ?, 'team.delete', ?, ?)",
  ).run(fay.id, team, '{"name":"Quartzteam"}');
  expect(holding('quartzgone')).toEqual(['audit']);
  await server.close();
  server = await cloudServer(dir.path);
  expect(holding('quartzteam')).toEqual([]);
  expect(holding('quartzgone')).toEqual([]);
  // What is there keeps its name, and each line of the log its place.
  expect(holding('quartzkept')).toEqual(['audit', 'projects']);
  const lines = server.ctx.db.prepare('SELECT action, detail FROM audit ORDER BY seq').all();
  expect(lines).toContainEqual({ action: 'team.delete', detail: null });
  expect(lines).toContainEqual({
    action: 'project.create',
    detail: JSON.stringify({ name: 'quartzkept', remote: 'github.com/acme/quartzkept' }),
  });
  expect((await app(server.base, fay.cookie, 'DELETE', `projects/${kept}`)).status).toBe(200);
  expect(holding('quartzkept')).toEqual([]);
});

it('someone who left a project hears nothing more of it by sending an old call again', async () => {
  const team = (await v1<{ id: string }>(server.base, fay.token, 'POST', 'teams', { name: 'Acme' }))
    .body.id;
  const shared = await create(fay, 'shared', team);
  const hal = await signUp(server, 'Hal');
  server.ctx.db
    .prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)")
    .run(shared, hal.id);
  const made = op(shared, { kind: 'note', uid: 'n1', patch: note('Hal’s words') });
  await push(hal, made);
  await push(fay, op(shared, { kind: 'note', uid: 'n1', patch: { status: 'retired' } }));
  // As long as Hal is there, it is the note as it is now.
  expect((await push(hal, made))[0]!.record).toMatchObject({
    version: 2,
    data: { status: 'retired' },
  });
  server.ctx.db.prepare('DELETE FROM members WHERE user = ? AND project = ?').run(hal.id, shared);
  expect((await push(hal, made))[0]).toEqual({ opId: made.opId, ok: true });
});

it('a message, a thread, and the page of someone’s MyPi', async () => {
  const { ann, ben, team } = await acme(server);
  const { body: thread } = await ann.ask(team, ben.who.id, 'Quartzquestion?');
  expect(holding('quartzquestion').length).toBeGreaterThan(0);
  const { id } = thread;
  const said = await ben.say(id, 'Quartzanswer');
  expect(said.status).toBe(200);
  const mine = said.body.messages.at(-1)!.id;
  expect((await ben.v1('DELETE', `threads/${id}/messages/${mine}`)).status).toBe(200);
  expect(holding('quartzanswer')).toEqual([]);
  expect((await ann.v1('DELETE', `threads/${id}`)).status).toBe(200);
  expect(holding('quartzquestion')).toEqual([]);

  ben.set({ what: 'page', text: 'Quartzpage' });
  await ben.sync();
  expect(holding('quartzpage')).toEqual(['records']);
  ben.set({ what: 'page', text: 'Something else' });
  await ben.sync();
  expect(holding('quartzpage')).toEqual([]);
});

it('a name that changed, or went, reaches the computers of teammates', async () => {
  const team = (await v1<{ id: string }>(server.base, fay.token, 'POST', 'teams', { name: 'Acme' }))
    .body.id;
  const shared = await create(fay, 'shared', team);
  const { link } = (
    await v1<{ link: string }>(server.base, fay.token, 'POST', `teams/${team}/invites`, {})
  ).body;
  const hal = await joinByInvite(server, link, 'Hal');
  await push(
    hal,
    op(shared, { kind: 'note', uid: 'n1', patch: note('Staging runs on port 4310') }),
    op(shared, { kind: 'note', uid: 'n2', patch: note('Releases go out on Tuesdays') }),
  );
  /** What Fay's computer gets since its last pull. */
  let since = 0;
  const pull = async () => {
    const { body } = await v1<PullResponse>(
      server.base,
      fay.token,
      'GET',
      `pull?since=${shared}:${since}`,
      undefined,
      3,
    );
    since = body.cursors[shared]!;
    return body;
  };
  expect((await pull()).users[hal.id]).toBe('Hal');
  expect((await pull()).records).toEqual([]);

  const renamed = await app(server.base, hal.cookie, 'POST', 'account/name', { name: 'Hal Orr' });
  expect(renamed.status).toBe(200);
  const heard = await pull();
  expect(heard.users[hal.id]).toBe('Hal Orr');
  // One record of Hal's goes out again to say so, as it is: no new version of anything.
  expect(heard.records.map((r) => [r.uid, r.version, r.updatedBy])).toEqual([['n2', 1, hal.id]]);

  const gone = await app(server.base, hal.cookie, 'POST', 'account/delete', { confirm: hal.email });
  expect(gone.status).toBe(200);
  expect((await pull()).users[hal.id]).toBe('Former member');
  // The page they land on says that it is done.
  const page = await fetch(`${server.base}/deleted`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('Your account is deleted');
});
