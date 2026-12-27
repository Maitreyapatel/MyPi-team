// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTeam, joinTeam } from '@mypi/platform';
import type { MeResponse, PushResult } from '@mypi/protocol';
import type { PeopleView, PersonView } from '../../packages/platform/src/people.js';
import type { ThreadPage } from '../../packages/platform/src/threads.js';
import type { CloudToday, TodayItem } from '../../packages/platform/src/today.js';
import { threadWords } from '../../vendor/mypi-client/packages/shared/src/words.js';
import { cloudServer, note, op, type Cloud } from '../helpers/cloud.js';
import { acme, threadId, type Acme, type Computer } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// The dashboard's pages of people (0.35, STEP3 A8) and the threads on its Today: what they say, and to
// whom. Ann does UI in acme/web, Ben backend in acme/api, and they share no project. Chen is in Ben's
// project, Dara owns the team, Gus is a guest of the project only, Eve is not here at all.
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
const ASK = 'Which port does the API use?\nI need it for the proxy.';
/** Ann asks Ben. */
const asked = async (extra: object = {}, text = ASK) =>
  (await a.ann.ask(a.team, a.ben.who.id, text, extra)).body.id;
const people = async (who: Computer) => (await who.app<PeopleView>('GET', 'people')).body;
const person = (who: Computer, id: string) => who.app<PersonView>('GET', `people/${id}`);
const page = async (who: Computer, thread: string) =>
  (await who.app<ThreadPage>('GET', `threads/${thread}`)).body;
/** What a person's Today lists of threads. */
const today = async (who: Computer) =>
  (await who.app<CloudToday>('GET', 'today?since=0')).body.needs.filter(
    (item) => item.kind === 'ask' || item.kind === 'answer',
  );
const seen = (who: Computer, item: TodayItem) => {
  const { route, body } = item.actions[0]!;
  return who.app('POST', route, body);
};

describe('People', () => {
  it('lists each team’s people by name and what their MyPi takes, and your own switch', async () => {
    const anns = await people(a.ann);
    expect(anns.teams).toEqual([
      {
        team: { id: a.team, name: 'Acme' },
        people: ['Ann', 'Ben', 'Chen', 'Dara'].map((name) => ({
          id: a[name.toLowerCase() as 'ann'].who.id,
          name,
          on: name === 'Ben',
          answers: name === 'Ben',
          work: name === 'Ben',
        })),
        yours: { on: false, answers: false, code: false, work: false },
      },
    ]);
    // "Look in my code" is for its person alone to read.
    await a.ben.put(a.team, { code: false });
    expect((await people(a.ben)).teams[0]!.yours).toEqual({
      on: true,
      answers: true,
      code: false,
      work: true,
    });
    // Someone in no team, and a guest of one project, have nobody to ask.
    for (const who of [a.eve, a.gus]) expect(await people(who)).toEqual({ teams: [], threads: [] });
  });

  it('lists the threads that go on or have news for you, on either side', async () => {
    const answered = await asked();
    await a.ben.say(answered, '8080.');
    const open = await asked({}, 'Who is on call?');
    const ids = async (who: Computer) => (await people(who)).threads.map((t) => t.id);
    expect(await ids(a.ann)).toEqual([open, answered]);
    // Ben answered one: only the other goes on for him.
    expect(await ids(a.ben)).toEqual([open]);
    const { seq } = await page(a.ann, answered);
    await a.ann.app('POST', `threads/${answered}/seen`, { seq });
    expect(await ids(a.ann)).toEqual([open]);
    for (const who of [a.chen, a.dara, a.gus, a.eve]) expect(await ids(who)).toEqual([]);
  });
});

