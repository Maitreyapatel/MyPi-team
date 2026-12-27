// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportTeam, joinTeam, openDb, serverCli, startServer } from '@mypi/platform';
import { rulesPrint, type PullResponse, type ThreadDetail } from '@mypi/protocol';
import { restoreFrom, type Db } from '../../packages/platform/src/db.js';
import { snapshot, weekOf } from '../../packages/platform/src/lib.js';
import { cloudServer, freePort, type Cloud } from '../helpers/cloud.js';
import { acme, Computer, messageId, PULL, type Acme } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// How threads (0.35, STEP3 A5) go, and what else the server keeps of them: with a person or a team, in
// a restore, in downloads and the log; and the team's weekly sums (A10).
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close().catch(() => {});
  await dir.cleanup();
});
const ASK = 'Which port does the gripper use?';
const asked = async (who = a.ann, to = a.ben, extra: object = {}) =>
  (await who.ask(a.team, to.who.id, ASK, extra)).body.id;
const all = (db: Db, table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();
const count = (db: Db, table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const code = (res: { status: number; body: unknown }) =>
  (res.body as { error?: { code?: string } }).error?.code;
/** Chen's MyPi is on too, so there are threads that Ann or Ben are not in. */
const chenIsOn = async () => {
  a.chen.set({ what: 'page', text: 'I test.' });
  await a.chen.put(a.team, {});
};

describe('leaving', () => {
  it('someone leaves the team, or is removed: their threads in it go for both people', async () => {
    await chenIsOn();
    const theirs = [await asked(), await asked(a.ben, a.chen)];
    const others = await asked(a.ann, a.chen);
    // Ben is in another team too, with a thread of its own there.
    const other = (await a.ann.v1<{ id: string }>('POST', 'teams', { name: 'Side job' })).body.id;
    joinTeam(server.ctx.db, other, a.ben.who.id);
    await a.ben.put(other, {});
    const elsewhere = (await a.ann.ask(other, a.ben.who.id, 'Hi')).body.id;
    const cursor = (await a.ann.list()).body.cursor;
    const streams = await Promise.all([a.ann.events(), a.chen.events()]);
    await a.dara.v1('DELETE', `teams/${a.team}/members/${a.ben.who.id}`);
    for (const [i, stream] of streams.entries()) {
      expect((await stream.next('thread')).data).toEqual({ id: theirs[i] });
      expect(stream.frames).toHaveLength(1);
      await stream.close();
    }
    expect((await a.ann.list(cursor)).body).toMatchObject({ threads: [], gone: [theirs[0]] });
    expect((await a.ann.list()).body.threads.map((t) => t.id)).toEqual([others, elsewhere]);
    expect((await a.ben.list()).body.threads.map((t) => t.id)).toEqual([elsewhere]);
    expect((await a.ben.list()).body.gone!.sort()).toEqual([...theirs].sort());
    expect(all(server.ctx.db, 'thread_messages')).toHaveLength(2);
    // Back in the team, Ben starts with nothing: his MyPi is off, and no old thread returns.
    joinTeam(server.ctx.db, a.team, a.ben.who.id);
    expect(code(await a.ann.ask(a.team, a.ben.who.id, 'Hi'))).toBe('off');
    expect((await a.ben.read(theirs[0]!)).status).toBe(404);
  });

  it('a team is deleted, on the dashboard or by a computer: every thread in it goes', async () => {
    await chenIsOn();
    const ids = [await asked(), await asked(a.ann, a.chen)];
    await a.ben.claim(ids[0]!);
    const stream = await a.ben.events();
    expect((await a.dara.app('DELETE', `teams/${a.team}`)).status).toBe(200);
    expect((await stream.next('thread')).data).toEqual({ id: ids[0] });
    await stream.close();
    for (const table of ['threads', 'thread_messages', 'thread_taken', 'thread_claims'])
      expect(count(server.ctx.db, table), table).toBe(0);
    expect(count(server.ctx.db, 'team_agents')).toBe(0);
    expect(count(server.ctx.db, 'thread_weeks')).toBe(0);
    expect((await a.ann.list()).body.gone!.sort()).toEqual([...ids].sort());
    expect((await a.chen.list()).body.gone).toEqual([ids[1]]);
  });

  it('an account is deleted, by its person or at the terminal: nothing of its threads stays', async () => {
    const { db } = server.ctx;
    await chenIsOn();
    const [withBen, withChen] = [await asked(), await asked(a.ann, a.chen)];
    const between = await asked(a.ben, a.chen);
    const early = await asked();
    await a.ann.v1('DELETE', `threads/${early}`);
    const stream = await a.ben.events();
    await a.ann.app('POST', 'account/delete', { confirm: a.ann.who.email });
    await stream.next('thread', (data) => data.id === withBen);
    await stream.close();
    // Nothing names Ann in a thread's row, the ids kept for her computers included.
    for (const table of ['threads', 'thread_messages', 'thread_gone', 'team_agents'])
      expect(JSON.stringify(all(db, table)), table).not.toContain(a.ann.who.id);
    expect((await a.ben.list()).body.threads.map((t) => t.id)).toEqual([between]);
    expect((await a.ben.list()).body.gone).toEqual([early, withBen]);
    expect((await a.chen.list()).body.gone).toEqual([withChen]);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await serverCli(['users', 'delete', a.chen.who.email, '--dir', join(dir.path, 'server')]);
    vi.restoreAllMocks();
    expect((await a.ben.list()).body).toMatchObject({
      threads: [],
      gone: [early, withBen, between],
    });
    for (const table of ['threads', 'thread_messages', 'thread_claims'])
      expect(count(db, table), table).toBe(0);
    expect(all(db, 'team_agents')).toMatchObject([{ user: a.ben.who.id }]);
  });

  it('someone who left while an older release ran on this data: at the next start', async () => {
    const { db } = server.ctx;
    await chenIsOn();
    const [gone, stays] = [await asked(), await asked(a.ben, a.chen)];
    // 0.34 takes only the membership away. From that moment nobody reads the thread.
    db.prepare('DELETE FROM team_members WHERE team = ? AND user = ?').run(a.team, a.ann.who.id);
    db.prepare("INSERT INTO team_agents VALUES (?, ?, 1, 1, 1, 1, 1, '', 1)").run(
      a.team,
      a.ann.who.id,
    );
    for (const who of [a.ann, a.ben]) expect((await who.read(gone)).status).toBe(404);
    expect((await a.ben.list()).body.threads.map((t) => t.id)).toEqual([stays]);
    await server.close();
    server = await cloudServer(dir.path);
    const db2 = server.ctx.db;
    expect(all(db2, 'threads').map((t) => (t as { id: string }).id)).toEqual([stays]);
    expect(count(db2, 'thread_messages')).toBe(1);
    expect(count(db2, 'team_agents')).toBe(2);
    expect(all(db2, 'thread_gone')).toMatchObject([{ id: gone }, { id: gone }]);
  });
});

describe('a restored backup', () => {
  /** Close the server, put a copy back and start again; Ann's and Ben's computers go on. */
  const restore = async (copy: string) => {
    await server.close();
    const done = restoreFrom(join(dir.path, 'server'), copy);
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const again = await startServer({
      dir: join(dir.path, 'server'),
      port,
      mode: 'cloud',
      url: base,
    });
    server = { ...again, base, code: server.code };
    const on = (who: Computer) => {
      const same = new Computer(server, who.who, who.token);
      for (const [uid, rule] of who.rules) same.rules.set(uid, rule);
      return same;
    };
    return { ...done, on };
  };

  it('never sends a computer backwards: numbers go on growing, under a new epoch', async () => {
    const id = await asked();
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 14, 'server');
    await a.ann.say(id, 'Written after the copy');
    const lost = await asked();
    // Chen's first thread of all began after the copy: it knows no number of Chen's.
    await a.chen.ask(a.team, a.ben.who.id, 'My first');
    const chens = (await a.chen.list()).body.cursor;
    const seen = (await a.ben.list()).body;
    const { epoch, on } = await restore(copy);
    expect(epoch).not.toBe(seen.epoch);
    const [ann, ben] = [on(a.ann), on(a.ben)];
    // A computer that has not noticed yet asks from its old place: it is told of the new epoch.
    const next = (await ben.list(seen.cursor)).body;
    expect(next).toMatchObject({ threads: [], epoch, cursor: seen.cursor });
    // What comes next has a higher number than anything given out before the restore.
    await ann.say(id, 'Written after the restore');
    const after = (await ben.list(seen.cursor)).body;
    expect(after.threads.map((t) => t.id)).toEqual([id]);
    expect(after.cursor).toBeGreaterThan(seen.cursor);
    expect(after.threads[0]!.messages.map((m) => m.text)).toEqual([
      ASK,
      'Written after the restore',
    ]);
    const first = (await on(a.chen).ask(a.team, a.ben.who.id, 'My first')).body;
    expect((await on(a.chen).list(chens)).body.threads.map((t) => t.id)).toEqual([first.id]);
    await on(a.chen).v1('DELETE', `threads/${first.id}`);
    // From the start, all of what there is. What the copy lacks can be sent again.
    expect((await ben.list()).body.threads.map((t) => t.id)).toEqual([id]);
    expect((await ann.ask(a.team, a.ben.who.id, ASK, { id: lost })).status).toBe(200);
  });

  it('keeps the newest rules the server knew, so an old computer still does not answer', async () => {
    const old = a.ben.second();
    const id = await asked();
    const { db } = server.ctx;
    const copy = await snapshot(db, join(dir.path, 'copies'), 14, 'server');
    // After the copy Ben closes his project, and deletes a thread. Chen turns theirs on.
    const never = { what: 'project', project: 'github.com/acme/api', use: 'never' } as const;
    a.ben.set(never);
    await a.ben.sync();
    await a.ben.put(a.team, {});
    await a.ann.v1('DELETE', `threads/${id}`);
    await chenIsOn();
    const { on } = await restore(copy);
    const [ann, ben, desk, chen] = [on(a.ann), on(a.ben), on(old), on(a.chen)];
    // The copy holds the rules as the desktop has them. The server still knows there are newer.
    const again = (await ann.ask(a.team, a.ben.who.id, ASK)).body.id;
    expect(rulesPrint([])).not.toBe(desk.print);
    expect(code(await desk.claim(again))).toBe('old-rules');
    expect((await desk.put(a.team, {})).body).toEqual({ stamp: a.ben.stamp });
    expect(code(await desk.claim(again))).toBe('old-rules');
    // The laptop sends what the copy lacks, and answers.
    expect(code(await ben.claim(again))).toBe('old-rules');
    await ben.sync();
    expect((await ben.claim(again)).status).toBe(200);
    expect((await ann.ask(a.team, chen.who.id, 'Hi')).status).toBe(200);
    // What was deleted since the copy stays deleted, for both.
    for (const who of [ann, ben]) {
      expect((await who.read(id)).status).toBe(404);
      expect((await who.list()).body.gone).toEqual([id]);
    }
  });

  it('leaves out what was taken back since the copy, and an answer that was is Ben’s again', async () => {
    const [id, other] = [await asked(), await asked()];
    const [wrong, extra, kind] = [messageId(), messageId(), messageId()];
    await a.ben.say(id, 'It uses 8080.', { id: wrong });
    await a.ben.say(other, 'It uses 8080.', { id: kind });
    await a.ann.say(other, 'And in the tests?', { id: extra });
    await a.ben.say(other, 'A free one.');
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 14, 'server');
    await a.ben.v1('DELETE', `threads/${id}/messages/${wrong}`);
    await a.ben.v1('DELETE', `threads/${other}/messages/${kind}`);
    await a.ann.v1('DELETE', `threads/${other}/messages/${extra}`);
    const { on } = await restore(copy);
    const [ann, ben] = [on(a.ann), on(a.ben)];
    expect((await ann.read(id)).body).toMatchObject({ state: 'passed', messages: [{ text: ASK }] });
    // Another answer of his still stands there.
    const two = (await ann.read(other)).body;
    expect([two.state, two.messages.map((m) => m.text)]).toEqual([
      'answered',
      [ASK, 'A free one.'],
    ]);
    // And a late retry does not bring them back now either.
    expect((await ben.say(id, 'It uses 8080.', { id: wrong })).body.messages).toHaveLength(1);
  });

  it('a follow-up that was taken back since: the answer before it stands, or the pull request', async () => {
    const [id, work] = [await asked(), await asked(a.ann, a.ben, { kind: 'work' })];
    const [more, change] = [messageId(), messageId()];
    await a.ben.say(id, 'It uses 8080.');
    await a.ann.say(id, 'And in the tests?', { id: more });
    await a.ben.claim(id);
    await a.ben.move(id, 'waiting', 'passed');
    server.ctx.db.prepare("UPDATE threads SET state = 'checked' WHERE id = ?").run(work);
    const sent = messageId();
    await a.ben.propose(work, PULL, { id: sent });
    await a.ann.say(work, 'Could it be grey?', { id: change });
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 14, 'server');
    for (const [thread, message] of [
      [id, more],
      [work, change],
    ])
      await a.ann.v1('DELETE', `threads/${thread}/messages/${message}`);
    const first = await restore(copy);
    const ben = first.on(a.ben);
    const pullOf = (thread: string) =>
      server.ctx.db.prepare('SELECT pull FROM threads WHERE id = ?').get(thread)!.pull;
    const stateOf = async (thread: string) => (await ben.read(thread)).body.state;
    expect(await stateOf(id)).toBe('answered');
    expect([await stateOf(work), pullOf(work)]).toEqual(['proposed', PULL]);
    // The message with the address too: then there is no address any more.
    await ben.v1('DELETE', `threads/${work}/messages/${sent}`);
    const second = await restore(copy);
    const page = await second.on(a.ann).app('GET', `threads/${work}`);
    expect(page.body).toMatchObject({ state: 'waiting', messages: [{}] });
    expect(pullOf(work)).toBeNull();
  });

  it('restores over data from before 0.35, and a copy from before it', async () => {
    const old = join(dir.path, 'old');
    mkdirSync(old);
    const fixture = new URL('../fixtures/server-0.34.0.sqlite', import.meta.url);
    const copy = join(old, 'copy.sqlite');
    copyFileSync(fixture, copy);
    copyFileSync(fixture, join(old, 'server.sqlite'));
    expect(restoreFrom(old, copy).epoch).toMatch(/^[0-9a-f]{16}$/);
    await asked();
    await server.close();
    // Every person and team of today's data is unknown to that copy: nothing is carried over.
    restoreFrom(join(dir.path, 'server'), copy);
    const db = openDb(join(dir.path, 'server'));
    for (const table of ['threads', 'team_agents', 'thread_gone'])
      expect(count(db, table), table).toBe(0);
    expect(count(db, 'records')).toBe(4);
    db.close();
  });
});

