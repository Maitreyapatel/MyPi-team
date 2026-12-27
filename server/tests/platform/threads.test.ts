// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  firstMessageId,
  mayMove,
  messageProblem,
  seenProblem,
  THREAD_KINDS,
  THREAD_LIMITS,
  THREAD_STATES,
  threadBodyProblem,
  type TeamAgentsAnswer,
  type ThreadActor,
  type ThreadDetail,
  type ThreadSource,
  type ThreadsAnswer,
} from '@mypi/protocol';
import { NO_THREAD, THREAD_PAGE } from '../../packages/platform/src/thread-store.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import {
  acme,
  messageId,
  threadId,
  type Acme,
  type Computer,
  type Refusal,
} from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// Threads between two people of a team, through their MyPis (0.35, STEP3 A5): the routes, for
// computers and for the dashboard. Who may answer as someone's MyPi is in thread-claims.test.ts;
// leaving, deleting, restoring and the sums are in thread-lifecycle.test.ts.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
/** Something in the shape of a key, made for this run. */
const KEY = `sk-ant-${randomBytes(12).toString('hex')}`;
const ASK = 'Which port does the API use?\nI need it for the proxy.';
/** Ann asks Ben. */
const asked = async (extra: object = {}) =>
  (await a.ann.ask(a.team, a.ben.who.id, ASK, extra)).body.id;
const TABLES = [
  ...['threads', 'thread_messages', 'thread_taken', 'thread_claims', 'thread_counts'],
  ...['team_agents', 'thread_gone'],
];
const kept = () =>
  JSON.stringify(
    [...TABLES, 'thread_weeks'].map((table) =>
      server.ctx.db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    ),
  );

describe('the case: Ann does UI, Ben does backend, and they share no project', () => {
  it('a question goes out, is answered by Ben’s MyPi, asked again, passed on and answered by Ben', async () => {
    await a.share('n_port', 'The API listens on port 8080');
    const [anns, bens, chens] = await Promise.all([
      a.ann.events(),
      a.ben.events(),
      a.chen.events(),
    ]);
    const id = threadId();
    const started = await a.ann.ask(a.team, a.ben.who.id, ASK, { id });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      id,
      team: a.team,
      asker: a.ann.who.id,
      owner: a.ben.who.id,
      askerName: 'Ann',
      ownerName: 'Ben',
      kind: 'ask',
      project: null,
      title: 'Which port does the API use?',
      state: 'waiting',
      messages: [
        { id: firstMessageId(id), author: a.ann.who.id, via: 'person', text: ASK, sources: [] },
      ],
    });
    // Both people hear of it, by its id and nothing else. No teammate does.
    for (const stream of [anns, bens]) expect((await stream.next('thread')).data).toEqual({ id });
    const claim = await a.ben.claim(id);
    expect(claim.status).toBe(200);
    expect(claim.body.until).toBeGreaterThan(Date.now() + THREAD_LIMITS.claimMs - 60_000);
    // Ann shares no project with Ben.
    expect(claim.body.reads).toEqual([]);
    const answered = await a.ben.answer(id, 'It uses 8080.');
    expect(answered.body).toMatchObject({
      state: 'answered',
      messages: [{ via: 'person' }, { author: a.ben.who.id, via: 'mypi', text: 'It uses 8080.' }],
    });
    // The asker writes again: it waits for Ben's computer again.
    const more = await a.ann.say(id, 'And in the tests?');
    expect(more.body.state).toBe('waiting');
    expect((await a.ben.claim(id)).status).toBe(200);
    const passed = await a.ben.move(id, 'waiting', 'passed');
    expect(passed.body.state).toBe('passed');
    // Ben answers in his own words, on the dashboard.
    const own = await a.ben.app<ThreadDetail>('POST', `threads/${id}/messages`, {
      id: messageId(),
      text: 'A free one, each time.',
      via: 'person',
    });
    expect(own.body.state).toBe('answered');
    const read = (await a.ann.read(id)).body;
    expect(read.messages.map((m) => [m.author === a.ben.who.id ? 'Ben' : 'Ann', m.via])).toEqual([
      ['Ann', 'person'],
      ['Ben', 'mypi'],
      ['Ann', 'person'],
      ['Ben', 'person'],
    ]);
    // Their order is the order they were said in, each a moment later than the one before.
    const times = read.messages.map((m) => m.at);
    expect([...new Set(times)].sort((x, y) => x - y)).toEqual(times);
    // The dashboard's page of it reads the same, and what it says of the thread for her.
    expect((await a.ann.app<ThreadDetail>('GET', `threads/${id}`)).body).toEqual({
      ...read,
      place: null,
      needsYou: false,
      unread: true,
    });
    expect((await a.ann.move(id, 'answered', 'closed')).body.state).toBe('closed');
    const after = await a.ben.say(id, 'One more thing');
    expect(after).toMatchObject({ status: 409, body: { error: { code: 'moved-on' } } });
    expect(chens.frames).toEqual([]);
    for (const stream of [anns, bens, chens]) await stream.close();
  });
});

