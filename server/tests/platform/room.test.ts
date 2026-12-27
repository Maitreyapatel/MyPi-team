// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInvite, issueToken, startServer } from '@mypi/platform';
import { rulesPrint, type PullResponse, type PushResult } from '@mypi/protocol';
import { SIGN_INS } from '../../packages/platform/src/auth.js';
import { Live, MAX_BEHIND } from '../../packages/platform/src/live.js';
import { forgetStored, ROOM, storedBy } from '../../packages/platform/src/room.js';
import { needShare, SHARE, Work } from '../../packages/platform/src/share.js';
import {
  app,
  cloudServer,
  joinByInvite,
  newAccount,
  newOperator,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { joinWithAccount, pkce, postForm } from '../helpers/team.js';
import { messageId, threadId } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// What one account may store and take of MyPi Cloud (0.35.1). Anyone may have one, so the first tests are of
// somebody who tries to fill the disk. The others are of somebody whose account is full: nothing they
// have is lost, and nobody else notices.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let project: string;
const usual = { room: { ...ROOM }, share: { ...SHARE } };
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  project = await create(ann, 'api');
});
afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(ROOM, usual.room);
  Object.assign(SHARE, usual.share);
  await server.close().catch(() => {});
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
type Pushed = { results?: PushResult[]; error?: { message: string } };
const push = (who: Person, ops: unknown[]) =>
  v1<Pushed>(server.base, who.token, 'POST', 'push', { ops });
/** A run whose report is this long. */
const run = (uid: string, length: number, more: Record<string, unknown> = {}, where = project) =>
  op(where, {
    kind: 'run',
    uid,
    patch: { name: uid, state: 'done', report: 'word '.repeat(length / 5), ...more },
  });
const has = (uid: string) =>
  !!server.ctx.db.prepare('SELECT 1 FROM records WHERE uid = ? AND deleted = 0').get(uid);
const size = (sql: string, ...args: string[]) => Number(server.ctx.db.prepare(sql).get(...args)!.n);