describe('what else can be read of a thread', () => {
  it('the log: who did what in which team, and nothing of the thread', async () => {
    const id = await asked(a.ann, a.ben, { project: 'github.com/acme/api' });
    await a.ben.claim(id);
    const answer = messageId();
    await a.ben.answer(id, 'It uses 8080.', { id: answer });
    await a.ben.v1('DELETE', `threads/${id}/messages/${answer}`);
    await a.ben.move(id, 'passed', 'closed');
    await a.ann.v1('DELETE', `threads/${id}`);
    const rows = server.ctx.db
      .prepare('SELECT actor, action, team FROM thread_log ORDER BY id')
      .all();
    expect(rows).toEqual(
      (
        [
          ['create', a.ann],
          ['message', a.ben],
          ['takeback', a.ben],
          ['state', a.ben],
          ['delete', a.ann],
        ] as const
      ).map(([action, who]) => ({
        actor: who.who.id,
        action,
        team: a.team,
      })),
    );
    // The activity log, whose numbers everyone's computer reads, has no line of it.
    const { n } = server.ctx.db
      .prepare("SELECT COUNT(*) AS n FROM audit WHERE action LIKE 'thread%'")
      .get() as { n: number };
    expect(n).toBe(0);
    // So no project's activity has a row of it, not even for the two themselves.
    for (const path of [`projects/${a.api}/activity`, 'today', 'inbox'])
      expect((await a.ben.app('GET', path)).text, path).not.toContain('thread.');
    expect(JSON.stringify((await a.ben.v1('GET', `activity?project=${a.api}`)).body)).not.toContain(
      'thread.',
    );
  });

  it('your own download has your threads and switches; a team’s has none', async () => {
    await chenIsOn();
    const id = await asked();
    await asked(a.ben, a.chen);
    interface Own {
      threads: ThreadDetail[];
      yourMyPi: object[];
    }
    const own = await a.ann.app<Own>('GET', 'account/export');
    expect(own.body.threads).toEqual([(await a.ann.read(id)).body]);
    expect(own.body.yourMyPi).toEqual([]);
    const bens = await a.ben.app<Own>('GET', 'account/export');
    expect(bens.body.threads).toHaveLength(2);
    expect(bens.body.yourMyPi).toMatchObject([
      { team: 'Acme', on: true, answers: true, code: true, work: true },
    ]);
    for (const who of [a.ann, a.ben, a.chen, a.dara]) {
      const team = await who.app('GET', `teams/${a.team}/export`);
      expect(team.status).toBe(200);
      for (const word of ['gripper', id, 'yourMyPi']) expect(team.text).not.toContain(word);
    }
  });

  it('a team moved to a server of its own takes no thread, no switch and no sum along', async () => {
    const id = await asked();
    const out = join(dir.path, 'moved');
    exportTeam(server.ctx.db, a.slug, out);
    const bytes = readFileSync(join(out, 'server.sqlite')).toString('latin1');
    for (const word of ['gripper', id, a.ben.print]) expect(bytes).not.toContain(word);
    const db = openDb(out);
    // The sums are exact here, and one of them is Ann's question. No page shows them like that, so no
    // copy that someone else opens holds them.
    expect(all(server.ctx.db, 'thread_weeks')).toMatchObject([{ asked: 1 }]);
    for (const table of ['threads', 'thread_messages', 'team_agents', 'thread_gone'])
      expect(count(db, table), table).toBe(0);
    for (const table of ['thread_weeks', 'thread_counts']) expect(count(db, table), table).toBe(0);
    db.close();
  });

  it('the page and rules of your MyPi: in your own project’s activity, for you alone', async () => {
    const me = (await a.ben.v1<PullResponse>('GET', 'pull?since=')).body;
    const own = me.records.find((r) => r.kind === 'agent')!.project;
    const activity = await a.ben.app<{ activity: { action: string }[] }>(
      'GET',
      `projects/${own}/activity`,
    );
    expect(activity.body.activity.map((row) => row.action)).toContain('agent.create');
    for (const who of [a.ann, a.chen, a.dara, a.gus, a.eve]) {
      expect((await who.app('GET', `projects/${own}/activity`)).status).toBe(404);
      expect(JSON.stringify((await who.v1('GET', 'pull?since=')).body)).not.toContain(
        'own the API',
      );
    }
    // A team's project never holds one, and the server says so.
    const op = { opId: 'agent-in-a-team', kind: 'agent', uid: `${a.ben.who.id}:page` };
    const pushed = await a.ben.v1<{ results: { ok: boolean }[] }>('POST', 'push', {
      ops: [{ ...op, project: a.api, patch: { what: 'page', text: 'x', at: 1 } }],
    });
    expect(pushed.body.results[0]!.ok).toBe(false);
  });
});