describe('a thread is for its two people', () => {
  /** Every route of a thread on both sets, for some caller, with bodies that are right. */
  const calls = (id: string, message: string, who: Computer): [string, string, unknown][] => [
    ['GET', `threads/${id}`, undefined],
    ['POST', `threads/${id}/messages`, { id: messageId(), text: 'Hello', via: 'person' }],
    ['POST', `threads/${id}/messages`, { id: messageId(), text: 'Hello', via: 'mypi' }],
    ['POST', `threads/${id}/messages`, { id: firstMessageId(id), text: ASK, via: 'person' }],
    ['POST', `threads/${id}/messages`, { nonsense: true }],
    ['POST', `threads/${id}/claim`, { stamp: who.stamp, rules: who.print }],
    ['POST', `threads/${id}/claim`, {}],
    ['POST', `threads/${id}/state`, { from: 'waiting', state: 'closed' }],
    ['POST', `threads/${id}/state`, { from: 'answered', state: 'closed' }],
    ['POST', `threads/${id}/state`, {}],
    ['POST', `threads/${id}/seen`, { seq: 1 }],
    ['POST', `threads/${id}/seen`, {}],
    ['DELETE', `threads/${id}/messages/${message}`, undefined],
    ['DELETE', `threads/${id}`, undefined],
  ];

  it('the team’s owner, a teammate in the project, a guest and an outsider learn nothing', async () => {
    const id = await asked({ project: 'github.com/acme/api' });
    await a.ben.claim(id);
    const { messages } = (await a.ben.answer(id, 'It uses 8080.')).body;
    // An operator of the server has a page of its own, and no thread on it either.
    server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(a.dara.who.id);
    const before = kept();
    const nothing = threadId();
    for (const who of [a.chen, a.dara, a.gus, a.eve]) {
      const stream = await who.events();
      const real = calls(id, messages[1]!.id, who);
      const none = calls(nothing, messages[1]!.id, who);
      for (const [i, [method, path, body]] of real.entries())
        for (const via of ['v1', 'app'] as const) {
          const theirs = await who[via]<Refusal>(method, path, body);
          // Exactly what a thread that does not exist gives, whatever else is wrong with the call.
          const [, other, same] = none[i]!;
          const missing = await who[via]<Refusal>(method, other, same);
          expect(theirs, `${who.who.name} ${via} ${method} ${path}`).toEqual(missing);
          expect(theirs.status).toBe(404);
        }
      for (const list of [await who.list(), await who.app<ThreadsAnswer>('GET', 'threads')])
        expect(list.body).toMatchObject({ threads: [], gone: [], cursor: 0, more: false });
      // Nothing else they can read says that there is one.
      const pages = ['today', 'inbox', 'account/export', `teams/${a.team}`, 'admin/overview'];
      for (const path of [...pages, `projects/${a.api}/activity`, `teams/${a.team}/export`]) {
        const page = await who.app('GET', path);
        for (const word of [id, 'Which port', 'It uses 8080', 'thread.'])
          expect(page.text, `${who.who.name} ${path}`).not.toContain(word);
      }
      const activity = await who.v1('GET', `activity?project=${a.api}`);
      expect(JSON.stringify(activity.body)).not.toContain('thread');
      expect(stream.frames).toEqual([]);
      await stream.close();
    }
    expect(kept()).toBe(before);
    expect((await a.ann.app<Refusal>('GET', `threads/${nothing}`)).body.error.message).toBe(
      NO_THREAD,
    );
  });

  it('starting one with an id that someone else’s thread has says nothing of that thread', async () => {
    const id = await asked();
    const before = (await a.ann.read(id)).body;
    a.ann.set({ what: 'page', text: 'I do UI.' });
    await a.ann.put(a.team, {});
    const streams = await Promise.all([a.ann.events(), a.ben.events()]);
    // Chen was shown the id somewhere. To Ben or to Ann, whose thread it is, the answer is what any
    // other id gets.
    const plain = ({ body }: { body: ThreadDetail }) => ({
      ...body,
      ...{ id: '', created: 0, updated: 0, seq: 0 },
      messages: body.messages.map((m) => ({ ...m, id: '', at: 0 })),
    });
    const words = 'Is this one taken?';
    for (const to of [a.ben, a.ann]) {
      const taken = await a.chen.ask(a.team, to.who.id, words, { id });
      const free = await a.chen.ask(a.team, to.who.id, words);
      expect([taken.status, free.status]).toEqual([200, 200]);
      expect(taken.body.id).toBe(id);
      expect(plain(taken)).toEqual(plain(free));
      expect(plain(await a.chen.read(id))).toEqual(plain(await a.chen.read(free.body.id)));
      // To Ann and Ben nothing changed: the thread by that id is theirs, once, and as it was.
      for (const who of [a.ann, a.ben]) {
        expect((await who.read(id)).body).toEqual(before);
        const listed = (await who.list()).body.threads.filter((t) => t.id === id);
        expect(listed).toEqual([before]);
      }
      expect((await a.chen.say(id, 'Hello?')).body).toMatchObject({ state: 'waiting' });
      // Chen deletes theirs. Ann's and Ben's stays, and their computers drop nothing.
      expect((await a.chen.v1('DELETE', `threads/${id}`)).status).toBe(200);
      expect((await a.chen.list()).body.gone).toEqual([id]);
      for (const who of [a.ann, a.ben]) expect((await who.list()).body.gone).toEqual([]);
      server.ctx.db.prepare('DELETE FROM thread_gone').run();
      expect((await a.chen.v1('DELETE', `threads/${free.body.id}`)).status).toBe(200);
      server.ctx.db.prepare('DELETE FROM thread_gone').run();
    }
    expect((await a.ben.claim(id)).status).toBe(200);
    expect((await a.ben.answer(id, 'It uses 8080.')).body.state).toBe('answered');
    // Their computers heard of the threads that reached them, and of that one only at the answer.
    for (const stream of streams) {
      await stream.next('thread', (data) => data.id === id);
      expect(stream.frames.filter((f) => f.data.id === id)).toHaveLength(1);
      await stream.close();
    }
    // Once theirs is deleted, the id is still no way to reach them, or to learn that it was used.
    await a.ann.v1('DELETE', `threads/${id}`);
    expect((await a.chen.ask(a.team, a.ben.who.id, words, { id })).status).toBe(200);
    expect((await a.ben.list()).body).toMatchObject({ threads: [], gone: [id] });
    expect((await a.ben.read(id)).status).toBe(404);
  });

  it('is gone for someone who left the team, and for the one who stays', async () => {
    const id = await asked();
    expect((await a.ann.v1('DELETE', `teams/${a.team}/members/me`)).status).toBe(200);
    for (const who of [a.ann, a.ben]) {
      expect(await who.read(id)).toEqual({ status: 404, body: { error: { message: NO_THREAD } } });
      expect((await who.list()).body).toMatchObject({ threads: [], gone: [id] });
    }
  });
});

