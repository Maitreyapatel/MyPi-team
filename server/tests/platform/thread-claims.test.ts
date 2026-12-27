// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import {
  agentUid,
  THREAD_LIMITS,
  type ClaimAnswer,
  type PushResult,
  type TeamAgentsAnswer,
  type ThreadDetail,
} from '@mypi/protocol';
import { createInvite, openDb } from '@mypi/platform';
import { transaction } from '../../packages/platform/src/lib.js';
import { cloudServer, note, op, type Cloud } from '../helpers/cloud.js';
import { joinWithAccount, testServer } from '../helpers/team.js';
import {
  acme,
  Computer,
  messageId,
  signInOf,
  type Acme,
  type Refusal,
} from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// Who answers as someone's MyPi (0.35, STEP3 A1 and A6): one computer of theirs at a time, and only
// with that person's newest rules. The server compares the stamp and the print of the rules when a
// computer claims a thread, and again when its answer arrives.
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
  await server.close();
  await dir.cleanup();
});
const asked = async () => (await a.ann.ask(a.team, a.ben.who.id, 'Which port?')).body.id;
const code = (res: { status: number; body: Partial<Refusal> }) => [
  res.status,
  res.body.error?.code,
];
const claims = () =>
  server.ctx.db.prepare('SELECT token, until FROM thread_claims').all() as {
    token: string;
    until: number;
  }[];
const project = (use: 'people' | 'team' | 'ask' | 'never') =>
  ({ what: 'project', project: 'github.com/acme/api', use }) as const;
const TEAM = { answers: true, code: true, work: true };

