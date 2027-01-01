// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LIMITS,
  projectMark,
  type MeResponse,
  type PullResponse,
  type PushResult,
  type Said,
  type SwitchesAnswer,
} from '@mypi/protocol';
import { createTeam, joinTeam, openDb } from '@mypi/platform';
import { restoreFrom, SCHEMA_COMPAT, SCHEMA_VERSION } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import {
  app,
  cloudServer,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { beforeStep19, STEP_18 } from '../helpers/steps.js';
import { tempDir } from '../helpers/tmp.js';

// `mypi cloud off` (0.35.8): the server holds the last word about a project for all of a person's computers. What is off
// is gone from here for good, and nobody makes it again in that person's private workspace.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
const SITE = 'github.com/acme/site';
const API = 'github.com/acme/api';
type Error409 = { error: { message: string; code?: string } };
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
const call = <T>(who: Person, method: string, path: string, body?: object, token = who.token) =>
  v1<T>(server.base, token, method, path, body, 3);
const create = (who: Person, remote: string, team?: string) =>
  call<{ id: string }>(who, 'POST', 'projects', {
    name: remote.split('/').at(-1),
    remote,
    ...(team ? { team } : {}),
  });
/** Up to where a computer has read all that this person has. */
const read = async (who: Person) => (await call<PullResponse>(who, 'GET', 'pull')).body.cursors;
/** A computer of theirs says this, and has read everything before. */
const say = async (who: Person, words: object[], more: object = {}) =>
  call<SwitchesAnswer>(who, 'POST', 'switches', { words, seen: await read(who), ...more });
const word = (who: Person, key: string, off: boolean, more: Partial<Said> = {}): Said => ({
  mark: projectMark(who.id, key),
  off,
  ago: 0,
  ...more,
});
const switches = (who: Person, off: boolean, ...keys: string[]) =>
  say(
    who,
    keys.map((key) => word(who, key, off)),
  );
/** What the server says of these projects: off, on, or nothing. */
const state = async (who: Person, ...keys: string[]) => {
  const words = (await me(who)).switches?.words ?? [];
  return keys.map((key) => {
    const found = words.find(({ mark }) => mark === projectMark(who.id, key));
    return found ? (found.off ? 'off' : 'on') : 'nothing';
  });
};
const push = async (who: Person, ...ops: object[]) =>
  (await call<{ results: { ok: boolean; code?: string }[] }>(who, 'POST', 'push', { ops })).body
    .results;
const me = async (who: Person, token = who.token) =>
  (await call<MeResponse>(who, 'GET', 'me', undefined, token)).body;
const mine = async (who: Person) => (await me(who)).projects.find((p) => p?.remote === 'me:')!.id;
/** Every table that holds these words anywhere. The search is asked as a search asks. */
function holding(words: string): string[] {
  const { db } = server.ctx;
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
  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM notes_fts WHERE notes_fts MATCH ?')
    .get(`"${words}"`) as { n: number };
  return [...found, ...(n ? ['notes_fts'] : [])].sort();
}
/** Ann's site, with a note, a result, topics, and in her own project a kept note and a summary of it. */
async function site(marker = 'QUARTZ') {
  const { id } = (await create(ann, SITE)).body;
  const own = await mine(ann);
  const kept = { ...note(`${marker} kept`), scope: SITE, scopeName: 'site' };
  const summary = { summary: `${marker} session`, session: 's1', source: 'extract' };
  const results = await push(
    ann,
    op(id, { kind: 'note', uid: 'n1', patch: note(`${marker} note`) }),
    op(id, {
      kind: 'run',
      uid: `${ann.id}:r1`,
      patch: { name: 'speed', report: `${marker} report` },
    }),
    op(own, { kind: 'note', uid: 'n2.me', patch: kept }),
    op(own, { kind: 'summary', uid: 'e1', patch: { ...summary, scope: SITE, scopeName: 'site' } }),
    op(own, {
      kind: 'summary',
      uid: 'e2',
      patch: { ...summary, summary: 'Of the api', scope: API },
    }),
    op(own, { kind: 'note', uid: 'n3', patch: { ...note('About Ann herself'), scope: '' } }),
  );
  expect(results.filter((r) => !r.ok)).toEqual([]);
  for (const [project, uid] of [
    [id, 'n1'],
    [own, 'n2.me'],
  ])
    await call(ann, 'PUT', `topics/${project}`, { topics: [{ uid, name: `${marker} topic` }] });
  expect(holding(marker)).toEqual(['note_topics', 'notes_fts', 'records']);
  return { id, own };
}

describe('off', () => {
  it('takes all of the project from the server, and nothing else', async () => {
    const { id, own } = await site();
    const { body } = await switches(ann, true, SITE);
    const mark = projectMark(ann.id, SITE);
    expect(body).toEqual({
      switches: {
        words: [{ mark, off: true, at: expect.any(Number) }],
        now: expect.any(Number),
        epoch: expect.stringMatching(/./),
      },
      deleted: [id],
    });
    expect(holding('QUARTZ')).toEqual([]);
    // Neither its address nor its name is kept.
    expect(holding(SITE)).toEqual([]);
    const pulled = await call<{ records: { uid: string; deleted: boolean }[] }>(ann, 'GET', 'pull');
    // Her computers are not told "forgotten": those keep what they have.
    expect(pulled.body.records.map((r) => [r.uid, r.deleted])).toEqual([
      ['e2', false],
      ['n3', false],
    ]);
    const now = await me(ann);
    expect(now.switches?.words).toEqual(body.switches.words);
    expect(now.projects.map((p) => p?.id)).toEqual([own]);
  });

  it('nobody makes it again in her private workspace, whatever port its address names', async () => {
    await site();
    await switches(ann, true, SITE);
    for (const remote of [SITE, 'github.com:22/acme/site', 'GitHub.com/Acme/Site']) {
      const { status, body } = await call<Error409>(ann, 'POST', 'projects', { name: 's', remote });
      expect(status, remote).toBe(409);
      expect(body.error.code).toBe('switched-off');
      expect(body.error.message).toContain('`mypi upgrade`, then `mypi cloud on`');
    }
    // Nor does another project become it.
    const folder = (await create(ann, `gitroot:${'a'.repeat(40)}`)).body.id;
    const key = await call<Error409>(ann, 'POST', `projects/${folder}/key`, { key: SITE });
    expect([key.status, key.body.error.code]).toEqual([409, 'switched-off']);
    // And her own project takes nothing of it, by a new note, a new summary or a change.
    const own = await mine(ann);
    const kept = { ...note('QUARTZ again'), scope: SITE, scopeName: 'site' };
    const refused = await push(
      ann,
      op(own, { kind: 'note', uid: 'n9.me', patch: kept }),
      op(own, {
        kind: 'summary',
        uid: 'e9',
        patch: { summary: 'QUARTZ', session: 's', scope: SITE },
      }),
      op(own, { kind: 'note', uid: 'n2.me', patch: { text: 'QUARTZ changed' } }),
    );
    expect(refused.map((r) => [r.ok, r.code])).toEqual([
      [false, 'switched-off'],
      [false, 'switched-off'],
      [false, undefined],
    ]);
    expect(holding('QUARTZ')).toEqual([]);
  });

  it('on again, everything is as before', async () => {
    await site();
    await switches(ann, true, SITE);
    const { body } = await switches(ann, false, SITE);
    expect([body.deleted, await state(ann, SITE)]).toEqual([[], ['on']]);
    await site('MARBLE');
    expect(holding('MARBLE')).toEqual(['note_topics', 'notes_fts', 'records']);
  });

  it('is hers alone: it says nothing of the same repository of someone else, or of a team', async () => {
    const ben = await signUp(server, 'Ben');
    const team = String(createTeam(server.ctx.db, ben.id, 'Acme').id);
    joinTeam(server.ctx.db, team, ann.id);
    await site();
    const his = (await create(ben, SITE)).body.id;
    const { body } = await switches(ann, true, SITE);
    expect(body.deleted).toHaveLength(1);
    expect((await me(ben)).switches?.words).toEqual([]);
    expect((await me(ben)).projects.map((p) => p?.id)).toContain(his);
    // A team has it, or gets it: she sees it there, also when she makes it.
    const shared = await create(ann, SITE, team);
    expect(shared.status).toBe(200);
    expect((await switches(ann, true, SITE)).body.deleted).toEqual([]);
    expect((await me(ann)).projects.map((p) => p?.id)).toContain(shared.body.id);
    // By Ann's fingerprint nobody else switches anything.
    const { body: none } = await say(ann, [word(ben, SITE, true, { project: his })]);
    expect(none.deleted).toEqual([]);
    expect((await me(ben)).projects.map((p) => p?.id)).toContain(his);
  });

  it('leaves what she keeps of a team’s project where it is, until the team has it no more', async () => {
    const team = String(createTeam(server.ctx.db, ann.id, 'Acme').id);
    await switches(ann, true, SITE);
    const shared = (await create(ann, SITE, team)).body.id;
    const own = await mine(ann);
    const kept = { ...note('QUARTZ kept'), scope: SITE, scopeName: 'site' };
    const summary = { summary: 'QUARTZ session', session: 's1', source: 'extract', scope: SITE };
    const sent = await push(
      ann,
      op(own, { kind: 'note', uid: 'n5.me', patch: kept }),
      op(own, { kind: 'summary', uid: 'e5', patch: summary }),
    );
    expect(sent.map((r) => r.ok)).toEqual([true, true]);
    await switches(ann, true, SITE);
    await server.close();
    server = await cloudServer(dir.path);
    expect(holding('QUARTZ')).toEqual(['notes_fts', 'records']);
    // Her computer says it again once the team has it no more.
    await call(ann, 'DELETE', `projects/${shared}`);
    await switches(ann, true, SITE);
    expect(holding('QUARTZ')).toEqual([]);
  });

  it('is also what "Stop syncing" on the dashboard does with a private project', async () => {
    const { id } = await site();
    expect((await app(server.base, ann.cookie, 'DELETE', `projects/${id}`)).status).toBe(200);
    expect(holding('QUARTZ')).toEqual([]);
    expect((await create(ann, SITE)).status).toBe(409);
    // A team's project that is deleted is no switch of hers.
    const team = String(createTeam(server.ctx.db, ann.id, 'Acme').id);
    const shared = (await create(ann, API, team)).body.id;
    expect((await app(server.base, ann.cookie, 'DELETE', `projects/${shared}`)).status).toBe(200);
    expect((await create(ann, API)).status).toBe(200);
  });

  it('her other computers hear of it at once', async () => {
    await site();
    const laptop = await signInComputer(server.base, ann.cookie, 'laptop');
    const stop = new AbortController();
    const res = await fetch(`${server.base}/v1/events`, {
      headers: { authorization: `Bearer ${laptop.token}`, 'x-mypi-api': '3' },
      signal: stop.signal,
    });
    const reader = res.body!.getReader();
    await switches(ann, true, SITE);
    let heard = '';
    while (!heard.includes('event: member'))
      heard += new TextDecoder().decode((await reader.read()).value);
    stop.abort();
    expect((await me(ann, laptop.token)).switches?.words).toMatchObject([{ off: true }]);
  });

  it('goes with the account', async () => {
    await site();
    await switches(ann, true, SITE);
    const gone = await app(server.base, ann.cookie, 'POST', 'account/delete', {
      confirm: ann.email,
    });
    expect(gone.status).toBe(200);
    expect(server.ctx.db.prepare('SELECT * FROM switches').all()).toEqual([]);
  });
});

describe('two words about one project', () => {
  const MINUTE = 60_000;
  it('the newest counts, whichever computer brings it first', async () => {
    const { id } = await site();
    // On, a minute ago. The other computer brings its "off" of an hour ago only now: that is over.
    await say(ann, [word(ann, SITE, false, { ago: MINUTE })]);
    const late = await say(ann, [word(ann, SITE, true, { ago: 60 * MINUTE })]);
    expect([late.body.deleted, await state(ann, SITE)]).toEqual([[], ['on']]);
    expect((await me(ann)).projects.map((p) => p?.id)).toContain(id);
    // One of 30 seconds ago is newer.
    const newer = await say(ann, [word(ann, SITE, true, { ago: MINUTE / 2 })]);
    expect([newer.body.deleted, await state(ann, SITE)]).toEqual([[id], ['off']]);
    // And so is what she says this moment, at any computer, whatever its clock says.
    expect((await switches(ann, false, SITE)).body.switches.words).toMatchObject([{ off: false }]);
    expect((await switches(ann, true, SITE)).body.switches.words).toMatchObject([{ off: true }]);
  });

  it('one that nobody knows the time of is older than any other, and counts alone', async () => {
    await site();
    await switches(ann, false, SITE);
    await say(ann, [word(ann, SITE, true, { ago: null })]);
    expect(await state(ann, SITE)).toEqual(['on']);
    // Nobody ever said anything of the api: she switched it off with MyPi 0.35.6, and it had come back.
    const { id } = (await create(ann, API)).body;
    const { body } = await say(ann, [word(ann, API, true, { ago: null })]);
    expect([body.deleted, await state(ann, API)]).toEqual([[id], ['off']]);
  });

  it('said of another name, "off" keeps a project from being made, and takes none away', async () => {
    const { id } = await site();
    const there = await say(ann, [word(ann, SITE, true, { hold: true })]);
    expect([there.body.deleted, await state(ann, SITE)]).toEqual([[], ['nothing']]);
    expect((await me(ann)).projects.map((p) => p?.id)).toContain(id);
    await say(ann, [word(ann, API, true, { hold: true })]);
    expect((await create(ann, API)).status).toBe(409);
  });

  it('a project goes by its number too, when its address is another by now', async () => {
    const { id } = (await create(ann, `gitroot:${'b'.repeat(40)}`)).body;
    await call(ann, 'POST', `projects/${id}/key`, { key: SITE });
    // Her laptop knows the first name only.
    const { body } = await say(ann, [
      word(ann, `gitroot:${'b'.repeat(40)}`, true, { project: id }),
    ]);
    expect([body.deleted, await state(ann, SITE)]).toEqual([[id], ['off']]);
    expect((await create(ann, SITE)).status).toBe(409);
    // Not one of somebody else, or of a team.
    const ben = await signUp(server, 'Ben');
    const his = (await create(ben, API)).body.id;
    const team = String(createTeam(server.ctx.db, ann.id, 'Acme').id);
    const shared = (await create(ann, API, team)).body.id;
    const more = await say(ann, [
      word(ann, 'github.com/acme/other', true, { project: his }),
      word(ann, 'github.com/acme/another', true, { project: shared }),
    ]);
    expect(more.body.deleted).toEqual([]);
    expect((await me(ben)).projects.map((p) => p?.id)).toContain(his);
    expect((await me(ann)).projects.map((p) => p?.id)).toContain(shared);
  });

  it('deletes nothing that the computer which says so has not read', async () => {
    const { id, own } = await site();
    const seen = await read(ann);
    const refused = async (more: object) => {
      const words = [word(ann, SITE, true)];
      const { status, body } = await call<Error409>(ann, 'POST', 'switches', { words, ...more });
      expect([status, body.error.code]).toEqual([409, 'not-read']);
      // As if nobody had said anything.
      expect(await state(ann, SITE)).toEqual(['nothing']);
      expect(holding('QUARTZ')).toEqual(['note_topics', 'notes_fts', 'records']);
    };
    // It says nothing, knows nothing of the project, or of her own one.
    await refused({});
    await refused({ seen: { ...seen, [id]: undefined } });
    await refused({ seen: { ...seen, [own]: 0 } });
    // A note from her phone came in since, or a note that she keeps.
    await push(ann, op(id, { kind: 'note', uid: 'n5', patch: note('From the phone') }));
    await refused({ seen });
    const now = await read(ann);
    const kept = { ...note('Kept on the phone'), scope: SITE, scopeName: 'site' };
    await push(ann, op(own, { kind: 'note', uid: 'n6.me', patch: kept }));
    await refused({ seen: now });
    // What is new of another project is no reason.
    const all = await read(ann);
    await push(ann, op(own, { kind: 'summary', uid: 'e9', patch: { summary: 'x', scope: API } }));
    const { body } = await say(ann, [word(ann, SITE, true)], { seen: all });
    expect(body.deleted).toEqual([id]);
    expect(holding('QUARTZ')).toEqual([]);
  });

  it('by its number too, a word counts only where nothing newer was said', async () => {
    const { id } = await site();
    await switches(ann, false, SITE);
    // On the train she had said "off", ten minutes before she said "on" at home.
    const late = { ago: 600_000, project: id };
    const { body } = await say(ann, [
      word(ann, SITE, true, late),
      word(ann, `gitroot:${'b'.repeat(40)}`, true, late),
    ]);
    expect([body.deleted, await state(ann, SITE)]).toEqual([[], ['on']]);
    expect((await me(ann)).projects.map((p) => p?.id)).toContain(id);
  });

  it('records of her own project go by their id, where they name no project', async () => {
    const own = await mine(ann);
    const kept = { ...note('QUARTZ kept'), scope: '', scopeName: 'trial' };
    await push(ann, op(own, { kind: 'note', uid: 'n7.me', patch: kept }));
    await push(
      ann,
      op(own, { kind: 'note', uid: 'n8', patch: { ...note('About Ann'), scope: '' } }),
    );
    // A folder that never synced has no key, so there is nothing to say of it but this.
    await say(ann, [], { records: ['n7.me'] });
    expect(holding('QUARTZ')).toEqual([]);
    expect(holding('About Ann')).toEqual(['notes_fts', 'records']);
  });

  describe('a note that two of her computers bring, after the project was off', () => {
    const MINUTE = 60_000;
    const WHEN = { text: 90 * MINUTE, type: 90 * MINUTE, status: 90 * MINUTE, paths: 90 * MINUTE };
    /** The desk knows it as it was an hour and a half ago, and gave it other words since. */
    const desk = { patch: note('The parser reads TOML'), ages: { ...WHEN, text: 10 * MINUTE } };
    /** The laptop marked it wrong before "off", which the desk had not heard, and changed nothing since. */
    const lap = {
      patch: { ...note('The parser reads YAML'), status: 'retired' },
      ages: { ...WHEN, type: 60 * MINUTE, status: 60 * MINUTE },
    };
    const send = async (project: string, more: object, uid = 'w1') => {
      const { body } = await call<{ results: PushResult[] }>(ann, 'POST', 'push', {
        ops: [op(project, { kind: 'note', uid, before: null, ...more })],
      });
      return body.results[0]!;
    };
    const says = (result: PushResult) => [result.record?.data.text, result.record?.data.status];
    const pulled = async (project: string, query: string) => {
      const { body } = await call<PullResponse>(ann, 'GET', `pull?since=${project}:0${query}`);
      return body.records.find((r) => r.uid === 'w1')!;
    };

    it.each(['the desk first', 'the laptop first'])(
      'has of each part what was changed last: %s',
      async (order) => {
        const { id } = await site();
        const both = order === 'the desk first' ? [desk, lap] : [lap, desk];
        for (const one of both) expect((await send(id, one)).ok).toBe(true);
        expect(says(await send(id, both[0]!))).toEqual(['The parser reads TOML', 'retired']);
        const { version, times } = await pulled(id, '&times=1');
        expect(version).toBe(2);
        // Since when, by the server's clock: only for a computer that asks.
        expect(Math.round((Date.now() - times!.text!) / MINUTE)).toBe(10);
        expect(Math.round((Date.now() - times!.status!) / MINUTE)).toBe(60);
        expect(await pulled(id, '')).not.toHaveProperty('times');
      },
    );

    it('a change says how old it is, too', async () => {
      const { id } = await site();
      await send(id, desk);
      // Written on the train five minutes ago, and sent now: older than nothing that is there.
      await send(id, {
        patch: { text: 'The parser reads JSON' },
        before: { text: desk.patch.text },
        ages: { text: 5 * MINUTE },
      });
      const { times } = await pulled(id, '&times=1');
      expect(Math.round((Date.now() - times!.text!) / MINUTE)).toBe(5);
      expect(Math.round((Date.now() - times!.status!) / MINUTE)).toBe(90);
      // So her words of three minutes ago win, which another computer sends with the whole note.
      const whole = { ...desk, ages: { ...WHEN, text: 3 * MINUTE } };
      expect(says(await send(id, whole))).toEqual(['The parser reads TOML', 'active']);
    });

    it('a change that comes after that is the newest', async () => {
      const { id } = await site();
      await send(id, desk);
      const change = { patch: { status: 'pinned' }, before: { status: 'active' } };
      expect((await send(id, change)).record?.data.status).toBe('pinned');
      expect(says(await send(id, lap))).toEqual(['The parser reads TOML', 'pinned']);
    });

    it('where an older MyPi was first, what is there stays, and the other computer gets it', async () => {
      await switches(ann, true, SITE);
      await switches(ann, false, SITE);
      const { id } = await site();
      const { patch } = lap;
      await send(id, { patch });
      const refused = await send(id, desk);
      expect([refused.ok, refused.code, ...says(refused)]).toEqual([
        false,
        'exists',
        'The parser reads YAML',
        'retired',
      ]);
      // It says the same: then there is nothing to ask, and from now on the server knows since when.
      expect((await send(id, lap)).ok).toBe(true);
      expect(says(await send(id, desk))).toEqual(['The parser reads TOML', 'retired']);
    });

    it('in a project that nobody ever switched off, a whole note wins as before', async () => {
      const { id } = await site();
      await send(id, { patch: lap.patch });
      expect(says(await send(id, { patch: desk.patch }))).toEqual([
        'The parser reads TOML',
        'active',
      ]);
      // Since when its parts are so: the words and the state are new, and the rest is as old as the note.
      const { times } = await pulled(id, '&times=1');
      expect(times).toMatchObject({ status: times!.text, paths: times!.type });
      expect(times!.type).toBeLessThanOrEqual(times!.text!);
    });

    it('and in a project of a team, where each change counts as it comes, nothing is written down', async () => {
      const team = String(createTeam(server.ctx.db, ann.id, 'Acme').id);
      const id = (await create(ann, SITE, team)).body.id;
      await send(id, desk);
      await send(id, { patch: { text: 'The parser reads JSON' }, before: { text: 'x' } });
      expect(await pulled(id, '&times=1')).not.toHaveProperty('times');
    });
  });

  it('an older MyPi does not put its old words, or an old state, in the place of newer ones', async () => {
    await site();
    await switches(ann, true, SITE);
    await switches(ann, false, SITE);
    const { id, own } = await site();
    const sent = async (project: string, uid: string, patch: object) => {
      const { body } = await call<{ results: PushResult[] }>(ann, 'POST', 'push', {
        ops: [op(project, { kind: 'note', uid, before: null, patch })],
      });
      return body.results[0]!.code ?? body.results[0]!.ok;
    };
    expect(await sent(id, 'n1', note('What it was before'))).toBe('exists');
    expect(await sent(id, 'n1', { ...note('QUARTZ note'), status: 'retired' })).toBe('exists');
    expect(await sent(id, 'n1', note('QUARTZ note'))).toBe(true);
    const kept = { ...note('What it was before'), scope: SITE, scopeName: 'site' };
    expect(await sent(own, 'n2.me', kept)).toBe('exists');
    expect(holding('What it was before')).toEqual([]);
  });

  it('what comes back into her own project counts on from the version it had', async () => {
    const { own } = await site();
    const change = (text: string) =>
      call<{ results: { record: { version: number } }[] }>(ann, 'POST', 'push', {
        ops: [op(own, { kind: 'note', uid: 'n2.me', patch: { text } })],
      });
    await change('QUARTZ twice');
    expect((await change('QUARTZ thrice')).body.results[0]!.record.version).toBe(3);
    await switches(ann, true, SITE);
    await switches(ann, false, SITE);
    const again = { ...note('QUARTZ is back'), scope: SITE, scopeName: 'site' };
    const { body } = await call<{ results: { record: { version: number } }[] }>(
      ann,
      'POST',
      'push',
      {
        ops: [op(own, { kind: 'note', uid: 'n2.me', patch: again })],
      },
    );
    // A computer that was asleep all the while knows version 3, and takes this for the newer one.
    expect(body.results[0]!.record.version).toBe(4);
  });
});

const MARK = 'a'.repeat(64);
describe('what is asked', () => {
  it.each([
    [{}, /at least one/],
    [{ words: [] }, /at least one/],
    [{ words: SITE }, /at least one/],
    [{ words: [null] }, /fingerprint/],
    [{ words: [{ mark: SITE, off: true, ago: 0 }] }, /fingerprint/],
    [{ words: [{ mark: MARK, off: 'yes', ago: 0 }] }, /off/],
    [{ words: [{ mark: MARK, off: true }] }, /how long ago/],
    [{ words: [{ mark: MARK, off: true, ago: -1 }] }, /how long ago/],
    [{ words: [{ mark: MARK, off: true, ago: 0, hold: 'yes' }] }, /word/],
    [
      { words: Array(LIMITS.switchesPerCall + 1).fill({ mark: MARK, off: true, ago: 0 }) },
      /at most 100/,
    ],
    [{ words: [{ mark: MARK, off: true, ago: 0, project: 7 }] }, /project/],
    [{ words: [{ mark: MARK, off: true, ago: 0 }], seen: 'all' }, /read/],
    [{ words: [{ mark: MARK, off: true, ago: 0 }], seen: { p_1: -1 } }, /read/],
    [{ words: [{ mark: MARK, off: true, ago: 0 }], records: Array(1001).fill('n1') }, /fewer/],
  ])('has to be right: %j', async (body, says) => {
    const answer = await call<Error409>(ann, 'POST', 'switches', body);
    expect(answer.status).toBe(400);
    expect(answer.body.error.message).toMatch(says);
    expect((await me(ann)).switches?.words).toEqual([]);
  });

  it('has room for many, and drops the oldest that are on first', async () => {
    const mark = (n: number) => n.toString(16).padStart(64, '0');
    const row = server.ctx.db.prepare(
      'INSERT INTO switches(user, mark, off, at) VALUES (?, ?, ?, ?)',
    );
    for (let i = 0; i < LIMITS.switches; i++) row.run(ann.id, mark(i), i < 2 ? 0 : 1, i);
    const off = async (n: number) => {
      const words = [{ mark: mark(n), off: true, ago: 0 }];
      const answer = await call<SwitchesAnswer & Error409>(ann, 'POST', 'switches', { words });
      const on = answer.body.switches?.words.filter((one) => !one.off).map((one) => one.mark);
      return { ...answer, on };
    };
    expect((await off(5000)).on).toEqual([mark(1)]);
    expect((await off(5001)).on).toEqual([]);
    const full = await off(5002);
    expect([full.status, full.body.error.message]).toEqual([
      409,
      'You can switch off up to 2000 projects.',
    ]);
    expect((await me(ann)).switches?.words).toHaveLength(LIMITS.switches);
    // What is known already may always change.
    expect((await off(5001)).status).toBe(200);
  });

  it('is offered where people have a private workspace, and only there', async () => {
    const features = async (base: string) =>
      ((await (await fetch(`${base}/v1/info`)).json()) as { features: string[] }).features;
    expect(await features(server.base)).toContain('switches');
    const other = await tempDir();
    const team = await cloudServer(other.path, { mode: 'team' });
    try {
      expect(await features(team.base)).not.toContain('switches');
    } finally {
      await team.close();
      await other.cleanup();
    }
  });
});

describe('a restore', () => {
  it('does not bring back what was switched off since the copy', async () => {
    await site();
    await create(ann, API);
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 14, 'server');
    await switches(ann, true, SITE);
    await server.close();
    expect(restoreFrom(join(dir.path, 'server'), copy).gaveBack).toBeNull();
    server = await cloudServer(dir.path);
    expect(holding('QUARTZ')).toEqual([]);
    expect((await create(ann, SITE)).status).toBe(409);
    // Everything else of the copy is there.
    const now = await me(ann);
    expect(now.projects.map((p) => p?.remote).sort()).toEqual([API, 'me:']);
    expect(holding('Of the api')).toEqual(['records']);
    // Turned on since, it stays on.
    const off = await snapshot(server.ctx.db, join(dir.path, 'copies-2'), 14, 'server');
    await switches(ann, false, SITE);
    await server.close();
    restoreFrom(join(dir.path, 'server'), off);
    server = await cloudServer(dir.path);
    expect((await create(ann, SITE)).status).toBe(200);
  });
});