describe('starting a thread', () => {
  const refusal = (res: { status: number; body: Refusal }) => [
    res.status,
    res.body.error.message,
    ...(res.body.error.code ? [res.body.error.code] : []),
  ];

  it('needs the other person’s MyPi to be on in that team, and to take work for a request', async () => {
    const chen = a.chen.who.id;
    const off =
      "Chen's MyPi is not answering in this team yet. Chen turns it on with `mypi team agent on`.";
    expect(refusal(await a.ann.ask(a.team, chen, 'Hi'))).toEqual([409, off, 'off']);
    a.chen.set({ what: 'page', text: 'I test.' });
    await a.chen.put(a.team, { work: false });
    expect((await a.ann.ask(a.team, chen, 'Hi')).status).toBe(200);
    expect(refusal(await a.ann.ask(a.team, chen, 'Please do it', { kind: 'work' }))).toEqual([
      409,
      "Chen's MyPi does not take on work in this team.",
      'off',
    ]);
    await a.chen.put(a.team, { on: false });
    expect(refusal(await a.ann.ask(a.team, chen, 'Hi'))).toEqual([409, off, 'off']);
    // An account that was signed out for good answers nobody.
    server.ctx.db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(a.ben.who.id);
    expect((await a.ann.ask(a.team, a.ben.who.id, 'Hi')).body.error.code).toBe('off');
  });

  it('is between two members of the team: not a guest, not someone outside, not oneself', async () => {
    await a.gus.put(a.team, {}); // not a member of the team: no switch there
    for (const to of [a.gus, a.eve])
      expect(refusal(await a.ann.ask(a.team, to.who.id, 'Hi'))).toEqual([
        404,
        'That person is not in this team.',
      ]);
    expect(refusal(await a.ann.ask(a.team, a.ann.who.id, 'Hi'))).toEqual([
      400,
      'That is you. Choose a teammate.',
    ]);
    for (const who of [a.gus, a.eve])
      for (const key of [a.team, a.slug])
        expect(refusal(await who.ask(key, a.ben.who.id, 'Hi'))).toEqual([
          404,
          'No such team, or you are not in it.',
        ]);
    // A private workspace has nobody to ask.
    const own = (await a.ann.v1<{ id: string; personal: boolean }[]>('GET', 'teams')).body.find(
      (t) => t.personal,
    )!;
    expect((await a.ann.ask(own.id, a.ben.who.id, 'Hi')).status).toBe(409);
    expect((await a.ann.v1('GET', `teams/${own.id}/agents`)).status).toBe(409);
  });

  it('the same one sent again changes nothing; the same id with other words is refused', async () => {
    const id = await asked();
    const before = kept();
    const seq = (await a.ann.read(id)).body.seq;
    const again = await a.ann.ask(a.team, a.ben.who.id, ASK, { id });
    expect(again).toMatchObject({ status: 200, body: { id, seq } });
    const page = await a.ann.app<ThreadDetail>('POST', `teams/${a.team}/threads`, {
      id,
      to: a.ben.who.id,
      kind: 'ask',
      text: ASK,
    });
    expect(page.body).toEqual(again.body);
    for (const other of [
      await a.ann.ask(a.team, a.ben.who.id, 'Another question', { id }),
      await a.ann.ask(a.team, a.ben.who.id, ASK, { id, kind: 'work' }),
      await a.ann.ask(a.team, a.ben.who.id, ASK, { id, project: 'github.com/acme/api' }),
      // Ben was asked in it: he cannot begin another by the same id either.
      await a.ben.ask(a.team, a.ann.who.id, ASK, { id }),
    ])
      expect(other.status).toBe(409);
    expect(kept()).toBe(before);
  });

  it('a project the asker cannot see is taken as they named it, and no answer says whether it exists', async () => {
    const known = 'github.com/acme/api'; // Ben's: Ann is not in it
    const unknown = 'github.com/acme/nothing';
    const answers = [];
    for (const project of [known, unknown, `handbook:${a.team}`]) {
      const res = await a.ann.ask(a.team, a.ben.who.id, ASK, { project });
      expect(res.status).toBe(200);
      expect(res.body.project).toBe(project);
      expect((await a.ann.read(res.body.id)).body.project).toBe(project);
      answers.push(res.body);
    }
    // Apart from ids, times and the name Ann gave, the two answers are one.
    const plain = answers.map((t) => ({
      ...t,
      ...{ id: '', project: '', created: 0, updated: 0, seq: 0 },
      messages: t.messages.map((m) => ({ ...m, id: '', at: 0 })),
    }));
    expect(plain[0]).toEqual(plain[1]);
    // Ben's computer looks there only when it is a project of this team that he is in.
    const [api, nothing, handbook] = await Promise.all(
      answers.map(async (t) => (await a.ben.read(t.id)).body.project),
    );
    expect([api, nothing, handbook]).toEqual([known, null, null]);
    // A project of the team that Ben is not in is no more known to him.
    const web = 'github.com/acme/web';
    a.chen.set({ what: 'page', text: 'I test.' });
    await a.chen.put(a.team, {});
    const byDara = (await a.dara.ask(a.team, a.ben.who.id, ASK, { project: web })).body;
    expect(byDara.project).toBe(web);
    expect((await a.ben.read(byDara.id)).body.project).toBeNull();
    // Ann is in that one, so she may be told that Ben is not.
    expect(refusal(await a.ann.ask(a.team, a.ben.who.id, ASK, { project: web }))).toEqual([
      400,
      'Ben is not in that project. Choose another, or leave it out.',
    ]);
    // Ann's own project of the same name in her private workspace changes nothing of this.
    await a.ann.v1('POST', 'projects', { name: 'api', remote: known });
    expect((await a.ann.ask(a.team, a.ben.who.id, ASK, { project: known })).status).toBe(200);
  });

  it('refuses what the protocol refuses, in its words, a secret above all', async () => {
    const good = { id: threadId(), to: a.ben.who.id, kind: 'ask', text: ASK };
    for (const body of [
      { ...good, text: `Our key is ${KEY}.` },
      { ...good, text: 'x'.repeat(THREAD_LIMITS.text + 1) },
      { ...good, text: ' \n ' },
      { ...good, id: 'th_short' },
      { ...good, kind: 'chat' },
      { ...good, project: 'me:' },
      { ...good, title: 'mine' },
    ]) {
      const res = await a.ann.v1<Refusal>('POST', `teams/${a.team}/threads`, body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(res.body.error.message).toBe(threadBodyProblem(body));
      expect(JSON.stringify(res.body)).not.toContain(KEY);
    }
    expect(kept()).not.toContain(KEY);
    const most = await a.ann.ask(a.team, a.ben.who.id, '👍'.repeat(THREAD_LIMITS.text / 2));
    expect(most.status).toBe(200);
    expect(most.body.title.length).toBeLessThanOrEqual(THREAD_LIMITS.title);
  });

  it('30 an hour and 300 a day for one person, deleted ones counted, a repeat not', async () => {
    const { db } = server.ctx;
    const first = await asked();
    for (let i = 1; i < THREAD_LIMITS.perHour; i++) await asked();
    const full = await a.ann.ask(a.team, a.ben.who.id, ASK);
    expect(full.status).toBe(429);
    // Deleting makes no room, and sending one again takes none.
    await a.ann.v1('DELETE', `threads/${first}`);
    expect((await a.ann.ask(a.team, a.ben.who.id, ASK)).status).toBe(429);
    const last = (await a.ann.list()).body.threads.at(-1)!.id;
    expect((await a.ann.ask(a.team, a.ben.who.id, ASK, { id: last })).status).toBe(200);
    // Another person's count is their own.
    expect((await a.chen.ask(a.team, a.ben.who.id, ASK)).status).toBe(200);
    // An hour on there is room again, until the day is full.
    const hour = 3_600_000;
    db.prepare('UPDATE threads SET created = created - ?').run(hour + 1000);
    db.prepare('UPDATE thread_gone SET started = started - ?').run(hour + 1000);
    expect((await a.ann.ask(a.team, a.ben.who.id, ASK)).status).toBe(200);
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO thread_gone(user, id, seq, started) SELECT ?, 'th_old' || i, i, ? FROM n`,
    ).run(THREAD_LIMITS.perDay - 31, a.ann.who.id, Date.now() - 2 * hour);
    expect((await a.ann.ask(a.team, a.ben.who.id, ASK)).status).toBe(429);
  });
});

describe('writing in a thread', () => {
  it('the same message twice is there once; the same id with other words is refused', async () => {
    const id = await asked();
    const message = { id: messageId(), text: 'It is urgent.' };
    const first = (await a.ann.say(id, message.text, message)).body;
    const again = await a.ann.say(id, message.text, message);
    expect(again).toEqual({ status: 200, body: first });
    expect(first.messages).toHaveLength(2);
    for (const other of [
      await a.ann.say(id, 'Other words', { id: message.id }),
      // Ben cannot put his words under Ann's id, nor change hers.
      await a.ben.say(id, message.text, { id: message.id }),
      await a.ben.say(id, 'No rush', { id: firstMessageId(id) }),
    ])
      expect(other.status).toBe(409);
    expect((await a.ann.read(id)).body).toEqual(first);
    // A message's id is its thread's: the same one in another thread is no matter.
    const second = await asked();
    expect((await a.ann.say(second, 'Elsewhere', { id: message.id })).status).toBe(200);
  });

  it('refuses what the protocol refuses, and more than 200 messages', async () => {
    const id = await asked();
    const good = { id: messageId(), text: 'Hello', via: 'person' };
    const note = { kind: 'note', uid: 'n', project: 'api', text: 'x', at: 1 };
    for (const body of [
      { ...good, text: `Our key is ${KEY}.` },
      { ...good, text: 'x'.repeat(THREAD_LIMITS.text + 1) },
      { ...good, via: 'robot' },
      { ...good, sources: [note] },
      { ...good, sources: [{ kind: 'own', text: 'a private note' }] },
      { ...good, state: 'answered' },
    ]) {
      const res = await a.ann.v1<Refusal>('POST', `threads/${id}/messages`, body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(res.body.error.message).toBe(messageProblem(body, 'asker'));
    }
    const { db } = server.ctx;
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO thread_messages(thread, id, author, via, body, at)
       SELECT (SELECT key FROM threads WHERE id = ?), 'tm_' || i, ?, 'person', 'x', 9e15 + i FROM n`,
    ).run(THREAD_LIMITS.messages - 2, id, a.ann.who.id);
    expect((await a.ann.say(id, 'The last one')).status).toBe(200);
    const full = await a.ann.say(id, 'One too many');
    expect(full).toMatchObject({
      status: 409,
      body: { error: { message: 'A thread has at most 200 messages. Start a new one.' } },
    });
  });

  it('an asker cannot write to a MyPi that was turned off since; its person still can', async () => {
    const id = await asked();
    a.ben.set({ what: 'team', team: a.team, on: false, answers: true, code: true, work: true });
    await a.ben.put(a.team, { on: false });
    const res = await a.ann.say(id, 'Still there?');
    expect(res).toMatchObject({ status: 409, body: { error: { code: 'off' } } });
    expect(res.body.error.message).toBe("Ben's MyPi is not answering in this team now.");
    expect((await a.ben.say(id, 'Ask me in person.')).body.state).toBe('answered');
    expect((await a.ann.move(id, 'answered', 'closed')).status).toBe(200);
  });

  it('nobody but the asked person’s computer writes as their MyPi', async () => {
    const id = await asked();
    await a.ben.claim(id);
    const body = { id: messageId(), text: 'It uses 8080.', via: 'mypi' };
    const forged = [
      await a.ann.v1<Refusal>('POST', `threads/${id}/messages`, body),
      await a.ann.app<Refusal>('POST', `threads/${id}/messages`, body),
      // Ben's own browser is Ben, never his MyPi.
      await a.ben.app<Refusal>('POST', `threads/${id}/messages`, {
        ...body,
        sources: [{ kind: 'page' }],
      }),
    ];
    for (const res of forged) expect(res.status).toBe(403);
    expect((await a.ann.read(id)).body.messages).toHaveLength(1);
    // And no page claims a thread, or changes the switch.
    for (const [method, path] of [
      ['POST', `threads/${id}/claim`],
      ['PUT', `teams/${a.team}/agent`],
    ] as const)
      expect((await a.ben.app(method, path, {})).status).toBe(404);
  });
});