describe('one computer at a time', () => {
  it('two that ask at once: one wins, and only that one answers', async () => {
    const desk = a.ben.second();
    for (let round = 0; round < 5; round++) {
      const id = await asked();
      const both = await Promise.all([a.ben.claim(id), desk.claim(id)]);
      expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
      const [winner, loser] = both[0].status === 200 ? [a.ben, desk] : [desk, a.ben];
      expect(code(both.find((res) => res.status === 409)!)).toEqual([409, 'claimed']);
      expect(claims().filter((c) => c.token === signInOf(winner.token))).toHaveLength(1);
      expect(code(await loser.answer(id, 'Mine')).at(1)).toBe('claimed');
      expect((await winner.answer(id, 'It uses 8080.')).body.state).toBe('answered');
      // The claim went with the answer, and nothing is left to answer.
      expect(claims()).toEqual([]);
      for (const computer of [winner, loser]) {
        expect(code(await computer.answer(id, 'Again'))).toEqual([409, 'moved-on']);
        expect(code(await computer.claim(id))).toEqual([409, 'moved-on']);
      }
      expect((await a.ann.read(id)).body.messages).toHaveLength(2);
    }
  });

  it('a claim runs out: the other wins, and the first one’s late answer is refused', async () => {
    const desk = a.ben.second();
    const id = await asked();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    expect((await a.ben.claim(id)).body.until).toBe(start + THREAD_LIMITS.claimMs);
    // Until its last moment it is held, and its own computer may ask for more time.
    clock.mockReturnValue(start + THREAD_LIMITS.claimMs - 1);
    expect(code(await desk.claim(id))).toEqual([409, 'claimed']);
    const until = (await a.ben.claim(id)).body.until;
    expect(until).toBe(start + 2 * THREAD_LIMITS.claimMs - 1);
    clock.mockReturnValue(until);
    // Nobody holds it now. The first one's answer is late even before another asks.
    expect(code(await a.ben.answer(id, 'Late'))).toEqual([409, 'moved-on']);
    expect((await desk.claim(id)).status).toBe(200);
    expect(code(await a.ben.answer(id, 'Late'))).toEqual([409, 'claimed']);
    expect(code(await a.ben.claim(id))).toEqual([409, 'claimed']);
    // Nor does its late word that the thread goes to Ben take it from the other.
    expect(code(await a.ben.move(id, 'waiting', 'passed'))).toEqual([409, 'claimed']);
    expect((await desk.answer(id, 'It uses 8080.')).body.state).toBe('answered');
    expect((await a.ann.read(id)).body.messages.map((m) => m.text)).toEqual([
      'Which port?',
      'It uses 8080.',
    ]);
  });

  it('an answer whose response was lost is sent again, and is there once', async () => {
    const id = await asked();
    await a.ben.claim(id);
    const message = messageId();
    const first = await a.ben.answer(id, 'It uses 8080.', { id: message });
    // The claim is gone and the thread is answered: the same message is no new one.
    const again = await a.ben.answer(id, 'It uses 8080.', { id: message });
    expect(again).toEqual(first);
    expect(first.status).toBe(200);
  });

  it('goes on after the thread was passed on, for the computer that writes the draft', async () => {
    const desk = a.ben.second();
    const id = await asked();
    await a.ben.claim(id);
    const seq = (await a.ben.move(id, 'waiting', 'passed')).body.seq;
    expect((await a.ben.claim(id)).status).toBe(200);
    expect(code(await desk.claim(id))).toEqual([409, 'moved-on']);
    // Neither shows Ann anything: she reads the same thread, at the same number.
    const read = await a.ann.read(id);
    expect(read.body).toMatchObject({ state: 'passed', seq });
    expect(JSON.stringify(read.body)).not.toMatch(/claim|token|until|draft/);
    // It is its person's now: a MyPi no longer answers it by itself.
    expect(code(await a.ben.answer(id, 'It uses 8080.'))).toEqual([409, 'moved-on']);
    // Ben answers from any computer, claimed or not.
    expect((await desk.say(id, 'It uses 8080.')).body.state).toBe('answered');
    expect(claims()).toEqual([]);
  });

  it('ends when the asker writes on: what was being written had not read it', async () => {
    const id = await asked();
    await a.ben.claim(id);
    const more = messageId();
    await a.ann.say(id, 'In production, I mean.', { id: more });
    expect(code(await a.ben.answer(id, 'It uses 8080.'))).toEqual([409, 'moved-on']);
    await a.ben.claim(id);
    await a.ann.v1('DELETE', `threads/${id}/messages/${more}`);
    expect(code(await a.ben.answer(id, 'It uses 80.'))).toEqual([409, 'moved-on']);
    await a.ben.claim(id);
    expect((await a.ben.answer(id, 'It uses 8080.')).status).toBe(200);
  });

  it('goes with its sign-in: signed out, a computer holds nothing', async () => {
    const desk = a.ben.second();
    const id = await asked();
    await desk.claim(id);
    await desk.v1('POST', 'auth/revoke', {});
    expect(claims()).toEqual([]);
    expect((await a.ben.claim(id)).status).toBe(200);
  });

  it('is never the asker’s, a page’s or a teammate’s, and says what it wants', async () => {
    const id = await asked();
    expect(await a.ann.claim(id, { stamp: a.ben.stamp, rules: a.ben.print })).toEqual({
      status: 403,
      body: { error: { message: 'Only the person who was asked can answer this thread.' } },
    });
    expect((await a.ben.app('POST', `threads/${id}/claim`, {})).status).toBe(404);
    expect((await a.chen.claim(id)).status).toBe(404);
    const good = { stamp: a.ben.stamp, rules: a.ben.print };
    for (const body of [
      {},
      { stamp: a.ben.stamp },
      { ...good, stamp: '110' },
      { ...good, stamp: -1 },
      { ...good, rules: a.ben.print.toUpperCase() },
      { ...good, rules: 'x' },
      { ...good, force: true },
    ])
      expect((await a.ben.claim(id, body)).status, JSON.stringify(body)).toBe(400);
    expect(claims()).toEqual([]);
  });
});

