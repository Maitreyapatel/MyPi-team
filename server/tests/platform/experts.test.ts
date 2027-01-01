// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Your experts on all your computers (0.39, STEP2B): records of kind `expert` in your own `me:` project, kept on MyPi Cloud
// from the day its privacy page names. A computer pushes and pulls them; the dashboard lists them and changes what their
// person chooses. Who else may see them is isolation.test.ts's to say.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectMark,
  type ExpertRecord,
  type InfoResponse,
  type MeResponse,
  type PullResponse,
  type PushResult,
  type TeamRecord,
} from '@mypi/protocol';
import { issueToken } from '@mypi/platform';
import { EXPERTS_KEPT } from '../../packages/platform/src/legal.js';
import { slugOf, type AgentRow, type AgentsAnswer } from '../../packages/platform/src/experts.js';
import { app, cloudServer, note, op, signUp, v1, type Cloud } from '../helpers/cloud.js';
import { fakeLink } from '../helpers/links.js';
import { tempDir } from '../helpers/tmp.js';

const DAY = Date.parse(`${EXPERTS_KEPT.from} UTC`);
const WEB = 'github.com/acme/web';
const API = 'github.com/acme/api';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
/** What `Date.now` says: the server's own way to be on a day. */
let clock = DAY;
beforeEach(async () => {
  dir = await tempDir();
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  server = undefined as unknown as Cloud;
  await dir.cleanup();
});
const start = async (at: number) => {
  clock = at;
  server = await cloudServer(dir.path);
};
/** Someone with one computer, and the id of their own `me:` project. */
async function person(name: string) {
  const who = await signUp(server, name);
  const me = await v1<MeResponse>(server.base, who.token, 'GET', 'me', undefined, 3);
  const own = me.body.projects.find((p) => p?.remote === 'me:')!.id;
  return {
    ...who,
    own,
    v1<T = unknown>(method: string, path: string, body?: unknown, api = 3) {
      // The limits of calls each minute have tests of their own.
      server.ctx.hits.clear();
      return v1<T>(server.base, who.token, method, path, body, api);
    },
    app<T = unknown>(method: string, path: string, body?: unknown) {
      server.ctx.hits.clear();
      return app<T>(server.base, who.cookie, method, path, body);
    },
  };
}
type Who = Awaited<ReturnType<typeof person>>;
/** The part a computer writes. */
const written = (at: number, more: Partial<ExpertRecord> = {}) => ({
  scope: WEB,
  scopeName: 'web',
  topicName: 'Release checks',
  summary: 'Runs the release list before a tag.',
  notes: ['n_1', 'n_2'],
  size: { notes: 2, sessions: 1, first: 1, last: 2, used: 0 },
  reason: null,
  writtenAt: at,
  ...more,
});
/** The part its person chooses. */
const chosen = (at: number, more: Partial<ExpertRecord> = {}) => ({
  state: 'proposed',
  decided: null,
  name: null,
  slug: null,
  own: null,
  chosenAt: at,
  ...more,
});
const expert = (more: Partial<ExpertRecord> = {}) => ({
  ...written(clock - 10, more),
  ...chosen(clock - 10, more),
});
const push = (who: Who, ops: Record<string, unknown>[], project = who.own) =>
  who.v1<{ results: PushResult[] }>('POST', 'push', {
    ops: ops.map((one) => op(project, one)),
  });
const pushExpert = async (who: Who, uid: string, more: Partial<ExpertRecord> = {}) => {
  const res = await push(who, [{ kind: 'expert', uid, patch: expert(more) }]);
  expect(res.body.results[0], uid).toMatchObject({ ok: true });
  return res.body.results[0]!.record!;
};
const features = async (who: Who) =>
  (await who.v1<InfoResponse>('GET', 'info')).body.features ?? [];