describe('text that is not whole', () => {
  it('half of a character is refused, in a question, a message, a source and a page', async () => {
    const half = 'cut \ud83d here';
    const before = kept();
    expect((await a.ann.ask(a.team, a.ben.who.id, half)).status).toBe(400);
    expect(kept()).toBe(before);
    const id = await asked();
    const words = 'The text holds half of a character. Write it again.';
    for (const [who, text, sources] of [
      [a.ann, half, []],
      [a.ben, half, []],
      [a.ben, 'Fine', [{ kind: 'file', path: `src/\udc00.ts` }]],
    ] as [Computer, string, ThreadSource[]][])
      expect(await who.say(id, text, { sources })).toMatchObject({
        status: 400,
        body: { error: { message: words } },
      });
    a.ben.set({ what: 'page', text: half });
    await expect(a.ben.sync()).rejects.toThrow(words);
    // A whole one is as good as any letter, and sent twice it is there once.
    const one = { id: messageId() };
    for (let i = 0; i < 2; i++) expect((await a.ann.say(id, 'Go 🚀', one)).status).toBe(200);
    expect((await a.ann.read(id)).body.messages.map((m) => m.text)).toEqual([ASK, 'Go 🚀']);
  });
});

describe('what an answer came from', () => {
  const quote = (uid: string, text: string, more: object = {}): ThreadSource => ({
    kind: 'note',
    uid,
    project: 'api',
    text,
    at: 1,
    ...more,
  });
  const PORT = 'The API listens on port 8080';
  const project = (use: 'people' | 'team' | 'ask' | 'never', key = 'github.com/acme/api') =>
    ({ what: 'project', project: key, use }) as const;
  /** Ben changes his rules, his computer syncs, and answers a new question from `who`. */
  const answerTo = async (who: Computer, sources: ThreadSource[], via: 'mypi' | 'person') => {
    await a.ben.sync();
    await a.ben.put(a.team, {});
    const id = (await who.ask(a.team, a.ben.who.id, ASK)).body.id;
    if (via === 'mypi') expect((await a.ben.claim(id)).status).toBe(200);
    return a.ben.say(id, 'It uses 8080.', { via, sources });
  };

  it('a shared note is quoted as the team has it, with its own project and date', async () => {
    await a.share('n_port', PORT);
    const row = server.ctx.db.prepare("SELECT data FROM records WHERE uid = 'n_port'").get()!;
    const { learned } = JSON.parse(String(row.data)) as { learned: number };
    // Chen is in the project. What Ben's computer says of its name and date is not kept.
    const res = await answerTo(
      a.chen,
      [quote('n_port', PORT, { project: 'My salary review is in March' })],
      'mypi',
    );
    expect(res.status).toBe(200);
    expect(res.body.messages[1]!.sources).toEqual([
      { kind: 'note', uid: 'n_port', project: 'api', text: PORT, at: learned },
    ]);
    expect(kept()).not.toContain('salary');
  });

  it('is never a note the team does not have, or has in other words, from either hand', async () => {
    await a.share('n_port', PORT);
    await a.share('n_gone', 'Deleted since');
    await a.ben.v1('POST', 'push', {
      ops: [{ opId: 'delete-gone', kind: 'note', uid: 'n_gone', project: a.api, deleted: true }],
    });
    await a.share('n_old', 'Retired since', a.api, { status: 'retired' });
    await a.share('n_held', 'From the web', a.api, { source: 'web' });
    await a.share('n_chen', 'Chen wrote this', a.api, {}, a.chen);
    const mine = await a.ben.v1<{ id: string }>('POST', 'projects', {
      name: 'diary',
      remote: 'github.com/acme/diary',
    });
    await a.share('n_diary', 'In my private workspace', mine.body.id);
    for (const source of [
      quote('n_port', 'My salary review is in March'),
      quote('n_gone', 'Deleted since'),
      quote('n_old', 'Retired since'),
      quote('n_held', 'From the web'),
      quote('n_chen', 'Chen wrote this'),
      quote('n_diary', 'In my private workspace'),
      quote('n_none', 'Never sent'),
    ])
      for (const via of ['mypi', 'person'] as const) {
        const res = await answerTo(a.chen, [source], via);
        expect(res.status, JSON.stringify(source)).toBe(400);
        expect(res.body.error.message).toBe(
          'A quoted note is not one you share with this team now. Sync, then try again.',
        );
      }
  });

  it('by itself, only what the rules this server holds open to that asker', async () => {
    await a.share('n_port', PORT);
    const note = [quote('n_port', PORT)];
    const [api, team] = ['github.com/acme/api', a.team];
    const allow = (person: string, more: object = {}) =>
      ({ what: 'allow', team, person, project: api, notes: true, about: false, ...more }) as const;
    const both = async () => [
      (await answerTo(a.chen, note, 'mypi')).status, // in the project
      (await answerTo(a.ann, note, 'mypi')).status, // in the team only
    ];
    // Each row of STEP3 A1's table, and then the exception made for one person.
    expect(await both()).toEqual([200, 400]);
    a.ben.set(project('people'));
    expect(await both()).toEqual([200, 400]);
    a.ben.set(project('team'));
    expect(await both()).toEqual([200, 200]);
    a.ben.set(project('ask'));
    expect(await both()).toEqual([400, 400]);
    a.ben.set(allow('people'));
    expect(await both()).toEqual([200, 400]);
    a.ben.set(allow(a.ann.who.id));
    expect(await both()).toEqual([200, 200]);
    a.ben.takeBack(allow('people'));
    expect(await both()).toEqual([400, 200]);
    a.ben.set(allow(a.ann.who.id, { notes: false, about: true }));
    expect(await both()).toEqual([400, 400]);
    a.ben.set(allow(a.ann.who.id));
    a.ben.set(project('never'));
    expect(await both()).toEqual([400, 400]);
    a.ben.takeBack(project('never'));
    expect(await both()).toEqual([200, 200]);
    // Ben sends it himself: he opened it by that.
    a.ben.set(project('ask'));
    a.ben.takeBack(allow(a.ann.who.id));
    expect(await both()).toEqual([400, 400]);
    expect((await answerTo(a.ann, note, 'person')).status).toBe(200);
  });

  it('by itself, no private note without a rule that opens one, no page there is not, no file', async () => {
    const more = {
      what: 'allow',
      team: a.team,
      person: a.ann.who.id,
      project: 'github.com/acme/api',
      notes: false,
      about: true,
    } as const;
    const alone = async (source: ThreadSource) => (await answerTo(a.ann, [source], 'mypi')).status;
    expect(await alone({ kind: 'own' })).toBe(400);
    a.ben.set(more);
    expect(await alone({ kind: 'own' })).toBe(200);
    // For everyone in a project: Ann is not in it.
    a.ben.takeBack(more);
    a.ben.set({ ...more, person: 'people' });
    expect(await alone({ kind: 'own' })).toBe(400);
    expect((await answerTo(a.chen, [{ kind: 'own' }], 'mypi')).status).toBe(200);
    // A rule for another team opens nothing here.
    a.ben.takeBack({ ...more, person: 'people' });
    a.ben.set({ ...more, team: 't_elsewhere' });
    expect(await alone({ kind: 'own' })).toBe(400);
    expect(await alone({ kind: 'page' })).toBe(200);
    a.ben.set({ what: 'page', text: '' });
    expect(await alone({ kind: 'page' })).toBe(400);
    // An answer that used code is always a draft (T23), and one with no source goes to the person.
    const file: ThreadSource = { kind: 'file', path: 'src/server.ts' };
    expect(await alone(file)).toBe(400);
    expect((await answerTo(a.ann, [], 'mypi')).status).toBe(400);
    const sent = await answerTo(a.ann, [file, { kind: 'own' }, { kind: 'page' }], 'person');
    expect(sent.body.messages[1]!.sources).toEqual([file, { kind: 'own' }, { kind: 'page' }]);
  });
});