describe('someone who tries to fill the disk', () => {
  it('has room for 100 MB, whatever they send and in however many projects', async () => {
    expect(ROOM.account).toBe(100_000_000);
    ROOM.account = 200_000;
    const other = await create(ann, 'web');
    let sent = 0;
    for (let i = 0; i < 20; i++) {
      server.ctx.hits.clear();
      const { status } = await push(ann, [
        run(`${ann.id}:a${i}`, 25_000),
        run(`${ann.id}:b${i}`, 25_000, {}, other),
      ]);
      if (status === 200) sent += 2;
    }
    expect(sent).toBeGreaterThan(3);
    expect(sent).toBeLessThan(9);
    expect(storedBy(server.ctx.db, ann.id)).toBeLessThan(ROOM.account);
  });

  it('cannot do it with threads, topics or evidence cards either', async () => {
    const team = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' })
    ).body.id;
    const link = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team}/invites`, {})
    ).body.link;
    const ben = await joinByInvite(server, link, 'Ben');
    await v1(server.base, ben.token, 'PUT', `teams/${team}/agent`, {
      ...{ on: true, answers: true, code: true, work: true },
      ...{ stamp: 1, rules: rulesPrint([]) },
    });
    await push(ann, [op(project, { kind: 'note', uid: 'n1', patch: note('A note') })]);
    const ask = (id: string) =>
      v1<{ error?: { message: string } }>(server.base, ann.token, 'POST', `teams/${team}/threads`, {
        id,
        to: ben.id,
        kind: 'ask',
        text: `Where is it? ${'word '.repeat(600)}`,
      });
    const first = threadId();
    expect((await ask(first)).status).toBe(200);
    ROOM.account = storedBy(server.ctx.db, ann.id) + 100;
    forgetStored(server.ctx.db);
    const full = await ask(threadId());
    expect(full.status).toBe(409);
    expect(full.body.error!.message).toContain('Your account is full');
    // The first one sent again, by a computer that never heard that it had arrived: it is there.
    expect((await ask(first)).status).toBe(200);
    // Ben answers her: what he says counts for him, and an answer is not refused for that.
    const herBefore = storedBy(server.ctx.db, ann.id);
    const hisBefore = storedBy(server.ctx.db, ben.id);
    const answer = (who: Person) =>
      v1(server.base, who.token, 'POST', `threads/${first}/messages`, {
        id: messageId(),
        text: `In the api. ${'word '.repeat(600)}`,
        via: 'person',
      });
    expect((await answer(ben)).status).toBe(200);
    expect(storedBy(server.ctx.db, ann.id)).toBe(herBefore);
    expect(storedBy(server.ctx.db, ben.id)).toBeGreaterThan(hisBefore + 2_900);
    expect((await answer(ann)).status).toBe(409);
    const topics = await v1(server.base, ann.token, 'PUT', `topics/${project}`, {
      topics: [{ uid: 'n1', name: 'Things' }],
    });
    expect(topics.status).toBe(409);
    const card = await v1(server.base, ann.token, 'POST', `projects/${project}/evidence`, {
      evidence: { goal: 'x' },
      now: {},
    });
    expect(card.status).toBe(409);
    expect(size('SELECT COUNT(*) AS n FROM github_cards')).toBe(0);
  });

  it('cannot do it by sending one record again and again', async () => {
    const ben = await signUp(server, 'Ben');
    const bens = await create(ben, 'web');
    await push(ben, [op(bens, { kind: 'note', uid: 'nb', patch: note('Ben’s note') })]);
    ROOM.answers = 60_000;
    /** What the server keeps to know that a push was done, with what a row costs. */
    const kept = (who: Person) =>
      size(
        `SELECT coalesce(sum(length(result) + ${ROOM.row}), 0) AS n FROM applied WHERE user = ?`,
        who.id,
      );
    const bensBefore = kept(ben);
    let newest: ReturnType<typeof run> | null = null;
    let most = 0;
    for (let i = 0; i < 15; i++) {
      server.ctx.hits.clear();
      const ops = Array.from({ length: 40 }, (_, at) =>
        run(`${ann.id}:r1`, 0, { name: `v${i * 40 + at}` }),
      );
      newest = ops.at(-1)!;
      expect((await push(ann, ops)).status).toBe(200);
      most = Math.max(most, kept(ann));
    }
    // 600 changes would keep some 170 KB. What is kept stays near the 60 KB it may be.
    expect(most).toBeGreaterThan(ROOM.answers * 0.8);
    expect(most).toBeLessThan(ROOM.answers * 1.4);
    // A push whose answer got lost is still answered as the first time, and done once.
    const repeated = (await push(ann, [newest])).body.results![0]!;
    expect(repeated.record!.version).toBe(600);
    // Nobody else's are touched.
    expect(kept(ben)).toBe(bensBefore);
  });

  it('and an answer asked for again counts like the first', async () => {
    const big = run(`${ann.id}:r1`, 25_000);
    await push(ann, [big]);
    const sent = () => server.ctx.days.of(`sent:${ann.id}`);
    const once = sent();
    expect(once).toBeGreaterThan(25_000);
    await push(ann, [big, big, big]);
    expect(sent()).toBe(once * 4);
  });

  it('cannot do it by signing in again and again', async () => {
    const { cookie } = await newAccount(server, 'Chen');
    const { id } = server.ctx.db.prepare("SELECT id FROM users WHERE name = 'Chen'").get()!;
    const signIns = (kind: string) =>
      size('SELECT COUNT(*) AS n FROM tokens WHERE user = ? AND kind = ?', String(id), kind);
    for (let i = 0; i < SIGN_INS.web + 5; i++)
      issueToken(server.ctx.db, String(id), 'web', 'Browser');
    expect(signIns('web')).toBe(SIGN_INS.web);
    // The browser that signed in longest ago is the one that is signed out.
    expect((await app(server.base, cookie, 'GET', 'me')).status).toBe(401);
    const again = await postForm(`${server.base}/signin`, {
      email: 'chen@example.com',
      password: 'correct horse battery',
    });
    const now = again.headers.getSetCookie()[0]!.split(';')[0]!;
    // A computer past the end is not signed in, and those there are go on.
    const first = await signInComputer(server.base, now, 'a laptop');
    while (signIns('device') < SIGN_INS.device)
      issueToken(server.ctx.db, String(id), 'device', 'A computer');
    const { challenge } = pkce();
    const refused = await postForm(
      `${server.base}/cli`,
      { cb: 'http://127.0.0.1:9/callback', state: 's1', challenge, label: 'x', action: 'approve' },
      now,
    );
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('You have 100 computers signed in, which is the most.');
    const started = await fetch(`${server.base}/v1/auth/device`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'x' }),
    }).then((res) => res.json() as Promise<{ userCode: string }>);
    const device = await postForm(
      `${server.base}/device`,
      { code: started.userCode, action: 'approve' },
      now,
    );
    expect(device.status).toBe(409);
    expect((await v1(server.base, first.token, 'GET', 'me')).status).toBe(200);
    expect(signIns('device')).toBe(SIGN_INS.device);
  });
});

describe('someone who tries to hold up the server', () => {
  // Until 0.35.1 the check for secrets began again at each letter of a long word. Thirty of these in one
  // call held everybody up for twenty seconds.
  const WORDS = {
    'one letter': 'x'.repeat(29_000),
    'a key again and again': 'eyJ-'.repeat(7_000),
    'a gap': `token${' '.repeat(29_000)}`,
    'half a link': `${'x'.repeat(14_000)}://b:${'!'.repeat(14_000)}`,
  };

  it('cannot do it with text that was made to be slow to check', async () => {
    for (const [at, [name, text]] of Object.entries(WORDS).entries()) {
      const ops = Array.from({ length: 30 }, (_, i) =>
        run(`${ann.id}:${at}-${i}`, 0, { name: `r${i}`, report: text }),
      );
      const began = performance.now();
      const { status, body } = await push(ann, ops);
      expect(performance.now() - began, name).toBeLessThan(3_000);
      expect(status).toBe(200);
      // There is no secret in them, so they are taken as any text is.
      expect(new Set(body.results!.map((result) => result.ok)), name).toEqual(new Set([true]));
    }
    const began = performance.now();
    const card = await v1(server.base, ann.token, 'PUT', 'live', {
      project,
      uid: `${ann.id}:live`,
      card: { name: 'x'.repeat(14_000) },
    });
    expect(card.status).toBe(200);
    expect(performance.now() - began).toBeLessThan(1_000);
  });

  it('hears plainly that lists in lists, tens of thousands deep, are not taken', async () => {
    const deep = `${'['.repeat(50_000)}${']'.repeat(50_000)}`;
    const res = await fetch(`${server.base}/v1/push`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ann.token}`,
        'x-mypi-api': '3',
      },
      body: `{"ops":[{"opId":"deep-one-1","kind":"note","uid":"deep","project":"${project}","patch":{"text":${deep}}}]}`,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { message: 'This is nested too deeply.' } });
    expect(has('deep')).toBe(false);
  });

  it('cannot fill its memory with a stream that nobody reads', () => {
    const live = new Live(server.ctx.db);
    /** A stream to one of Ann's computers, which has not read this much. */
    const stream = (waiting: number) => {
      const res = Object.assign(new EventEmitter(), {
        writableLength: waiting,
        frames: 0,
        cut: false,
        writeHead: () => {},
        write: () => void res.frames++,
        end: () => {},
        destroy: () => {
          res.cut = true;
          res.emit('close');
        },
      });
      live.listen(ann.id, 't', res as unknown as ServerResponse);
      return res;
    };
    const [reads, sleeps] = [stream(0), stream(MAX_BEHIND + 1)];
    live.send(project, 'nudge');
    live.tell(ann.id, 'thread');
    // Both hear hello. The one far behind is cut at the next word, and hears no more.
    expect(reads).toMatchObject({ frames: 3, cut: false });
    expect(sleeps).toMatchObject({ frames: 1, cut: true });
    live.close();
  });
});

describe('an account that is full', () => {
  /** Ann's account, full but for a few bytes. */
  async function fill() {
    ROOM.account = 60_000;
    await push(ann, [run(`${ann.id}:r1`, 25_000), run(`${ann.id}:r2`, 25_000)]);
    expect(has(`${ann.id}:r2`)).toBe(true);
  }

  it('refuses a push as a whole, so the computer keeps it, and takes it once there is room', async () => {
    await fill();
    const ops = [
      op(project, { kind: 'note', uid: 'n1', patch: note('A small note') }),
      run(`${ann.id}:r3`, 20_000),
    ];
    const refused = await push(ann, ops);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      error: {
        message: `Your account is full (${Math.round(ROOM.account / 1_000_000)} MB). Delete notes or results you no longer need, or reach out to us: ${server.base}/contact`,
      },
    });
    // Nothing of it was done, or a computer would believe that the rest was too.
    expect(has('n1')).toBe(false);
    expect(size('SELECT COUNT(*) AS n FROM applied WHERE op = ?', String(ops[0]!.opId))).toBe(0);
    // Ann deletes a result, on any computer or in the dashboard, and the same push goes.
    const gone = op(project, { kind: 'run', uid: `${ann.id}:r1`, deleted: true });
    expect((await push(ann, [gone])).status).toBe(200);
    const taken = await push(ann, ops);
    expect(taken.status).toBe(200);
    expect(taken.body.results!.map((result) => result.ok)).toEqual([true, true]);
    expect(has('n1') && has(`${ann.id}:r3`)).toBe(true);
  });

  it('does what a refused push deletes, or nobody could make room', async () => {
    await fill();
    const ops = [
      run(`${ann.id}:r3`, 29_000),
      run(`${ann.id}:r4`, 29_000),
      op(project, { kind: 'run', uid: `${ann.id}:r1`, deleted: true }),
    ];
    expect((await push(ann, ops)).status).toBe(409);
    expect(has(`${ann.id}:r1`)).toBe(false);
    // Sent again it is not done twice, and hears for each what it would have heard.
    expect((await push(ann, ops)).status).toBe(409);
    expect(has(`${ann.id}:r3`)).toBe(false);
    ROOM.account = 120_000;
    const { body } = await push(ann, ops);
    expect(body.results!.map((result) => result.ok)).toEqual([true, true, true]);
    expect(body.results![2]!.record).toMatchObject({ uid: `${ann.id}:r1`, deleted: true });
  });

  it('still reads, signs in, downloads and leaves', async () => {
    await fill();
    expect((await push(ann, [run(`${ann.id}:r3`, 20_000)])).status).toBe(409);
    const pulled = await v1<PullResponse>(server.base, ann.token, 'GET', 'pull?since=');
    expect(pulled.body.records.length).toBeGreaterThan(1);
    for (const path of ['me', 'today', 'account/export', 'setup'])
      expect((await app(server.base, ann.cookie, 'GET', path)).status, path).toBe(200);
    const signedIn = await postForm(`${server.base}/signin`, {
      email: ann.email,
      password: 'correct horse battery',
    });
    expect(signedIn.status).toBe(303);
    const cookie = signedIn.headers.getSetCookie()[0]!.split(';')[0]!;
    expect((await signInComputer(server.base, cookie, 'a desk')).id).toBe(ann.id);
    // The dashboard says how full it is.
    const { body } = await app<{ room: { used: number; most: number } }>(
      server.base,
      ann.cookie,
      'GET',
      'account/room',
    );
    expect(body.room.most).toBe(ROOM.account);
    expect(body.room.used).toBe(storedBy(server.ctx.db, ann.id));
    expect(body.room.used).toBeGreaterThan(50_000);
    const left = await app(server.base, ann.cookie, 'POST', 'account/delete', {
      confirm: ann.email,
    });
    expect(left.status).toBe(200);
  });

  it('is full for its owner alone: a teammate goes on in the same project', async () => {
    const team = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' })
    ).body.id;
    const link = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team}/invites`, {})
    ).body.link;
    const ben = await joinByInvite(server, link, 'Ben');
    const shared = await create(ann, 'shared', team);
    await fill();
    expect((await push(ann, [run(`${ann.id}:r3`, 20_000, {}, shared)])).status).toBe(409);
    const bens = await push(ben, [run(`${ben.id}:r1`, 20_000, {}, shared)]);
    expect(bens.body.results).toMatchObject([{ ok: true }]);
    // A vote by Ben on Ann's note, and the like, is Ben's.
    expect(storedBy(server.ctx.db, ben.id)).toBeGreaterThan(20_000);
  });

  it('changing a note does not add it up: only what is there counts', async () => {
    ROOM.account = 60_000;
    for (let i = 0; i < 12; i++) {
      server.ctx.hits.clear();
      const res = await push(ann, [run(`${ann.id}:r1`, 25_000, { name: `v${i}` })]);
      expect(res.status, `change ${i}`).toBe(200);
    }
  });

  it('is there for nobody who runs the server, and on no server for one organisation', async () => {
    ROOM.account = 1_000;
    const olga = await newOperator(server, 'Olga');
    const hers = await create(olga, 'web');
    expect((await push(olga, [run(`${olga.id}:r1`, 25_000, {}, hers)])).status).toBe(200);
    expect(
      (await app<{ room: unknown }>(server.base, olga.cookie, 'GET', 'account/room')).body,
    ).toEqual({ room: null });
    const own = await startServer({ dir: join(dir.path, 'own'), port: 0, name: 'Acme' });
    try {
      own.ctx.free = () => 0;
      const base = `http://127.0.0.1:${own.port}`;
      const { token } = createInvite(own.ctx.db, { admin: true, by: null });
      const ben = await joinWithAccount(`${base}/i/${token}`, {
        name: 'Ben',
        email: 'ben@example.com',
      });
      const made = await v1<{ id: string }>(base, ben.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
      });
      const sent = await v1<Pushed>(base, ben.token, 'POST', 'push', {
        ops: [run('u:r1', 25_000, {}, made.body.id)],
      });
      expect(sent.status).toBe(200);
    } finally {
      await own.close();
    }
  });
});