describe('a teammate’s page', () => {
  it('has the projects you are both in and what they shared there, and nothing else of theirs', async () => {
    // Notes of Ben's, each in a place or a state of its own.
    await a.share('n_old', 'Uploads are tried 5 times.', a.api, { learned: 1_700_000_000_000 });
    await a.share('n_new', 'Staging listens on 4310.', a.api, { learned: 1_710_000_000_000 });
    await a.share('n_held', 'Batches of 64 are fastest.', a.api, {
      source: 'research',
      held: true,
    });
    await a.share('n_retired', 'Staging listens on 80.', a.api, { status: 'retired' });
    await a.share('n_chen', 'The api has no cache.', a.api, {}, a.chen);
    const mine = (await a.ben.v1<MeResponse>('GET', 'me')).body.projects;
    const own = mine.find((p) => p?.remote === 'me:')!.id;
    const secret = (
      await a.ben.v1<{ id: string }>('POST', 'projects', {
        name: 'diary',
        remote: 'github.com/ben/diary',
      })
    ).body.id;
    for (const [project, text, extra] of [
      [own, 'My salary review is in March.', { scope: '' }],
      [secret, 'A private idea of Ben’s.', {}],
    ] as const) {
      const pushed = await a.ben.v1<{ results: PushResult[] }>('POST', 'push', {
        ops: [op(project, { kind: 'note', uid: `n_${project}`, patch: note(text, extra) })],
      });
      expect(pushed.body.results).toMatchObject([{ ok: true }]);
    }
    const chens = await person(a.chen, a.ben.who.id);
    expect(chens.body).toEqual({
      id: a.ben.who.id,
      name: 'Ben',
      you: false,
      teams: [
        {
          team: { id: a.team, name: 'Acme' },
          on: true,
          answers: true,
          work: true,
          projects: [{ key: 'github.com/acme/api', name: 'api' }],
        },
      ],
      shared: [
        ['n_new', 'Staging listens on 4310.', 1_710_000_000_000],
        ['n_old', 'Uploads are tried 5 times.', 1_700_000_000_000],
      ].map(([uid, text, at]) => ({ uid, text, at, project: { id: a.api, name: 'api' } })),
      more: false,
      threads: [],
    });
    // Ann is in no project with him: she reads who he is, and neither a note nor a project's name.
    const anns = await person(a.ann, a.ben.who.id);
    expect(anns.body).toMatchObject({ name: 'Ben', shared: [], more: false });
    expect(anns.body.teams[0]!.projects).toEqual([]);
    for (const word of ['github.com', 'Staging', 'salary', 'private idea', 'Uploads'])
      expect(anns.text).not.toContain(word);
  });

  it('shows the newest 8 notes, and says that there are more', async () => {
    for (let i = 0; i < 9; i++) await a.share(`n_${i}`, `Note ${i}`);
    const { body } = await person(a.chen, a.ben.who.id);
    expect(body.shared.map((n) => n.text)).toEqual(
      [8, 7, 6, 5, 4, 3, 2, 1].map((i) => `Note ${i}`),
    );
    expect(body.more).toBe(true);
  });

  it('has your threads with them, in every team, and nobody else’s', async () => {
    const other = String(createTeam(server.ctx.db, a.ann.who.id, 'Beta Labs').id);
    joinTeam(server.ctx.db, other, a.ben.who.id);
    a.ben.set({ what: 'team', team: other, on: true, answers: true, code: true, work: false });
    await a.ben.sync();
    await a.ben.put(other, { work: false });
    const first = await asked();
    await a.ben.say(first, '8080.');
    const second = (await a.ann.ask(other, a.ben.who.id, 'Who is on call?')).body.id;
    // Chen's own thread with Ben is no business of Ann's.
    const chens = (await a.chen.ask(a.team, a.ben.who.id, 'Is staging down?')).body.id;
    const { body, text } = await person(a.ann, a.ben.who.id);
    expect(body.teams.map((t) => [t.team.name, t.work])).toEqual([
      ['Acme', true],
      ['Beta Labs', false],
    ]);
    expect(body.threads.map((t) => t.id)).toEqual([second, first]);
    expect(text).not.toContain(chens);
    expect((await person(a.ben, a.ann.who.id)).body.threads.map((t) => t.id)).toEqual([
      second,
      first,
    ]);
    expect((await person(a.chen, a.ann.who.id)).body.threads).toEqual([]);
  });

  it('is there for people of your teams only, in the same words for anyone else', async () => {
    const nobody = await person(a.ann, 'u_nobody');
    expect(nobody.status).toBe(404);
    for (const [who, id] of [
      [a.ann, a.eve.who.id],
      [a.ann, a.gus.who.id],
      [a.eve, a.ben.who.id],
      [a.gus, a.ben.who.id],
    ] as const)
      expect(await person(who, id)).toEqual(nobody);
    // Your own is Your MyPi, which has its own page.
    expect((await person(a.ben, a.ben.who.id)).body).toMatchObject({ you: true, threads: [] });
  });
});