describe('the moves of a thread', () => {
  it('are the protocol’s table, for each kind, state and caller', async () => {
    const { db } = server.ctx;
    const id = await asked();
    const set = db.prepare('UPDATE threads SET kind = ?, state = ? WHERE id = ?');
    const callers: [Computer, 'v1' | 'app', ThreadActor[]][] = [
      [a.ann, 'v1', ['asker']],
      [a.ann, 'app', ['asker']],
      [a.ben, 'app', ['owner']],
      [a.ben, 'v1', ['owner', 'computer']],
    ];
    let allowed = 0;
    for (const kind of THREAD_KINDS)
      for (const from of THREAD_STATES)
        for (const state of THREAD_STATES)
          for (const [who, via, actors] of callers) {
            set.run(kind, from, id);
            const res = await who[via]<ThreadDetail>('POST', `threads/${id}/state`, {
              from,
              state,
            });
            const where = `${kind}: ${actors.join()} from ${from} to ${state}`;
            // Those two say that there is a message: it moves the thread itself, and nothing else does.
            const alone = state !== 'proposed' && state !== 'answered';
            const may = mayMove(kind, from, state, actors) && alone;
            expect(res.status, where).toBe(
              may ? 200 : mayMove(kind, from, state, actors) ? 400 : 403,
            );
            expect((await who.read(id)).body.state, where).toBe(may ? state : from);
            allowed += Number(may);
          }
    expect(allowed).toBeGreaterThan(40);
    // An answer that is not there: nothing changes, and she reads of none.
    set.run('ask', 'waiting', id);
    const none = await a.ben.move(id, 'waiting', 'answered');
    expect(none).toMatchObject({
      status: 400,
      body: { error: { message: 'Write the answer: that moves the thread.' } },
    });
    expect((await a.ann.app<{ needs: object[] }>('GET', 'today')).body.needs).toEqual([]);
    // From a state the thread is not in, nothing moves, whatever the table says.
    set.run('ask', 'answered', id);
    const before = kept();
    const late = await a.ben.move(id, 'waiting', 'passed');
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'moved-on' } } });
    for (const body of [
      {},
      { from: 'answered' },
      { from: 'answered', state: 'done' },
      { state: 1 },
    ])
      expect((await a.ben.v1('POST', `threads/${id}/state`, body)).status).toBe(400);
    expect(kept()).toBe(before);
  }, 60_000);

  it('a request: only its person starts it, and it says where it is', async () => {
    const id = await asked({ kind: 'work' });
    await a.ben.claim(id);
    // A MyPi never answers a request by itself.
    expect(await a.ben.answer(id, 'Done.')).toMatchObject({
      status: 409,
      body: { error: { code: 'moved-on' } },
    });
    await a.ben.move(id, 'waiting', 'passed');
    expect((await a.ben.move(id, 'passed', 'declined')).body.state).toBe('declined');
    // What its person adds stands beside the state.
    expect((await a.ben.say(id, 'Not this week.')).body.state).toBe('declined');
    expect((await a.ann.say(id, 'Next week, then?')).body.state).toBe('waiting');
    await a.ben.move(id, 'waiting', 'passed');
    for (const [from, to] of [
      ['passed', 'working'],
      ['working', 'checked'],
    ] as const)
      expect((await a.ben.move(id, from, to)).body.state).toBe(to);
    expect((await a.ben.propose(id)).body.state).toBe('proposed');
    // While a run is at it, what the asker writes does not stop it.
    server.ctx.db.prepare("UPDATE threads SET state = 'working'").run();
    expect((await a.ann.say(id, 'Any news?')).body.state).toBe('working');
  });
});