describe('a disk that gets short', () => {
  it('takes nothing new, loses nothing, and lets everyone in', async () => {
    const olga = await newOperator(server, 'Olga');
    const hers = await create(olga, 'web');
    await push(ann, [run(`${ann.id}:r1`, 1_000)]);
    server.ctx.free = () => ROOM.freeForAll - 1;
    const ops = [run(`${ann.id}:r2`, 1_000)];
    const refused = await push(ann, ops);
    expect(refused.status).toBe(503);
    expect(refused.body.error!.message).toBe(
      'MyPi Cloud is short of room. Nothing is lost: this goes later.',
    );
    // For the people who run the server too: it is their disk.
    expect((await push(olga, [run(`${olga.id}:r1`, 1_000, {}, hers)])).status).toBe(503);
    const gone = op(project, { kind: 'run', uid: `${ann.id}:r1`, deleted: true });
    expect((await push(ann, [gone])).status).toBe(200);
    expect((await v1(server.base, ann.token, 'GET', 'pull?since=')).status).toBe(200);
    const signedIn = await postForm(`${server.base}/signin`, {
      email: ann.email,
      password: 'correct horse battery',
    });
    expect(signedIn.status).toBe(303);
    server.ctx.free = () => ROOM.freeForAll;
    expect((await push(ann, ops)).status).toBe(200);
  });
});