const list = async (who: Who, project?: string) =>
  (
    await who.app<AgentsAnswer>(
      'GET',
      project ? `agents?project=${encodeURIComponent(project)}` : 'agents',
    )
  ).body;
const change = (who: Who, uid: string, body: unknown) =>
  who.app<{ expert: AgentRow; error: { message: string } }>('POST', `agents/${uid}`, body);
const stored = (who: Who, uid: string) =>
  JSON.parse(
    String(
      (
        server.ctx.db
          .prepare("SELECT data FROM records WHERE project = ? AND kind = 'expert' AND uid = ?")
          .get(who.own, uid) as { data: string }
      ).data,
    ),
  ) as ExpertRecord;

describe('MyPi Cloud before the day that its privacy page names', () => {
  it('keeps no expert, does not offer it, says from when on, and takes one from that day', async () => {
    await start(DAY - 60_000);
    const ann = await person('Ann');
    expect(await features(ann)).not.toContain('experts');
    const first = op(ann.own, { kind: 'expert', uid: 'x_release', patch: expert() });
    const refused = await ann.v1<{ results: PushResult[] }>('POST', 'push', { ops: [first] });
    expect(refused.body.results).toEqual([
      {
        opId: first.opId,
        ok: false,
        error: `This server keeps experts from ${EXPERTS_KEPT.from}.`,
      },
    ]);
    // Nothing is kept, not even the answer: the same op may come again.
    const db = server.ctx.db;
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE kind = 'expert'").get()).toEqual({
      n: 0,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM applied WHERE op = ?').get(first.opId)).toEqual({
      n: 0,
    });
    // A deletion is no different.
    const gone = await push(ann, [{ kind: 'expert', uid: 'x_release', deleted: true }]);
    expect(gone.body.results[0]).toMatchObject({ ok: false });
    expect((await ann.v1('GET', 'experts')).body).toEqual({ records: [] });
    expect(await list(ann)).toEqual({ open: false, from: DAY, experts: [] });
    expect(await change(ann, 'x_release', { state: 'used' })).toMatchObject({
      status: 409,
      body: {
        error: {
          message: `Your experts are kept here from ${EXPERTS_KEPT.from}. Until then, change them on the computer that has them.`,
        },
      },
    });
    // The day: the same op goes through.
    clock = DAY;
    expect(await features(ann)).toContain('experts');
    const taken = await ann.v1<{ results: PushResult[] }>('POST', 'push', { ops: [first] });
    expect(taken.body.results[0]).toMatchObject({ ok: true, record: { kind: 'expert' } });
    expect((await list(ann)).open).toBe(true);
  });

  it('counts from its own day, and a team server from its start', async () => {
    await start(DAY);
    expect(server.ctx.expertsFrom).toBe(DAY);
    await server.close();
    server = await cloudServer(`${dir.path}/team`, { name: 'Acme', mode: 'team' });
    expect(server.ctx.expertsFrom).toBe(0);
    // It has no `me:` project for anybody, so it keeps none and does not offer them.
    const info = (await (await fetch(`${server.base}/v1/info`)).json()) as InfoResponse;
    expect(info.features).not.toContain('experts');
    expect(info.features).not.toContain('me');
  });
});