describe('taking back and deleting', () => {
  it('each person takes back their own; an answer taken back is its person’s again', async () => {
    const id = await asked();
    const follow = messageId();
    await a.ann.say(id, 'My colleague waits too.', { id: follow });
    await a.ben.claim(id);
    const answer = messageId();
    await a.ben.answer(id, 'It uses 8080.', { id: answer });
    const path = (message: string) => `threads/${id}/messages/${message}`;
    expect((await a.ann.v1('DELETE', path(answer))).status).toBe(403);
    expect((await a.ben.v1('DELETE', path(follow))).status).toBe(403);
    expect((await a.ben.v1('DELETE', path(messageId()))).status).toBe(404);
    // Ben takes back what his MyPi said, on the dashboard. Ann reads that it went to him.
    const back = await a.ben.app<ThreadDetail>('DELETE', path(answer));
    expect(back.body).toMatchObject({ state: 'passed' });
    expect(back.text).not.toContain('8080');
    expect(kept()).not.toContain('It uses 8080');
    // Two answers: one taken back, the other stands.
    const [one, two] = [messageId(), messageId()];
    await a.ben.say(id, 'It uses 9090.', { id: one });
    await a.ben.say(id, 'No: 9091.', { id: two });
    expect((await a.ben.v1<ThreadDetail>('DELETE', path(one))).body.state).toBe('answered');
    expect((await a.ann.v1<ThreadDetail>('DELETE', path(follow))).body.messages).toHaveLength(2);
    // The question is what the thread is named after: the thread goes with it.
    const first = await a.ann.v1<Refusal>('DELETE', path(firstMessageId(id)));
    expect(first).toMatchObject({
      status: 409,
      body: {
        error: { message: 'The thread begins with this message. Delete the thread instead.' },
      },
    });
  });

  it('a follow-up its asker takes back leaves nothing to answer: the answer before it stands', async () => {
    const desk = a.ben.second();
    const waits = async () =>
      (await a.ben.app<{ needs: { id: string }[] }>('GET', 'today')).body.needs.length;
    for (const [where, mypi] of [
      ['waiting', true],
      ['passed', true],
      ['passed', false],
    ] as const) {
      const id = await asked();
      await a.ben.claim(id);
      await (mypi ? a.ben.answer(id, 'It uses 8080.') : a.ben.say(id, 'It uses 8080.'));
      await a.ann.look(id, 1e9);
      const [more, last] = [messageId(), messageId()];
      await a.ann.say(id, 'And in the tests?', { id: more });
      await a.ann.say(id, 'Or on staging?', { id: last });
      await a.ben.claim(id);
      if (where === 'passed') await a.ben.move(id, 'waiting', 'passed');
      const cursor = (await desk.list()).body.cursor;
      const drop = (message: string) =>
        a.ann.v1<ThreadDetail>('DELETE', `threads/${id}/messages/${message}`);
      // One of two: the other still waits for him.
      expect((await drop(last)).body.state).toBe(where);
      const back = (await drop(more)).body;
      expect(back).toMatchObject({ state: 'answered', messages: [{}, { text: 'It uses 8080.' }] });
      // It is no news to her, on any page, and Ben's Today is empty: his other computer, which was
      // off all the while, hears of the thread as it is now.
      expect(back.seen).toBe(back.seq);
      const hers = await a.ann.app<{ needs: object[] }>('GET', 'today');
      expect(hers.body.needs).toEqual([]);
      expect(await waits()).toBe(0);
      expect((await desk.list(cursor)).body.threads).toEqual([
        { ...back, seen: expect.any(Number) as number },
      ]);
      // Nobody is asked: what was being written has no question any more.
      expect(await desk.claim(id)).toMatchObject({ body: { error: { code: 'moved-on' } } });
      expect(await a.ben.answer(id, 'A free one.')).toMatchObject({
        body: { error: { code: 'moved-on' } },
      });
      // What he takes back himself is his again.
      const answer = back.messages[1]!.id;
      const his = await a.ben.v1<ThreadDetail>('DELETE', `threads/${id}/messages/${answer}`);
      expect(his.body.state).toBe('passed');
      expect(await waits()).toBe(1);
      await a.ben.v1('DELETE', `threads/${id}`);
    }
  });

  it('news she has not read stays news when she takes something back', async () => {
    const id = await asked();
    const more = { id: messageId() };
    await a.ann.say(id, 'I use the proxy.', more);
    await a.ann.look(id, 1e9);
    await a.ben.say(id, 'It uses 8080.');
    await a.ann.v1('DELETE', `threads/${id}/messages/${more.id}`);
    const page = await a.ann.app<{ unread: boolean; state: string }>('GET', `threads/${id}`);
    expect(page.body).toMatchObject({ state: 'answered', unread: true });
  });

  it('of work, only what is said moves: a run, its end and “not now” stay as they are', async () => {
    const { db } = server.ctx;
    const set = db.prepare('UPDATE threads SET state = ? WHERE id = ?');
    for (const state of ['working', 'checked', 'proposed', 'declined', 'failed', 'closed']) {
      const id = await asked({ kind: 'work' });
      const [hers, his] = [messageId(), messageId()];
      await a.ben.say(id, 'I can, after the release.', { id: his });
      await a.ann.say(id, 'Thanks!', { id: hers });
      set.run(state, id);
      for (const [who, message] of [
        [a.ann, hers],
        [a.ben, his],
      ] as const) {
        const res = await who.v1<ThreadDetail>('DELETE', `threads/${id}/messages/${message}`);
        expect(res.body.state, state).toBe(state);
      }
    }
    // A request he answered in words, and she wrote on and took it back.
    const id = await asked({ kind: 'work' });
    const more = { id: messageId() };
    await a.ben.say(id, 'I can, after the release.');
    await a.ann.say(id, 'And before it?', more);
    const back = await a.ann.v1<ThreadDetail>('DELETE', `threads/${id}/messages/${more.id}`);
    expect(back.body.state).toBe('answered');
    // Or wrote on after the pull request: the thread is where that message put it.
    set.run('checked', id);
    await a.ben.propose(id);
    const change = { id: messageId() };
    expect((await a.ann.say(id, 'Could it be grey?', change)).body.state).toBe('waiting');
    const again = await a.ann.v1<ThreadDetail>('DELETE', `threads/${id}/messages/${change.id}`);
    expect(again.body.state).toBe('proposed');
  });

  it('either person deletes a thread for both, and an old send does not bring it back', async () => {
    for (const [who, other] of [
      [a.ann, a.ben],
      [a.ben, a.ann],
    ] as const) {
      const id = await asked();
      await a.ben.claim(id);
      const cursor = (await other.list()).body.cursor;
      const stream = await other.events();
      expect(await who.v1('DELETE', `threads/${id}`)).toEqual({ status: 200, body: { ok: true } });
      expect((await stream.next('thread')).data).toEqual({ id });
      await stream.close();
      expect((await other.list(cursor)).body).toMatchObject({ threads: [], gone: [id] });
      expect((await other.v1('DELETE', `threads/${id}`)).status).toBe(404);
      expect((await a.ben.answer(id, 'Late')).status).toBe(404);
      const again = await a.ann.ask(a.team, a.ben.who.id, ASK, { id });
      expect(again.status).toBe(409);
    }
    // Not a word of it stays: only its id, for the computers that were off.
    expect(kept()).not.toContain('port');
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM thread_claims').get()).toEqual({
      n: 0,
    });
  });

  it('one sent again after it was taken back does not come back, whoever took it back where', async () => {
    const id = await asked();
    // Ann's computer sends it, and hears nothing. She takes it back on the dashboard, and then her
    // computer tries again.
    const late = { id: messageId() };
    await a.ann.say(id, 'Never mind the proxy.', late);
    await a.ann.app('DELETE', `threads/${id}/messages/${late.id}`);
    const before = kept();
    const { seq } = (await a.ann.read(id)).body;
    const again = await a.ann.say(id, 'Never mind the proxy.', late);
    // It answers as the first send did, with the thread as it is now.
    expect(again).toEqual({ status: 200, body: (await a.ann.read(id)).body });
    expect(again.body).toMatchObject({ seq, state: 'waiting', messages: [{ text: ASK }] });
    // An answer of Ben's MyPi that he took back: his computer, which holds nothing any more, is
    // not told that it was refused.
    await a.ben.claim(id);
    const answer = { id: messageId() };
    await a.ben.answer(id, 'It uses 8080.', answer);
    await a.ben.app('DELETE', `threads/${id}/messages/${answer.id}`);
    const stale = await a.ben.answer(id, 'It uses 8080.', answer);
    expect(stale).toMatchObject({ status: 200, body: { state: 'passed', messages: [{}] } });
    // The same in a closed thread. And nobody's words are taken for the other person's.
    await a.ann.move(id, 'passed', 'closed');
    expect((await a.ann.say(id, 'Never mind the proxy.', late)).status).toBe(200);
    expect((await a.ben.say(id, 'My own words', late)).status).toBe(409);
    expect((await a.ann.read(id)).body.messages).toHaveLength(1);
    // Nothing of what they said is kept, and in another thread the id is as good as any.
    expect(before).toContain(late.id);
    for (const word of ['Never mind', 'uses 8080']) expect(kept()).not.toContain(word);
    expect((await a.ann.say(await asked(), 'Elsewhere', late)).body.messages).toHaveLength(2);
  });
});