describe('a release that knows no switches', () => {
  it('may let a project back in: it goes when this one starts again', async () => {
    await site();
    await switches(ann, true, SITE);
    // As 0.35.5 would on this data, for an older MyPi.
    const { db } = server.ctx;
    const off = db.prepare('SELECT * FROM switches').all();
    db.exec('DELETE FROM switches');
    await site('MARBLE');
    for (const row of off as { user: string; mark: string; off: number; at: number }[])
      db.prepare('INSERT INTO switches(user, mark, off, at) VALUES (?, ?, ?, ?)').run(
        row.user,
        row.mark,
        row.off,
        row.at,
      );
    await server.close();
    server = await cloudServer(dir.path);
    expect(holding('MARBLE')).toEqual([]);
    expect(holding('Of the api')).toEqual(['records']);
  });

  it('may delete an account and leave its switches: they go when this one starts again', async () => {
    const ben = await signUp(server, 'Ben');
    await switches(ben, true, SITE);
    await switches(ann, true, SITE);
    const { db } = server.ctx;
    db.prepare(
      "UPDATE users SET email = 'deleted-' || id, name = 'Former member' WHERE id = ?",
    ).run(ben.id);
    await server.close();
    server = await cloudServer(dir.path);
    expect(server.ctx.db.prepare('SELECT user FROM switches').all()).toEqual([{ user: ann.id }]);
  });
});