describe('with the person’s newest rules', () => {
  it('an old copy of the rules never answers: not by its stamp, not by its print', async () => {
    const old = a.ben.second();
    // Ben closes a project on his laptop. His desktop was off.
    a.ben.set(project('never'));
    await a.ben.sync();
    await a.ben.put(a.team, {});
    const id = await asked();
    expect(await old.claim(id)).toEqual({
      status: 409,
      body: {
        error: {
          message: 'This computer does not have your newest rules yet.',
          code: 'old-rules',
        },
      },
    });
    // The right stamp with the wrong rules, and the right rules with an old stamp.
    expect(code(await old.claim(id, { stamp: a.ben.stamp, rules: old.print }))).toEqual([
      409,
      'old-rules',
    ]);
    expect(code(await a.ben.claim(id, { stamp: old.stamp, rules: a.ben.print }))).toEqual([
      409,
      'old-rules',
    ]);
    // It syncs, and asks again.
    for (const [uid, rule] of a.ben.rules) old.rules.set(uid, rule);
    expect((await old.claim(id)).status).toBe(200);
  });

  it('nor one that lacks a rule made earlier, which arrived later', async () => {
    const desk = a.ben.second();
    // Made on the desktop while it was off, before the newest rule of the laptop.
    a.ben.set({ what: 'page', text: 'I own the API and its docs.' }, 500);
    await a.ben.sync();
    await a.ben.put(a.team, {});
    const id = await asked();
    expect((await a.ben.claim(id)).status).toBe(200);
    desk.set(project('never'), 300);
    await desk.sync();
    // The newest time is still the laptop's own, and yet it no longer holds every rule. The answer
    // it is writing now is refused too.
    expect(a.ben.stamp).toBe(500);
    expect(code(await a.ben.claim(id))).toEqual([409, 'old-rules']);
    expect(code(await a.ben.answer(id, 'It uses 8080.'))).toEqual([409, 'old-rules']);
    a.ben.set(project('never'), 300);
    expect((await a.ben.claim(id)).status).toBe(200);
  });

  it('a rule taken back counts too', async () => {
    const desk = a.ben.second();
    const more = {
      what: 'allow',
      team: a.team,
      person: a.ann.who.id,
      project: 'github.com/acme/api',
      notes: true,
      about: true,
    } as const;
    a.ben.set(more, 200);
    await a.ben.sync();
    desk.set(more, 200);
    a.ben.takeBack(more, 210);
    await a.ben.sync();
    // The switch was not sent since, so its stamp says nothing yet. The rules here do.
    const id = await asked();
    expect(code(await desk.claim(id))).toEqual([409, 'old-rules']);
    expect((await a.ben.claim(id)).status).toBe(200);
  });

  it('a rule changed, or the switch turned off, while an answer is written: it is refused', async () => {
    const id = await asked();
    const desk = a.ben.second();
    await a.ben.claim(id);
    desk.set(project('ask'));
    await desk.sync();
    expect(await a.ben.answer(id, 'It uses 8080.')).toMatchObject({
      status: 409,
      body: { error: { message: 'Your rules changed since this answer was begun.' } },
    });
    // Its stamp alone, before the rule itself arrived.
    a.ben.set(project('ask'), desk.stamp);
    await a.ben.claim(id);
    desk.set(project('never'));
    await desk.put(a.team, {});
    expect(code(await a.ben.answer(id, 'It uses 8080.'))).toEqual([409, 'old-rules']);
    await desk.sync();
    a.ben.set(project('never'), desk.stamp);
    // The switch.
    expect((await a.ben.claim(id)).status).toBe(200);
    await desk.put(a.team, { on: false });
    expect(code(await a.ben.answer(id, 'It uses 8080.'))).toEqual([409, 'off']);
    expect(code(await a.ben.claim(id))).toEqual([409, 'off']);
    // "Answer questions" alone turned off: it may pass the question on, and no more.
    await desk.put(a.team, { answers: false });
    expect((await a.ben.claim(id)).status).toBe(200);
    expect(code(await a.ben.answer(id, 'It uses 8080.'))).toEqual([409, 'off']);
    expect((await a.ben.move(id, 'waiting', 'passed')).status).toBe(200);
    expect((await a.ann.read(id)).body.messages).toHaveLength(1);
  });

  it('a stamp sent backwards changes nothing, the switch least of all', async () => {
    const old = a.ben.second();
    const row = () => server.ctx.db.prepare('SELECT * FROM team_agents').get();
    a.ben.set({ what: 'team', team: a.team, on: false, ...TEAM }, 900);
    expect((await a.ben.put(a.team, { on: false })).body).toEqual({ stamp: 900 });
    const before = row();
    // The desktop still believes that it is on. The answer says it is behind.
    expect(old.stamp).toBe(110);
    expect((await old.put(a.team, { on: true })).body).toEqual({ stamp: 900 });
    expect(row()).toEqual(before);
    expect((await a.ann.ask(a.team, a.ben.who.id, 'Hi')).body.error.code).toBe('off');
    // The same rules sent again are taken: only what is older is not.
    expect((await a.ben.put(a.team, { on: false })).body).toEqual({ stamp: 900 });
    // Each team keeps its own.
    expect((await a.ben.put(a.slug, { on: true })).body).toEqual({ stamp: 900 });
    for (const body of [
      {},
      { on: true },
      { on: 'yes', ...TEAM, stamp: 1000, rules: a.ben.print },
      { on: true, ...TEAM, stamp: 1.5, rules: a.ben.print },
      { on: true, ...TEAM, stamp: 1000, rules: 'none' },
      { on: true, ...TEAM, stamp: 1000, rules: a.ben.print, user: a.ann.who.id },
    ])
      expect((await a.ben.v1('PUT', `teams/${a.team}/agent`, body)).status).toBe(400);
  });

  it('a rule or a stamp from the future is refused, so nothing stands that cannot be taken back', async () => {
    const DAY = 86_400_000;
    // One use of a sign-in that is not Ben's any more: it opens his notes to Chen, for good.
    const stolen = a.ben.second('stolen');
    const open = {
      what: 'allow',
      team: a.team,
      person: a.chen.who.id,
      project: 'github.com/acme/api',
      notes: true,
      about: true,
    } as const;
    const own = (
      server.ctx.db
        .prepare(
          `SELECT p.id FROM projects p JOIN teams t ON t.id = p.team
           WHERE p.remote = 'me:' AND t.created_by = ?`,
        )
        .get(a.ben.who.id) as { id: string }
    ).id;
    const push = async (who: Computer, rule: object, at: number, deleted = false) => {
      const uid = agentUid(a.ben.who.id, open);
      const patch = { ...rule, at };
      const { body } = await who.v1<{ results: PushResult[] }>('POST', 'push', {
        ops: [op(own, { kind: 'agent', uid, patch, ...(deleted ? { deleted } : {}) })],
      });
      return body.results[0]!;
    };
    const ahead = { ok: false, code: 'clock-ahead' };
    const words = 'The clock of this computer is ahead. Set it right, then sync again.';
    for (const at of [8.64e15, Date.now() + DAY + 60_000]) {
      expect(await push(stolen, open, at)).toEqual({
        ...{ ...ahead, error: words, opId: expect.any(String) as string },
      });
      const put = { on: true, answers: true, code: true, work: true, rules: a.ben.print };
      const id = await asked();
      for (const res of [
        await stolen.v1('PUT', `teams/${a.team}/agent`, { ...put, stamp: at }),
        await stolen.claim(id, { stamp: at, rules: a.ben.print }),
      ])
        expect(res).toMatchObject({
          status: 400,
          body: { error: { code: 'clock-ahead', message: words } },
        });
    }
    // As far ahead as it may be, his own computers can still take it back at once.
    const most = Date.now() + DAY - 1000;
    expect(await push(stolen, open, most)).toMatchObject({ ok: true });
    const back = await push(a.ben, { what: 'allow' }, most + 1, true);
    expect(back).toMatchObject({ ok: true, record: { deleted: true } });
    expect((await a.ben.put(a.team, { on: false })).status).toBe(200);
    const { people } = (await a.ann.v1<TeamAgentsAnswer>('GET', `teams/${a.team}/agents`)).body;
    expect(people.find((p) => p.name === 'Ben')).toMatchObject({ on: false });
  });

  it('has at most 1,000 rules; what is there may always change, and is read once a change', async () => {
    const { db } = server.ctx;
    const own = (
      db
        .prepare(
          `SELECT p.id FROM projects p JOIN teams t ON t.id = p.team
           WHERE p.remote = 'me:' AND t.created_by = ?`,
        )
        .get(a.ben.who.id) as { id: string }
    ).id;
    const rule = (n: number) =>
      ({ what: 'project', project: `github.com/acme/p${n}`, use: 'team' }) as const;
    const push = async (n: number, at: number, deleted = false) => {
      const patch = deleted ? { what: 'project', at } : { ...rule(n), at };
      const uid = agentUid(a.ben.who.id, rule(n));
      const { body } = await a.ben.v1<{ results: PushResult[] }>('POST', 'push', {
        ops: [op(own, { kind: 'agent', uid, patch, ...(deleted ? { deleted } : {}) })],
      });
      return body.results[0]!;
    };
    // Two are there already: his page and his switch. One taken back counts as well.
    expect(await push(0, 200)).toMatchObject({ ok: true });
    expect(await push(0, 201, true)).toMatchObject({ ok: true });
    const insert = db.prepare(
      `INSERT INTO records(kind, uid, project, author, updated_by, version, deleted, data, seq, created,
         updated) VALUES ('agent', ?, ?, ?, ?, 1, 0, ?, 1, 1, 1)`,
    );
    const me = a.ben.who.id;
    // At once: a write of each by itself would hold this process up until its connections close.
    transaction(db, () => {
      for (let n = 1; n < 997; n++)
        insert.run(agentUid(me, rule(n)), own, me, me, JSON.stringify({ ...rule(n), at: 5 }));
    });
    expect(await push(997, 202)).toMatchObject({ ok: true });
    expect(await push(998, 203)).toEqual({
      ok: false,
      opId: expect.any(String) as string,
      error: 'Your MyPi has 1000 rules, which is the most. Change one of them.',
    });
    expect(await push(5, 204)).toMatchObject({ ok: true });
    expect(await push(0, 205)).toMatchObject({ ok: true, record: { deleted: false } });
    // His notes are no rules: they go on.
    const kept = await a.ben.v1<{ results: PushResult[] }>('POST', 'push', {
      ops: [
        op(own, { kind: 'note', uid: 'n_about_me', patch: note('Prefers tabs', { scope: '' }) }),
      ],
    });
    expect(kept.body.results[0]).toMatchObject({ ok: true });
    // The rules are parsed once for the next claims, whoever asks, and again after a change.
    const id = await asked();
    const parse = vi.spyOn(JSON, 'parse');
    const parsed = async () => {
      parse.mockClear();
      const res = await a.ben.claim(id, { stamp: 300, rules: '0'.repeat(64) });
      expect(code(res)).toEqual([409, 'old-rules']);
      return parse.mock.calls.filter(([text]) => String(text).includes('github.com/acme/p')).length;
    };
    expect(await parsed()).toBeGreaterThan(990);
    expect(await parsed()).toBe(0);
    await push(5, 206);
    expect(await parsed()).toBeGreaterThan(990);
    expect(await parsed()).toBe(0);
  }, 60_000);

  it('someone whose rules do not sync here: the print that came with the newest stamp', async () => {
    // Chen's computers do not sync notes about Chen: this server holds no rule of theirs.
    const desk = new Computer(server, a.chen.who, a.chen.second().token);
    desk.set({ what: 'page', text: 'I test.' }, 100);
    await desk.put(a.team, {});
    a.chen.set({ what: 'page', text: 'I test the API.' }, 200);
    await a.chen.put(a.team, {});
    const id = (await a.ann.ask(a.team, a.chen.who.id, 'What do you test?')).body.id;
    expect(code(await desk.claim(id))).toEqual([409, 'old-rules']);
    expect(code(await desk.claim(id, { stamp: 200, rules: desk.print }))).toEqual([
      409,
      'old-rules',
    ]);
    expect((await a.chen.claim(id)).status).toBe(200);
    // The rules behind it are not known here, so its word is taken for what they open.
    const answer = await a.chen.answer(id, 'The API.', { sources: [{ kind: 'own' }] });
    expect(answer.status).toBe(200);
  });
});