describe('how far each of the two has looked', () => {
  /** Whatever the other person can read of a thread, in every place there is. */
  const theirs = async (who: Computer, id: string, since: number) => {
    const { db } = server.ctx;
    return {
      read: await who.read(id),
      page: await who.app('GET', `threads/${id}`),
      list: await who.list(),
      since: await who.list(since),
      threads: (await who.app<{ threads: unknown }>('GET', 'account/export')).body.threads,
      log: db.prepare('SELECT COUNT(*) AS n FROM thread_log').get(),
      number: db.prepare('SELECT seq FROM thread_numbers WHERE user = ?').get(who.who.id),
    };
  };

  it('is the same on all your computers and pages, and never goes back or past the thread', async () => {
    const id = await asked();
    const { seq, seen } = (await a.ben.say(id, 'It uses 8080.')).body;
    expect(seen).toBe(0);
    const desk = a.ann.second();
    for (const [say, now] of [
      [seq - 1, seq - 1],
      [seq + 1000, seq],
      [seq, seq],
      [0, seq],
      [seq - 1, seq],
    ] as const)
      expect(await a.ann.look(id, say)).toEqual({ status: 200, body: { seen: now } });
    for (const read of [await desk.read(id), await a.ann.app<ThreadDetail>('GET', `threads/${id}`)])
      expect(read.body).toMatchObject({ seq, seen: seq });
    expect((await desk.list()).body.threads[0]!.seen).toBe(seq);
    // Said on a page of the dashboard it is the same.
    const next = (await a.ben.say(id, 'And 8081 in the tests.')).body.seq;
    expect((await a.ann.read(id)).body).toMatchObject({ seq: next, seen: seq });
    const page = await a.ann.app('POST', `threads/${id}/seen`, { seq: next });
    expect(page.body).toEqual({ seen: next });
    expect((await a.ann.read(id)).body.seen).toBe(next);
    for (const body of [{}, { seq: '5' }, { seq: -1 }, { seq: 1.5 }, { seq: 1, id }, { seen: 1 }])
      expect(await a.ann.v1<Refusal>('POST', `threads/${id}/seen`, body)).toMatchObject({
        status: 400,
        body: { error: { message: seenProblem(body) } },
      });
  });

  it('the other person never learns it: not by what they read, not by their live line', async () => {
    const id = await asked();
    await a.ben.say(id, 'It uses 8080.');
    for (const [who, other] of [
      [a.ann, a.ben],
      [a.ben, a.ann],
    ] as const) {
      const streams = await Promise.all([who.second().events(), other.events()]);
      const mine = (await who.read(id)).body;
      const { seq } = mine;
      const since = (await other.read(id)).body.seq - 1;
      const before = await theirs(other, id, since);
      expect((await who.look(id, seq)).body).toEqual({ seen: seq });
      // Your own other computers hear that there is something to read; it is no change of the thread.
      expect((await streams[0].next('thread')).data).toEqual({ id });
      expect((await who.read(id)).body).toEqual({ ...mine, seen: seq });
      expect((await who.list(seq)).body.threads).toEqual([]);
      expect(await theirs(other, id, since)).toEqual(before);
      // Looking again is no news for anyone.
      await who.look(id, seq);
      // Whatever they were told would have come before this.
      const word = await who.say(id, 'Thank you.');
      await streams[1].next('thread');
      await streams[0].next('thread', () => streams[0].frames.length > 1);
      expect(streams.map((stream) => stream.frames.length)).toEqual([2, 1]);
      await who.v1('DELETE', `threads/${id}/messages/${word.body.messages.at(-1)!.id}`);
      for (const stream of streams) await stream.close();
    }
    // Neither did it help Ann to look for Ben: each has a number of their own.
    const bens = (await a.ben.read(id)).body.seen;
    expect(bens).toBeGreaterThan(0);
    server.ctx.db.prepare('UPDATE threads SET asker_seen = 0').run();
    expect((await a.ann.read(id)).body.seen).toBe(0);
    expect((await a.ben.read(id)).body.seen).toBe(bens);
  });
});