describe('one person’s share of the server', () => {
  it('has an end for changes in a day; reading, deleting and leaving go on', async () => {
    const ben = await signUp(server, 'Ben');
    const bens = await create(ben, 'web');
    SHARE.changes = 60;
    let made = 0;
    for (let i = 0; i < 20; i++) {
      server.ctx.hits.clear();
      const ops = Array.from({ length: 10 }, (_, k) =>
        op(project, { kind: 'note', uid: `n${i}-${k}`, patch: note(`Note ${i} ${k}`) }),
      );
      const res = await push(ann, ops);
      if (res.status === 200) made += 10;
      else {
        expect(res.status).toBe(429);
        expect(res.body.error!.message).toBe(
          'That is a lot for one day. The rest goes by itself tomorrow.',
        );
      }
    }
    expect(made).toBeGreaterThanOrEqual(50);
    expect(made).toBeLessThanOrEqual(70);
    server.ctx.hits.clear();
    expect((await v1(server.base, ann.token, 'GET', 'pull?since=')).status).toBe(200);
    expect((await app(server.base, ann.cookie, 'GET', 'today')).status).toBe(200);
    // Her computers, her name and her account are hers to look after.
    expect(
      (await app(server.base, ann.cookie, 'POST', 'account/name', { name: 'Ann A' })).status,
    ).toBe(200);
    const signedIn = await postForm(`${server.base}/signin`, {
      email: ann.email,
      password: 'correct horse battery',
    });
    expect(signedIn.status).toBe(303);
    expect((await v1(server.base, ann.token, 'DELETE', `projects/${project}`)).status).toBe(200);
    // Ben has a share of his own.
    const res = await push(ben, [op(bens, { kind: 'note', uid: 'b1', patch: note('Ben’s') })]);
    expect(res.status).toBe(200);
    // Tomorrow it begins anew.
    const real = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 86_400_001);
    const next = await create(ann, 'cli');
    const later = await push(ann, [op(next, { kind: 'note', uid: 'z', patch: note('Later') })]);
    expect(later.status).toBe(200);
  });

  it('has an end for calls in a minute, over all their sign-ins', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const second = await signInComputer(server.base, ann.cookie, 'a desk');
    SHARE.calls = 20;
    server.ctx.hits.clear();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await v1(server.base, ann.token, 'GET', 'me')).status);
      statuses.push((await v1(server.base, second.token, 'GET', 'me')).status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(20);
    expect(statuses.slice(20)).toEqual([429, 429, 429, 429]);
    clock.mockRestore();
  });

  it('waits, when they had theirs of a minute in which everybody waits', () => {
    const work = new Work();
    work.add('eve', SHARE.work + 1);
    // The server is not busy: she takes nothing from anyone.
    expect(work.had('eve')).toBe(false);
    work.add('ann', 5_000);
    work.add('eve', SHARE.busy);
    expect(work.had('eve')).toBe(true);
    expect(work.had('ann')).toBe(false);
    const real = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000);
    expect(work.had('eve')).toBe(false);
  });

  it('gets no new answer while they leave the last ones unread', () => {
    const user = server.ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(ann.id)!;
    const route = { method: 'GET', path: 'pull', auth: 'bearer', scope: 'self', run: () => null };
    const answer = (waiting: number) =>
      Object.assign(new EventEmitter(), { writableLength: waiting }) as unknown as ServerResponse;
    const ask = (res: ServerResponse) => () =>
      needShare(server.ctx, user, route as Parameters<typeof needShare>[2], res);
    const slow = answer(SHARE.unread + 1);
    expect(ask(slow)).not.toThrow();
    expect(ask(answer(0))).toThrow('Too many requests.');
    slow.emit('close');
    expect(ask(answer(0))).not.toThrow();
  });
});