describe('what a claim says the asker reads', () => {
  it('the projects of this team that both are in, and the handbook when the asker reads it', async () => {
    const { db } = server.ctx;
    const handbook = (await a.dara.v1<{ id: string }>('POST', `teams/${a.team}/handbook`, {})).body
      .id;
    const reads = async (who: Computer) => {
      const id = (await who.ask(a.team, a.ben.who.id, 'Hi')).body.id;
      return (await a.ben.claim(id)).body.reads.sort();
    };
    // Chen is in Ben's project. Ann is in one of her own, which Ben cannot see: he hears nothing of
    // it. Each has a project here, so each reads the handbook.
    expect(await reads(a.chen)).toEqual([a.api, handbook].sort());
    expect(await reads(a.ann)).toEqual([handbook]);
    // Dara owns the team, and is in no project: owners read the handbook.
    expect(await reads(a.dara)).toEqual([handbook]);
    // A member of the team with no project does not.
    db.prepare('DELETE FROM members WHERE project = ? AND user = ?').run(a.api, a.chen.who.id);
    expect(await reads(a.chen)).toEqual([]);
    // Never a project of another team that they share.
    const other = (await a.ann.v1<{ id: string }>('POST', 'teams', { name: 'Side job' })).body.id;
    await a.ann.v1('POST', 'projects', { name: 'x', remote: 'github.com/side/x', team: other });
    db.prepare("INSERT INTO team_members VALUES (?, ?, 'member', 1)").run(other, a.ben.who.id);
    db.prepare(
      "INSERT INTO members(project, user, role, joined) SELECT id, ?, 'member', 1 FROM projects WHERE team = ?",
    ).run(a.ben.who.id, other);
    expect(await reads(a.ann)).toEqual([handbook]);
  });

  it('ends when that changes: what was written for someone in the project is not for who left it', async () => {
    const { db } = server.ctx;
    await a.share('n_late_note', 'Only for people of api.');
    const source = { kind: 'note', uid: 'n_late_note', project: 'api', at: 1 } as const;
    const said = { sources: [{ ...source, text: 'Only for people of api.' }] };
    // Also where no rules are here to say what may go to whom: then his computer's word is all.
    for (const synced of [true, false]) {
      if (!synced) db.exec("DELETE FROM records WHERE kind = 'agent'");
      for (const leave of [
        () => a.ben.v1('DELETE', `projects/${a.api}/members/${a.chen.who.id}`),
        () => a.chen.v1('DELETE', `projects/${a.api}/members/me`),
        () => db.prepare('DELETE FROM members WHERE user = ?').run(a.chen.who.id),
      ]) {
        db.prepare(
          "INSERT OR IGNORE INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)",
        ).run(a.api, a.chen.who.id);
        const id = (await a.chen.ask(a.team, a.ben.who.id, 'What is it?')).body.id;
        expect((await a.ben.claim(id)).body.reads).toContain(a.api);
        await leave();
        expect(code(await a.ben.answer(id, 'This.', said))).toEqual([409, 'moved-on']);
        expect((await a.chen.read(id)).body).toMatchObject({ state: 'waiting', messages: [{}] });
        // He asks again what Chen reads, and is told.
        expect((await a.ben.claim(id)).body.reads).not.toContain(a.api);
      }
    }
    // Someone who left the team has no thread there at all.
    const id = (await a.chen.ask(a.team, a.ben.who.id, 'And now?')).body.id;
    await a.ben.claim(id);
    await a.dara.v1('DELETE', `teams/${a.team}/members/${a.chen.who.id}`);
    expect((await a.ben.answer(id, 'This.', said)).status).toBe(404);
  });
});