describe('from the day', () => {
  let ann: Who;
  beforeEach(async () => {
    await start(DAY + 3_600_000);
    ann = await person('Ann');
  });

  it('takes an expert only in your own project, as mergeOp says', async () => {
    const web = (await ann.v1<{ id: string }>('POST', 'projects', { name: 'web', remote: WEB }))
      .body.id;
    const elsewhere = await push(ann, [{ kind: 'expert', uid: 'x_release', patch: expert() }], web);
    expect(elsewhere.body.results[0]).toMatchObject({
      ok: false,
      error: 'Your experts are kept in your own project only.',
    });
    const record = await pushExpert(ann, 'x_release');
    expect(record).toMatchObject({ kind: 'expert', project: ann.own, author: ann.id, version: 1 });
    expect(record.data).toEqual(expert());
  });

  it('a pull without experts=1 is what it was before: the records, the users and the pages', async () => {
    const web = (await ann.v1<{ id: string }>('POST', 'projects', { name: 'web', remote: WEB }))
      .body.id;
    await push(ann, [{ kind: 'note', uid: 'n_1', patch: note('Run pnpm test before a tag') }], web);
    await push(ann, [
      {
        kind: 'summary',
        uid: 's_1',
        patch: { goal: 'Tag 1.2', summary: 'Tagged it.', scope: WEB, scopeName: 'web' },
      },
    ]);
    const since = `${web}:0,${ann.own}:0`;
    const pull = (query = '') =>
      ann.v1<PullResponse>('GET', `pull?since=${since}${query}`).then((res) => res.body);
    const before = await pull();
    clock += 1000;
    const x = await pushExpert(ann, 'x_release');
    await push(ann, [{ kind: 'note', uid: 'n_2', patch: note('Tags are signed') }], web);
    await pushExpert(ann, 'x_gone');
    await push(ann, [{ kind: 'expert', uid: 'x_gone', deleted: true }]);
    const after = await pull();
    const n2 = after.records.find((r) => r.uid === 'n_2')!;
    // The same records as before, and the note that came since; no expert.
    expect(after.records).toEqual([...before.records, n2]);
    expect(after.users).toEqual(before.users);
    expect(after.more).toBe(false);
    // Its cursors go past what it was not given, as past everything read.
    expect(after.cursors[ann.own]).toBeGreaterThan(x.seq);
    // One record a page: the experts are passed over and never given, and the pages end at the same place.
    const seen: TeamRecord[] = [];
    let cursor = since;
    for (let page = 0; page < 10; page++) {
      const one = (await ann.v1<PullResponse>('GET', `pull?since=${cursor}&limit=1`)).body;
      seen.push(...one.records);
      cursor = Object.entries(one.cursors)
        .map(([project, at]) => `${project}:${at}`)
        .join(',');
      if (!one.more) {
        expect(one.cursors).toEqual(after.cursors);
        break;
      }
    }
    expect(seen.map((r) => r.uid)).toEqual(after.records.map((r) => r.uid));
    // An app of API 2 gets none either, even when it asks.
    const two = (await ann.v1<PullResponse>('GET', `pull?since=&experts=1`, undefined, 2)).body;
    expect(two.records.some((r) => r.kind === 'expert')).toBe(false);
    // With experts=1 they come, each as it is kept: the deleted one without its words.
    const withExperts = await pull('&experts=1');
    const experts = withExperts.records.filter((r) => r.kind === 'expert');
    expect(experts.map((r) => [r.uid, r.deleted])).toEqual([
      ['x_release', false],
      ['x_gone', true],
    ]);
    expect(experts[0]).toEqual(x);
    expect(experts[1]!.data).toEqual({});
    expect(withExperts.records.filter((r) => r.kind !== 'expert')).toEqual(after.records);
    expect(withExperts.cursors).toEqual(after.cursors);
  });

  it('GET /v1/experts gives a computer every one of its person’s, the deleted ones too', async () => {
    const ben = await person('Ben');
    await pushExpert(ann, 'x_release');
    await pushExpert(ann, 'x_tests', { scope: API, topicName: 'Dashboard tests' });
    await push(ann, [{ kind: 'expert', uid: 'x_release', deleted: true }]);
    await pushExpert(ben, 'x_bens');
    const all = (await ann.v1<{ records: TeamRecord[] }>('GET', 'experts')).body.records;
    expect(all.map((r) => [r.uid, r.deleted])).toEqual([
      ['x_tests', false],
      ['x_release', true],
    ]);
    expect(all.every((r) => r.project === ann.own && r.kind === 'expert')).toBe(true);
    // Another of her computers gets the same; Ben's computer only his.
    const second = issueToken(server.ctx.db, ann.id, 'device', 'a desktop').token;
    expect((await v1(server.base, second, 'GET', 'experts', undefined, 3)).body).toEqual({
      records: all,
    });
    expect(
      (await ben.v1<{ records: TeamRecord[] }>('GET', 'experts')).body.records.map((r) => r.uid),
    ).toEqual(['x_bens']);
  });

  it('lists your live experts with the computer that made each, also of one project', async () => {
    await pushExpert(ann, 'x_release');
    const first = expert();
    clock += 1000;
    await pushExpert(ann, 'x_tests', { scope: API, scopeName: 'api', topicName: 'API tests' });
    await pushExpert(ann, 'x_gone');
    await push(ann, [{ kind: 'expert', uid: 'x_gone', deleted: true }]);
    const all = await list(ann);
    expect(all.open).toBe(true);
    expect(all.from).toBeNull();
    expect(all.experts.map((e) => e.uid)).toEqual(['x_tests', 'x_release']);
    expect(all.experts[1]).toEqual({
      uid: 'x_release',
      updated: clock - 1000,
      computer: "Ann's laptop",
      data: first,
    });
    expect((await list(ann, API)).experts.map((e) => e.uid)).toEqual(['x_tests']);
    expect((await list(ann, 'github.com/acme/none')).experts).toEqual([]);
  });

  describe('changing what you chose, from the dashboard', () => {
    beforeEach(async () => {
      await pushExpert(ann, 'x_release');
      clock += 1000;
    });
    const part = (data: ExpertRecord) => ({
      state: data.state,
      decided: data.decided,
      name: data.name,
      slug: data.slug,
      own: data.own,
    });

    it('yes, not now and aside: when it was decided, and the @name it is taken into use with', async () => {
      const yes = await change(ann, 'x_release', { state: 'used' });
      expect(yes.status).toBe(200);
      expect(part(yes.body.expert.data)).toEqual({
        state: 'used',
        decided: clock,
        name: null,
        slug: 'release-checks',
        own: null,
      });
      // The written part stays as its computer wrote it; the chosen part is later than before.
      expect(yes.body.expert.data).toMatchObject(written(clock - 1010));
      expect(yes.body.expert.data.chosenAt).toBe(clock);
      expect(stored(ann, 'x_release')).toEqual(yes.body.expert.data);
      // Said again, it changes nothing of when it was decided.
      clock += 1000;
      const again = await change(ann, 'x_release', { state: 'used' });
      expect(again.body.expert.data.decided).toBe(clock - 1000);
      expect(again.body.expert.data.chosenAt).toBe(clock);
      clock += 1000;
      expect(
        part((await change(ann, 'x_release', { state: 'proposed' })).body.expert.data),
      ).toEqual({
        state: 'proposed',
        decided: null,
        name: null,
        slug: 'release-checks',
        own: null,
      });
      clock += 1000;
      const aside = (await change(ann, 'x_release', { state: 'aside' })).body.expert.data;
      expect([aside.state, aside.decided]).toEqual(['aside', clock]);
      expect(await change(ann, 'x_release', { state: 'gone' })).toMatchObject({
        status: 400,
        body: { error: { message: 'Say used, proposed or aside.' } },
      });
    });

    it('one whose topic is gone can only be set aside, as on your computers', async () => {
      await pushExpert(ann, 'x_gone', { lost: true, state: 'used', slug: 'release-checks' });
      clock += 1000;
      for (const state of ['proposed', 'used'])
        expect(
          await change(ann, 'x_gone', { state: state === 'used' ? 'proposed' : state }),
        ).toMatchObject({
          status: 409,
          body: {
            error: { message: 'Its topic is gone from Knowledge: it can only be set aside.' },
          },
        });
      expect((await change(ann, 'x_gone', { state: 'aside' })).body.expert.data.state).toBe(
        'aside',
      );
      clock += 1000;
      expect((await change(ann, 'x_gone', { state: 'used' })).status).toBe(409);
      // A name or your own words still change.
      expect((await change(ann, 'x_gone', { name: 'Old checks' })).status).toBe(200);
    });

    it('takes no @name from a topic name its computers may not read: it waits for a name', async () => {
      await pushExpert(ann, 'x_held', { named: false });
      clock += 1000;
      expect((await change(ann, 'x_held', { state: 'used' })).body.expert.data.slug).toBeNull();
      expect((await change(ann, 'x_held', { name: null })).body.expert.data.slug).toBeNull();
      const named = (await change(ann, 'x_held', { name: 'Ship it' })).body.expert.data;
      expect([named.state, named.slug]).toEqual(['used', 'ship-it']);
    });

    it('a name of your own and its @name, cut to 80 characters, and never empty', async () => {
      const named = await change(ann, 'x_release', { name: '  Ship   it  ' });
      expect(part(named.body.expert.data)).toMatchObject({ name: 'Ship it', slug: 'ship-it' });
      const long = (await change(ann, 'x_release', { name: 'Ü'.repeat(100) })).body.expert.data;
      expect(long.name).toBe('Ü'.repeat(80));
      expect(long.slug).toBe('u'.repeat(60));
      expect((await change(ann, 'x_release', { name: '***' })).body.expert.data.slug).toBe(
        'expert',
      );
      for (const name of ['', '   ', 5])
        expect(await change(ann, 'x_release', { name }), String(name)).toMatchObject({
          status: 400,
          body: { error: { message: 'Give the expert a name.' } },
        });
    });

    it('refuses a name that another expert of the project is shown with, in its own words', async () => {
      // Named by its topic only: shown as @dashboard-tests. One of another project may have it.
      await pushExpert(ann, 'x_tests', { topicName: 'Dashboard tests' });
      await pushExpert(ann, 'x_api', { scope: API, name: 'Smoke', slug: 'smoke' });
      expect(await change(ann, 'x_release', { name: 'Dashboard Tests' })).toMatchObject({
        status: 409,
        body: { error: { message: 'Another expert of this project is called @dashboard-tests.' } },
      });
      expect(stored(ann, 'x_release').name).toBeNull();
      expect((await change(ann, 'x_release', { name: 'Smoke' })).status).toBe(200);
      // Its own @name is no clash, nor is one that went.
      expect((await change(ann, 'x_release', { name: 'smoke!' })).status).toBe(200);
      await push(ann, [{ kind: 'expert', uid: 'x_tests', deleted: true }]);
      expect((await change(ann, 'x_release', { name: 'Dashboard tests' })).status).toBe(200);
    });

    it('name null gives its topic’s name back: in use, it is called by that', async () => {
      await change(ann, 'x_release', { name: 'Ship it' });
      const back = (await change(ann, 'x_release', { name: null })).body.expert.data;
      expect([back.name, back.slug]).toEqual([null, null]);
      await change(ann, 'x_release', { state: 'used', name: 'Ship it' });
      const used = (await change(ann, 'x_release', { name: null })).body.expert.data;
      expect([used.state, used.name, used.slug]).toEqual(['used', null, 'release-checks']);
    });

    it('your own words, cut to 600 characters, or none', async () => {
      const own = (await change(ann, 'x_release', { own: '  Ask it\nbefore a tag.  ' })).body.expert
        .data;
      expect(own.own).toBe('Ask it before a tag.');
      expect((await change(ann, 'x_release', { own: 'y'.repeat(700) })).body.expert.data.own).toBe(
        'y'.repeat(600),
      );
      expect((await change(ann, 'x_release', { own: null })).body.expert.data.own).toBeNull();
      expect((await change(ann, 'x_release', { own: '   ' })).body.expert.data.own).toBeNull();
      expect(await change(ann, 'x_release', { own: 5 })).toMatchObject({ status: 400 });
      expect(await change(ann, 'x_release', {})).toMatchObject({
        status: 400,
        body: { error: { message: 'Send a state, a name or your own words.' } },
      });
      // What the protocol refuses is refused in its words.
      const key = `AKIA${'A'.repeat(16)}`;
      const secret = await change(ann, 'x_release', { own: `The key is ${key}` });
      expect(secret.status).toBe(400);
      expect(secret.body.error.message).toMatch(/^Not shared: it seems to contain /);
      expect(JSON.stringify(stored(ann, 'x_release'))).not.toContain(key);
    });

    it('comes later than the computer’s own choice, even when that computer’s clock is ahead', async () => {
      await push(ann, [
        { kind: 'expert', uid: 'x_release', patch: chosen(clock + 60_000, { state: 'aside' }) },
      ]);
      const yes = (await change(ann, 'x_release', { state: 'used' })).body.expert.data;
      expect([yes.state, yes.chosenAt]).toEqual(['used', clock + 60_001]);
    });

    it('a computer gets the change at its next pull, and what it writes again keeps your choice', async () => {
      const desktop = issueToken(server.ctx.db, ann.id, 'device', 'a desktop').token;
      const pull = async () =>
        (
          await v1<PullResponse>(server.base, desktop, 'GET', 'pull?since=&experts=1', undefined, 3)
        ).body.records.find((r) => r.uid === 'x_release')!;
      await change(ann, 'x_release', { state: 'used', name: 'Ship it' });
      expect(await pull()).toMatchObject({
        updatedBy: ann.id,
        version: 2,
        data: { state: 'used', name: 'Ship it', slug: 'ship-it' },
      });
      // Its computer writes its summary again, with what it knew of the choice before.
      clock += 1000;
      await push(ann, [
        {
          kind: 'expert',
          uid: 'x_release',
          patch: { ...written(clock, { summary: 'Runs the list, then tags.' }) },
        },
      ]);
      expect((await pull()).data).toMatchObject({
        summary: 'Runs the list, then tags.',
        state: 'used',
        name: 'Ship it',
      });
    });

    it('answers 404 for an expert that is not there, gone, or someone else’s', async () => {
      const ben = await person('Ben');
      await pushExpert(ben, 'x_bens');
      await pushExpert(ann, 'x_gone');
      await push(ann, [{ kind: 'expert', uid: 'x_gone', deleted: true }]);
      for (const uid of ['x_none', 'x_gone', 'x_bens'])
        expect(await change(ann, uid, { state: 'used' }), uid).toMatchObject({
          status: 404,
          body: { error: { message: 'No such expert.' } },
        });
      expect(stored(ben, 'x_bens')).toEqual(expert());
    });
  });

  it('turning sync off for a project takes its experts from here, as the privacy page says', async () => {
    await ann.v1('POST', 'projects', { name: 'web', remote: WEB });
    await pushExpert(ann, 'x_release');
    await pushExpert(ann, 'x_tests', { scope: API, topicName: 'API tests' });
    const cursors = (await ann.v1<PullResponse>('GET', 'pull?experts=1')).body.cursors;
    const off = await ann.v1('POST', 'switches', {
      words: [{ mark: projectMark(ann.id, WEB), off: true, ago: 0 }],
      seen: cursors,
    });
    expect(off.status).toBe(200);
    const left = (await ann.v1<{ records: TeamRecord[] }>('GET', 'experts')).body.records;
    expect(left.map((r) => r.uid)).toEqual(['x_tests']);
    // While it is off, none of it comes back.
    const again = await push(ann, [{ kind: 'expert', uid: 'x_release', patch: expert() }]);
    expect(again.body.results[0]).toMatchObject({ ok: false, code: 'switched-off' });
  });
});