describe('data made by 0.35.5', () => {
  const FIXTURE = fileURLToPath(new URL('../fixtures/server-0.35.5.sqlite', import.meta.url));
  const shape = (db: DatabaseSync) =>
    new Map(
      (
        db.prepare('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL').all() as {
          type: string;
          name: string;
          sql: string;
        }[]
      ).map((row) => [`${row.type} ${row.name}`, row.sql]),
    );
  it('gets two tables and a column more, and nothing else changes: 0.35.5 still runs on it', () => {
    const data = join(dir.path, 'old');
    mkdirSync(data, { recursive: true });
    copyFileSync(FIXTURE, join(data, 'server.sqlite'));
    copyFileSync(FIXTURE, join(dir.path, 'as-it-was.sqlite'));
    const before = new DatabaseSync(join(dir.path, 'as-it-was.sqlite'), { readOnly: true });
    const was = shape(before);
    const records = before.prepare('SELECT * FROM records').all();
    before.close();
    const db = openDb(data);
    try {
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
      const now = shape(db);
      expect(
        [...now]
          .filter(([name]) => !was.has(name))
          .map(([name]) => name)
          .sort(),
      ).toEqual(
        [
          // Step 16 (0.35.7), and 17.
          'index left_behind_at',
          'index left_behind_user',
          'table left_behind',
          'table switches',
          ...STEP_18,
        ].sort(),
      );
      for (const [name, sql] of was) {
        const what = beforeStep19(name, now.get(name))!;
        if (name === 'table records') expect(what).toContain(' times TEXT,');
        expect(what.replace(' times TEXT,', ''), name).toBe(sql);
      }
      expect(db.prepare('SELECT * FROM records').all()).toEqual(
        records.map((row) => ({ ...row, times: null })),
      );
      expect(db.prepare('SELECT * FROM switches').all()).toEqual([]);
      expect(SCHEMA_COMPAT).toBe(2);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally {
      db.close();
    }
  });
});