describe('on a team server, where nobody has a project of their own', () => {
  it('works by the print that came with the newest stamp, on the computer that sent it', async () => {
    const team = await testServer(join(dir.path, 'team'));
    try {
      const { db } = team.ctx;
      const join1 = async (name: string, admin = false) => {
        const data = openDb(join(dir.path, 'team', 'server'));
        const { token } = createInvite(data, { admin, by: null });
        data.close();
        const email = `${name.toLowerCase()}@example.com`;
        const joined = await joinWithAccount(`${team.base}/i/${token}`, { name, email });
        const id = String(
          (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id,
        );
        return new Computer(team, { name, email, id, ...joined });
      };
      const [ann, ben] = [await join1('Ann', true), await join1('Ben')];
      const info = (await ann.v1<{ features: string[] }>('GET', 'info')).body.features;
      expect(info).toContain('threads');
      expect(info).not.toContain('agent-page');
      const desk = ben.second();
      desk.set({ what: 'team', team: 't_org', on: true, ...TEAM }, 100);
      await desk.put('t_org', {});
      ben.set({ what: 'team', team: 't_org', on: true, ...TEAM }, 200);
      await ben.put('t_org', {});
      expect(
        (await ann.v1<TeamAgentsAnswer>('GET', 'teams/org/agents')).body.people.map((p) => [
          p.name,
          p.on,
        ]),
      ).toEqual([
        ['Ann', false],
        ['Ben', true],
      ]);
      const id = (await ann.ask('org', ben.who.id, 'Which port?')).body.id;
      expect(code(await desk.claim(id))).toEqual([409, 'old-rules']);
      const claim = await ben.v1<ClaimAnswer>('POST', `threads/${id}/claim`, {
        stamp: ben.stamp,
        rules: ben.print,
      });
      expect(claim.body.reads).toEqual([]);
      const answer = await ben.answer(id, 'It uses 8080.', { sources: [{ kind: 'own' }] });
      expect(answer.body.state).toBe('answered');
      expect((await ann.app<ThreadDetail>('GET', `threads/${id}`)).body.state).toBe('answered');
    } finally {
      await team.close();
    }
  });
});