describe('a team’s sums for a week', () => {
  // The clock stands still: a week that turns over in the middle of a test would make two rows.
  beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(Date.now()));
  const week = () => {
    const rows = all(server.ctx.db, 'thread_weeks') as Record<string, number | string>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ team: a.team, week: weekOf(Date.now()) });
    return Object.fromEntries(
      Object.entries(rows[0]!).filter(([key, n]) => !['team', 'week'].includes(key) && n !== 0),
    );
  };

  it('each question once: asked, answered by a MyPi, passed on, answered by its person', async () => {
    const id = await asked();
    expect(week()).toEqual({ asked: 1 });
    // More words on the same question are no new one.
    await a.ann.say(id, 'In production.');
    await a.ben.claim(id);
    const answer = messageId();
    await a.ben.answer(id, 'It uses 8080.', { id: answer });
    expect(week()).toEqual({ asked: 1, by_mypi: 1 });
    // A follow-up is one. Ben answers it, says more, takes one back and answers again: once.
    await a.ann.say(id, 'And in the tests?');
    await a.ben.move(id, 'waiting', 'passed');
    const own = messageId();
    await a.ben.say(id, 'A free one.', { id: own });
    await a.ben.v1('DELETE', `threads/${id}/messages/${own}`);
    await a.ben.say(id, 'Any free one.');
    await a.ben.say(id, 'See the helper.');
    expect(week()).toEqual({ asked: 2, by_mypi: 1, passed: 1, by_person: 1 });
    // A MyPi's answer its person takes back did not stand: the measure must know.
    await a.ann.say(id, 'Which helper?');
    await a.ben.claim(id);
    const wrong = messageId();
    await a.ben.answer(id, 'The old one.', { id: wrong });
    await a.ben.v1('DELETE', `threads/${id}/messages/${wrong}`);
    await a.ben.say(id, 'The new one.');
    const sums = { asked: 3, by_mypi: 2, passed: 1, by_person: 2, taken_back: 1 };
    expect(week()).toEqual(sums);
    // They count the team's work and name nobody, so they outlive the thread.
    await a.ann.v1('DELETE', `threads/${id}`);
    expect(week()).toEqual(sums);
  });

  it('a question its asker takes back was asked, and nobody answered it', async () => {
    const id = await asked();
    await a.ben.claim(id);
    const answer = messageId();
    await a.ben.answer(id, 'It uses 8080.', { id: answer });
    const more = messageId();
    await a.ann.say(id, 'And in the tests?', { id: more });
    await a.ben.claim(id);
    await a.ben.move(id, 'waiting', 'passed');
    await a.ann.v1('DELETE', `threads/${id}/messages/${more}`);
    expect(week()).toEqual({ asked: 2, by_mypi: 1, passed: 1 });
    // The answer that stands again is his MyPi's. When he takes it back, that one did not stand.
    await a.ben.v1('DELETE', `threads/${id}/messages/${answer}`);
    expect(week()).toEqual({ asked: 2, by_mypi: 1, passed: 1, taken_back: 1 });
    await a.ben.say(id, 'It uses 9090.');
    const sums = { asked: 2, by_mypi: 1, passed: 1, taken_back: 1, by_person: 1 };
    expect(week()).toEqual(sums);
    // The next one is a question of its own, not the one that was taken back.
    await a.ann.say(id, 'Since when?');
    await a.ben.say(id, 'March.');
    expect(week()).toEqual({ ...sums, asked: 3, by_person: 2 });
  });

  it('counts in the week it happens, so a week that is over is final', async () => {
    const id = await asked();
    const work = await asked(a.ann, a.ben, { kind: 'work' });
    const from = weekOf(Date.now());
    vi.mocked(Date.now).mockReturnValue(Date.now() + 7 * 86_400_000);
    // Everyone's sign-in is still good, and the claim is of now.
    await a.ben.say(id, 'It uses 8080.');
    await a.ann.say(id, 'And in the tests?');
    server.ctx.db.prepare("UPDATE threads SET state = 'checked' WHERE id = ?").run(work);
    await a.ben.propose(work);
    expect(all(server.ctx.db, 'thread_weeks')).toMatchObject([
      { week: from, asked: 1, by_person: 0, requested: 1, proposed: 0 },
      { week: from + 7 * 86_400_000, asked: 1, by_person: 1, requested: 0, proposed: 1 },
    ]);
    const { proposed_ms: took } = all(server.ctx.db, 'thread_weeks')[1] as { proposed_ms: number };
    expect(took).toBe(7 * 86_400_000);
  });

  it('each request once, with the time from asking to its pull request', async () => {
    const id = await asked(a.ann, a.ben, { kind: 'work' });
    const { db } = server.ctx;
    db.prepare('UPDATE threads SET created = created - 7200000').run();
    for (const [from, to] of [
      ['waiting', 'passed'],
      ['passed', 'working'],
      ['working', 'failed'],
      ['failed', 'working'],
      ['working', 'checked'],
    ] as const)
      expect((await a.ben.move(id, from, to)).status).toBe(200);
    expect((await a.ben.propose(id)).status).toBe(200);
    // The asker wants a change, and there is a second round.
    await a.ann.say(id, 'Could it keep the old name?');
    for (const [from, to] of [
      ['waiting', 'passed'],
      ['passed', 'working'],
      ['working', 'checked'],
    ] as const)
      await a.ben.move(id, from, to);
    expect((await a.ben.propose(id)).body.state).toBe('proposed');
    const { proposed_ms: took, ...sums } = week();
    expect(sums).toEqual({ requested: 1, started: 1, proposed: 1 });
    expect(Number(took)).toBeGreaterThanOrEqual(7_200_000);
    expect(Number(took)).toBeLessThan(7_260_000);
  });
});