describe('who takes what in a team', () => {
  it('lists its people by name, with what each one’s MyPi takes and nothing else', async () => {
    a.chen.set({ what: 'page', text: 'I test.' });
    await a.chen.put(a.team, { work: false });
    // Off, with every tick on: nobody hears of the ticks.
    a.ann.set({ what: 'page', text: 'I do UI.' });
    await a.ann.put(a.team, { on: false });
    const people = [
      { id: a.ann.who.id, name: 'Ann', on: false, answers: false, work: false },
      { id: a.ben.who.id, name: 'Ben', on: true, answers: true, work: true },
      { id: a.chen.who.id, name: 'Chen', on: true, answers: true, work: false },
      { id: a.dara.who.id, name: 'Dara', on: false, answers: false, work: false },
    ];
    for (const key of [a.team, a.slug]) {
      const res = await a.ann.v1<TeamAgentsAnswer>('GET', `teams/${key}/agents`);
      expect(res).toEqual({ status: 200, body: { people } });
      expect((await a.dara.app('GET', `teams/${key}/agents`)).body).toEqual({ people });
    }
    // Not when anyone was last here, and not the stamp or the print of their rules.
    for (const who of [a.gus, a.eve]) {
      expect((await who.v1('GET', `teams/${a.team}/agents`)).status).toBe(404);
      expect((await who.put(a.team, {})).status).toBe(404);
    }
  });
});

describe('the numbers of changes', () => {
  it('tell nobody that two others wrote to each other: not a pull, not a thread’s own', async () => {
    const newest = async (who: Computer) => {
      const { cursors } = (await who.v1<{ cursors: Record<string, number> }>('GET', 'pull')).body;
      return Math.max(...Object.values(cursors));
    };
    const others = [a.dara, a.chen, a.gus, a.eve];
    for (const who of [...others, a.ann, a.ben]) await who.v1('GET', 'me');
    const quiet = await Promise.all(others.map(newest));
    // Chen has a thread with Ann, and asks how it stands before and after.
    const hers = (await a.chen.ask(a.team, a.ben.who.id, 'Mine')).body;
    const at = async () => [
      (await a.chen.list()).body.cursor,
      (await a.chen.read(hers.id)).body.seq,
    ];
    const before = await at();
    // Everything Ann and Ben can do to a thread, and a hidden one that Ben never hears of.
    const id = await asked();
    await a.ben.claim(id);
    const answer = { id: messageId() };
    await a.ben.answer(id, 'It uses 8080.', answer);
    await a.ann.look(id, 1e9);
    await a.ann.say(id, 'And in the tests?');
    await a.ben.move(id, 'waiting', 'passed');
    await a.ben.v1('DELETE', `threads/${id}/messages/${answer.id}`);
    const work = await asked({ kind: 'work' });
    await a.ben.move(work, 'waiting', 'passed');
    await a.ann.v1('DELETE', `threads/${id}`);
    await a.ben.put(a.team, {});
    expect(await Promise.all(others.map(newest))).toEqual(quiet);
    expect(await at()).toEqual(before);
    const bens = (await a.ben.list()).body.cursor;
    await a.chen.put(a.team, {});
    a.ann.set({ what: 'page', text: 'I do UI.' });
    await a.ann.put(a.team, {});
    const hidden = await a.chen.ask(a.team, a.ann.who.id, 'Not for Ben', { id: threadId() });
    expect(hidden.status).toBe(200);
    expect((await a.ben.list()).body.cursor).toBe(bens);
    // Chen's own next change is one further, however much there was between the others.
    expect((await a.chen.say(hers.id, 'Still mine')).body.seq).toBe(before[0]! + 2);
  });

  it('someone who begins a thread with a known id learns nothing by the other person’s numbers', async () => {
    const id = await asked();
    const bens = (await a.ben.list()).body.cursor;
    const mine = await a.chen.ask(a.team, a.ben.who.id, 'Hello?', { id });
    expect(mine.status).toBe(200);
    await a.chen.say(id, 'Anyone?');
    expect((await a.ben.list()).body.cursor).toBe(bens);
    expect((await a.ben.say(id, 'Yes')).body.seq).toBe(bens + 1);
  });
});

describe('the list', () => {
  it('gives what changed since a cursor, on either side, page by page, with what was deleted', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await asked());
    a.ann.set({ what: 'page', text: 'I do UI.' });
    await a.ann.put(a.team, {});
    ids.push((await a.ben.ask(a.team, a.ann.who.id, 'Which colours?')).body.id);
    await a.ann.v1('DELETE', `threads/${ids[2]}`);
    await a.ann.say(ids[0]!, 'Still waiting');
    const all = (await a.ann.list()).body;
    // Oldest change first: the one written in last is last.
    expect(all.threads.map((t) => t.id)).toEqual([1, 3, 4, 5, 6, 0].map((i) => ids[i]));
    expect(all.gone).toEqual([ids[2]]);
    expect(all.more).toBe(false);
    expect(all.cursor).toBe(all.threads.at(-1)!.seq);
    expect(all.epoch).toMatch(/^[0-9a-f]{16}$/);
    // Nothing since: the cursor stays. A cursor that is no number starts from the beginning.
    expect((await a.ann.list(all.cursor)).body).toEqual({ ...all, threads: [], gone: [] });
    for (const bad of ['', 'x', '-5', '1e99'])
      expect((await a.ann.v1('GET', `threads?since=${bad}`)).body).toEqual(all);
    expect((await a.ann.app<ThreadsAnswer>('GET', `threads?since=0`)).body).toEqual(all);
    const limits = { ...THREAD_PAGE };
    try {
      for (const small of [{ threads: 2 }, { bytes: 1 }]) {
        Object.assign(THREAD_PAGE, limits, small);
        const seen: string[] = [];
        const gone: string[] = [];
        let since = 0;
        for (let more = true; more; ) {
          const page = (await a.ann.list(since)).body;
          expect(page.threads.length + page.gone!.length).toBeLessThanOrEqual(2);
          expect(page.cursor).toBeGreaterThan(since);
          seen.push(...page.threads.map((t) => t.id));
          gone.push(...page.gone!);
          ({ cursor: since, more } = page);
        }
        expect(seen).toEqual(all.threads.map((t) => t.id));
        expect(gone).toEqual([ids[2]]);
        expect(since).toBe(all.cursor);
      }
    } finally {
      Object.assign(THREAD_PAGE, limits);
    }
  });
});