describe('your default computer', () => {
  let ann: Who;
  beforeEach(async () => {
    await start(DAY + 3_600_000);
    ann = await person('Ann');
  });
  const register = (who: Who, memory: string) => fakeLink(server.base, who.token, { memory });
  const defaultOf = async (who: Who) =>
    (await who.app<{ defaultComputer: string | null }>('GET', 'me')).body.defaultComputer;
  const setDefault = (who: Who, link: unknown) =>
    who.app<{ defaultComputer: string | null }>('PUT', 'me/default-computer', { link });
  const kept = (who: Who) =>
    (
      server.ctx.db.prepare('SELECT default_link FROM users WHERE id = ?').get(who.id) as {
        default_link: string | null;
      }
    ).default_link;

  it('is one of your own computers, or none', async () => {
    const ben = await person('Ben');
    const desk = await register(ann, 'Desk');
    const bens = await register(ben, 'Bens');
    expect(await defaultOf(ann)).toBeNull();
    expect(await setDefault(ann, desk.link)).toMatchObject({
      status: 200,
      body: { defaultComputer: desk.link },
    });
    expect(await defaultOf(ann)).toBe(desk.link);
    for (const link of [bens.link, 'l_none'])
      expect(await setDefault(ann, link), link).toMatchObject({
        status: 404,
        body: { error: { message: 'No such computer.' } },
      });
    expect(await setDefault(ann, 5)).toMatchObject({ status: 400 });
    expect(await defaultOf(ann)).toBe(desk.link);
    expect(await defaultOf(ben)).toBeNull();
    expect((await setDefault(ann, null)).body).toEqual({ defaultComputer: null });
    expect(kept(ann)).toBeNull();
  });

  it('is forgotten when its computer goes: unlinked, removed or signed out', async () => {
    const desk = await register(ann, 'Desk');
    await setDefault(ann, desk.link);
    expect((await desk.v1('DELETE', `links/${desk.link}`)).status).toBe(200);
    expect(kept(ann)).toBeNull();
    expect(await defaultOf(ann)).toBeNull();
    // The computer itself is removed on the dashboard: its links go with it.
    await desk.register();
    await setDefault(ann, desk.link);
    const device = (
      server.ctx.db
        .prepare("SELECT id FROM tokens WHERE user = ? AND kind = 'device'")
        .get(ann.id) as { id: string }
    ).id;
    expect((await ann.app('DELETE', `devices/${device}`)).status).toBe(200);
    expect(kept(ann)).toBeNull();
    // A sign-in that goes by a way that does not say so: forgotten when it is read.
    const laptop = issueToken(server.ctx.db, ann.id, 'device', 'a laptop').token;
    const again = await fakeLink(server.base, laptop, { memory: 'Laptop' });
    await setDefault(ann, again.link);
    server.ctx.db.prepare("DELETE FROM tokens WHERE user = ? AND kind = 'device'").run(ann.id);
    expect(kept(ann)).toBe(again.link);
    expect(await defaultOf(ann)).toBeNull();
    expect(kept(ann)).toBeNull();
  });

  it('goes with the account', async () => {
    const desk = await register(ann, 'Desk');
    await setDefault(ann, desk.link);
    expect((await ann.app('POST', 'account/delete', { confirm: ann.email })).status).toBe(200);
    expect(kept(ann)).toBeNull();
  });
});

describe('slugOf', () => {
  it('is the app’s: its examples, and the same @name in any script', () => {
    // The first two are tests/memory/experts.test.ts's in the app.
    expect(slugOf('Ünïcode  & Co!')).toBe('unicode-co');
    expect(slugOf('***')).toBe('');
    expect(slugOf('Release checks')).toBe('release-checks');
    expect(slugOf('Déjà vu')).toBe('deja-vu');
    expect(slugOf('テスト 実行')).toBe('テスト-実行');
    expect(slugOf(`a${'\u200b'}b`)).toBe('ab');
    expect(slugOf('x'.repeat(59) + '-y')).toBe('x'.repeat(59));
  });
});