describe('a thread on the dashboard', () => {
  it('names its project for someone who is in it, and only its key for someone who is not', async () => {
    const id = await asked({ project: 'github.com/acme/api' });
    expect(await page(a.ann, id)).toMatchObject({ project: 'github.com/acme/api', place: null });
    expect(await page(a.ben, id)).toMatchObject({ place: { id: a.api, name: 'api' } });
    // One that Ben is not in is not his to hear of.
    const nowhere = await asked({ project: 'github.com/acme/unknown' });
    expect(await page(a.ben, nowhere)).toMatchObject({ project: null, place: null });
  });

  it('waits for its person while no computer of theirs holds it; the asker never learns which', async () => {
    const id = await asked();
    const before = await page(a.ann, id);
    expect(before).toMatchObject({ needsYou: false, unread: false });
    expect((await page(a.ben, id)).needsYou).toBe(true);
    expect((await a.ben.claim(id)).status).toBe(200);
    expect((await page(a.ben, id)).needsYou).toBe(false);
    expect(await page(a.ann, id)).toEqual(before);
    // The computer went away in the middle: the claim runs out, and the question is Ben's.
    server.ctx.db.prepare('UPDATE thread_claims SET until = 1').run();
    expect((await page(a.ben, id)).needsYou).toBe(true);
  });

  it('says the same whether or not a computer is writing a draft', async () => {
    const id = await asked();
    await a.ben.claim(id);
    await a.ben.move(id, 'waiting', 'passed');
    const all = async () =>
      JSON.stringify([
        await page(a.ben, id),
        await people(a.ben),
        (await person(a.ben, a.ann.who.id)).body,
        await today(a.ben),
        await page(a.ann, id),
        await today(a.ann),
      ]);
    // That computer holds the thread, to write a draft; then it does not, with one ready or not.
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM thread_claims').get()).toEqual({
      n: 1,
    });
    const writing = await all();
    server.ctx.db.exec('DELETE FROM thread_claims');
    expect(await all()).toBe(writing);
    expect(writing).toContain('"needsYou":true');
    expect(writing).not.toMatch(/draft/i);
  });
});

describe('threads on Today', () => {
  it('a question waits for its person, and an answer for who asked, in a computer’s words', async () => {
    const id = await asked();
    const waiting = await today(a.ben);
    expect(waiting).toEqual([
      {
        id: `ask:${id}`,
        kind: 'ask',
        title: 'Ann asks: Which port does the API use?',
        detail: 'Open it to answer in your own words.',
        actions: [],
        at: (await page(a.ben, id)).updated,
        href: `#/threads/${id}`,
      },
    ]);
    // Ann is in no project here that Ben is in, and has nothing to read yet.
    expect(await today(a.ann)).toEqual([]);
    // One of his computers takes it up, and passes it to him.
    await a.ben.claim(id);
    expect(await today(a.ben)).toEqual([]);
    await a.ben.move(id, 'waiting', 'passed');
    expect((await today(a.ben)).map((item) => item.id)).toEqual([`ask:${id}`]);
    await a.ben.say(id, 'Port 8080.\n\nThe proxy is on 80.');
    expect(await today(a.ben)).toEqual([]);
    const [answer] = await today(a.ann);
    expect(answer).toMatchObject({
      id: `answer:${id}`,
      kind: 'answer',
      title: 'Ben answered: Which port does the API use?',
      detail: 'Port 8080. The proxy is on 80.',
      href: `#/threads/${id}`,
      actions: [{ label: 'Dismiss', done: 'Dismissed.' }],
    });
    // Read, here or on any computer of hers: it is no news. Another answer is.
    expect((await seen(a.ann, answer!)).status).toBe(200);
    expect(await today(a.ann)).toEqual([]);
    await a.ben.say(id, 'Sorry, 8081.');
    expect((await today(a.ann)).map((item) => item.detail)).toEqual(['Sorry, 8081.']);
  });

  it('names the project for someone who is in it, and a request as one', async () => {
    const id = await asked({ kind: 'work', project: 'github.com/acme/api' }, 'Add a retry button');
    expect(await today(a.ben)).toMatchObject([
      {
        title: 'Ann requests work: Add a retry button',
        project: { name: 'api', scope: a.api },
      },
    ]);
    // Each end of a request is news in the words of the client's own Today.
    const news = async () => (await today(a.ann))[0];
    await a.ben.move(id, 'waiting', 'declined');
    expect(await news()).toMatchObject({ title: 'You asked Ben: Add a retry button' });
    const words = async () => {
      const t = await page(a.ann, id);
      return threadWords({ ...t, mine: true, name: 'Ben' });
    };
    expect((await news())!.detail).toBe(await words());
    await a.ben.move(id, 'declined', 'working');
    expect(await news()).toBeUndefined();
    await a.ben.move(id, 'working', 'failed');
    expect((await news())!.detail).toBe(await words());
    await a.ben.move(id, 'failed', 'working');
    await a.ben.move(id, 'working', 'checked');
    await a.ben.propose(id);
    expect((await news())!.detail).toBe(await words());
  });

  it('cuts a long answer, and is nobody else’s: not the team’s owner, not a teammate in the project', async () => {
    const id = await asked({ project: 'github.com/acme/api' });
    await a.ben.say(id, 'word '.repeat(400));
    const [answer] = await today(a.ann);
    expect(answer!.detail).toHaveLength(600);
    expect(answer!.detail!.endsWith('…')).toBe(true);
    await asked({ id: threadId() }, 'Who is on call?');
    for (const who of [a.chen, a.dara, a.gus, a.eve]) {
      const { text } = await who.app('GET', 'today?since=0');
      expect(text).not.toMatch(/"(ask|answer)"|on call|which port|word word/i);
    }
  });
});
