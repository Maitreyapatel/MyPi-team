// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as Client from '../../vendor/mypi-client/packages/shared/src/types.js';
import type * as Platform from '../../packages/platform/src/today.js';
import { homeRun } from '../../packages/platform/src/today.js';
import {
  app,
  cloudServer,
  joinByInvite,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { fakeLink } from '../helpers/links.js';
import { tempDir } from '../helpers/tmp.js';

// Today (what needs you, what runs, what ended), the older inbox, and Account's one list of
// computers. Each person sees only the projects they are in, and never their own notes as waiting
// for them.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let carl: Person;
let project = '';
interface Item {
  project: string;
  projectName: string;
  uid: string;
  text: string;
  author: string;
}
interface Inbox {
  waiting: Item[];
  conflicts: Item[];
  comments: { project: string; on: { kind: string; uid: string }; text: string; author: string }[];
  running: unknown[];
  recent: { action: string; project: string; projectName: string; actor: string | null }[];
}
const inbox = async (who: Person) =>
  (await app<Inbox>(server.base, who.cookie, 'GET', 'inbox')).body;
let n = 0;
const push = async (who: Person, ...ops: Record<string, unknown>[]) => {
  const res = await v1<{ results: { ok: boolean; error?: string }[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops: ops.map((op) => ({ opId: `op-overview-${++n}-${Date.now()}`, project, ...op })) },
  );
  expect(res.body.results.filter((r) => !r.ok)).toEqual([]);
};
const note = (uid: string, text: string, extra: Record<string, unknown> = {}) => ({
  kind: 'note',
  uid,
  patch: { text, type: 'fact', status: 'active', source: 'session', ...extra },
});
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  carl = await signUp(server, 'Carl');
  const team = await app<{ id: string }>(server.base, ann.cookie, 'POST', 'teams', {
    name: 'Harbour',
  });
  const invite = await app<{ link: string }>(
    server.base,
    ann.cookie,
    'POST',
    `teams/${team.body.id}/invites`,
    { role: 'member', days: 7 },
  );
  bob = await joinByInvite(server, invite.body.link, 'Bob');
  const made = await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
    name: 'harbour-api',
    remote: 'github.com/harbour/api',
    team: team.body.id,
  });
  project = made.body.id;
  // Ann learns a note from research (it waits for a teammate's OK) and edits one twice at once.
  await push(ann, note('n_held', 'Batch size 64 is fastest.', { source: 'research' }));
  await push(ann, note('n_port', 'The API listens on port 8080.'));
  for (const port of ['9090', '7070'])
    await push(ann, {
      kind: 'note',
      uid: 'n_port',
      patch: { text: `The API listens on port ${port}.` },
      before: { text: 'The API listens on port 8080.' },
    });
  // Bob comments on Ann's note.
  await push(bob, {
    kind: 'comment',
    uid: 'c_1',
    patch: { on: 'note:n_port', text: 'Still true?' },
  });
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});

describe("Home's inbox", () => {
  it("shows a teammate's note waiting for your OK, never your own", async () => {
    expect((await inbox(bob)).waiting.map((w) => w.uid)).toEqual(['n_held']);
    expect((await inbox(bob)).waiting[0]).toMatchObject({
      projectName: 'harbour-api',
      author: 'Ann',
    });
    expect((await inbox(ann)).waiting).toEqual([]);
  });

  it('shows a note with two versions to everyone in the project', async () => {
    expect((await inbox(ann)).conflicts.map((c) => c.uid)).toEqual(['n_port']);
    expect((await inbox(bob)).conflicts.map((c) => c.uid)).toEqual(['n_port']);
  });

  it('shows comments on what you wrote, not your own comments', async () => {
    const forAnn = (await inbox(ann)).comments;
    expect(forAnn).toHaveLength(1);
    expect(forAnn[0]).toMatchObject({ on: { kind: 'note', uid: 'n_port' }, author: 'Bob' });
    expect((await inbox(bob)).comments).toEqual([]);
  });

  it('lists recent changes in your projects, newest first', async () => {
    const recent = (await inbox(ann)).recent;
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.every((r) => r.project === project && r.projectName === 'harbour-api')).toBe(
      true,
    );
    expect(recent[0]!.actor).toBe('Bob');
  });

  it('shows nothing of projects you are not in', async () => {
    expect(await inbox(carl)).toEqual({
      waiting: [],
      conflicts: [],
      comments: [],
      running: [],
      recent: [],
    });
  });
});

describe("Account's computers", () => {
  it('lists each signed-in computer once, with no memories until remote use is on', async () => {
    const res = await app<{
      remote: boolean;
      computers: { id: string; label: string; memories: unknown[] }[];
    }>(server.base, ann.cookie, 'GET', 'computers');
    expect(res.status).toBe(200);
    expect(res.body.computers.map((c) => c.label)).toEqual(["Ann's laptop"]);
    expect(res.body.computers[0]!.memories).toEqual([]);
    expect(typeof res.body.remote).toBe('boolean');
  });

  it('never shows another person their computers', async () => {
    const res = await app<{ computers: { label: string }[] }>(
      server.base,
      carl.cookie,
      'GET',
      'computers',
    );
    expect(res.body.computers.map((c) => c.label)).toEqual(["Carl's laptop"]);
  });
});

type Feed = Platform.CloudToday;
const today = async (who: Person, since?: number) =>
  (await app<Feed>(server.base, who.cookie, 'GET', `today${since ? `?since=${since}` : ''}`)).body;
const ids = (feed: Feed) => feed.needs.map((item) => item.id).sort();

describe('Today', () => {
  // After the inbox and Account tests, which count what the first seed made.
  beforeAll(async () => {
    // Ann hands work to Bob, to the whole project, and to Carl (not in the project: nobody sees it).
    const handoff = (uid: string, to: string | null, goal: string) => ({
      kind: 'handoff',
      uid,
      patch: { goal, done: 'Found the retry bug.', nextStep: 'Add a test', openThreads: [], to },
    });
    await push(
      ann,
      handoff('h_bob', bob.id, 'Fix the upload test'),
      handoff('h_all', null, 'Speed up the build'),
      handoff('h_carl', carl.id, 'Not for Bob'),
    );
    // Results: Bob's run that failed an hour ago, Ann's that ended two hours ago and last week.
    const run = (uid: string, state: string, finished: number) => ({
      kind: 'run',
      uid,
      patch: { name: `Run ${uid}`, state, metric: 'ms', baseline: 10, best: 8, finished },
    });
    await push(bob, run(`${bob.id}:t_broke`, 'failed', Date.now() - 3_600_000));
    await push(ann, run(`${ann.id}:t_fast`, 'done', Date.now() - 7_200_000));
    await push(ann, run(`${ann.id}:t_old`, 'done', Date.now() - 7 * 86_400_000));
    // Ann's run at work now, and a computer of hers that is offline.
    await v1(server.base, ann.token, 'PUT', 'live', {
      project,
      uid: `${ann.id}:t_live`,
      card: { name: 'Gentler grip', state: 'running', metric: 'newtons', experiments: 3, kept: 1 },
    });
    await fakeLink(server.base, ann.token, { memory: 'Work' });
  });

  it("lists what needs each person, with the client's ids for team records", async () => {
    // Bob: Ann's note waits for his OK, two hand-offs reach him, and his own run failed.
    expect(ids(await today(bob))).toEqual(
      ['failed:t_broke', 'handoff:h_all', 'handoff:h_bob', 'held:n_held'].sort(),
    );
    // Ann: the text conflict is hers to settle, and Bob commented on her note.
    expect(ids(await today(ann))).toEqual(['comment:c_1', 'conflict:n_port']);
    expect(await today(carl)).toMatchObject({ needs: [], running: [], since: { runs: [] } });
  });

  it('says what each item is, where it is, and where to open it', async () => {
    const bobs = await today(bob);
    const item = (id: string) => bobs.needs.find((n) => n.id === id)!;
    expect(item('held:n_held')).toMatchObject({
      kind: 'held',
      project: { name: 'harbour-api', scope: project },
      title: 'Batch size 64 is fastest.',
      detail: expect.stringContaining('From Ann'),
      href: `#/p/${project}/knowledge?status=held`,
    });
    expect(item('handoff:h_bob')).toMatchObject({
      kind: 'handoff',
      title: 'Fix the upload test',
      detail: 'From Ann. Next: Add a test',
      actions: [],
    });
    expect(item('handoff:h_all').detail).toBe('From Ann to the team. Next: Add a test');
    expect(item('failed:t_broke')).toMatchObject({
      kind: 'failed',
      title: `Run ${bob.id}:t_broke`,
      href: `#/p/${project}/research/${encodeURIComponent(`${bob.id}:t_broke`)}`,
    });
    const anns = await today(ann);
    expect(anns.needs.find((n) => n.kind === 'comment')).toMatchObject({
      title: 'Still true?',
      detail: 'Bob on your note: The API listens on port 9090.',
    });
    expect(anns.needs.find((n) => n.kind === 'conflict')).toMatchObject({
      title: 'The API listens on port 9090.',
      detail: 'Ann changed it at the same time: The API listens on port 7070.',
    });
  });

  it("OKs a teammate's note through the action it offers, and then it is gone", async () => {
    const held = (await today(bob)).needs.find((n) => n.id === 'held:n_held')!;
    const [ok] = held.actions;
    expect(ok).toMatchObject({ label: 'OK it', body: { action: 'ok' } });
    expect((await app(server.base, bob.cookie, 'POST', ok!.route, ok!.body)).status).toBe(200);
    expect(ids(await today(bob))).not.toContain('held:n_held');
  });

  it('shows runs at work: your own by task, as a computer lists them, and a teammate’s apart', async () => {
    expect((await today(ann)).running).toMatchObject([
      {
        id: 'run:t_live',
        kind: 'run',
        title: 'Gentler grip',
        state: 'running',
        project: { name: 'harbour-api' },
        run: { kind: 'optimize', metricName: 'newtons', experiments: 3, kept: 1 },
      },
    ]);
    expect((await today(bob)).running.map((r) => r.id)).toEqual([`run:${ann.id}:t_live`]);
  });

  it('lists results that ended since the last visit, at most a month back', async () => {
    const names = async (since?: number) => (await today(ann, since)).since.runs.map((r) => r.name);
    // Since a day ago (a visit an hour ago counts from a day ago), then since ten days ago.
    expect(await names(Date.now() - 3_600_000)).toEqual([`Run ${ann.id}:t_fast`]);
    expect(await names(Date.now() - 10 * 86_400_000)).toEqual([
      `Run ${ann.id}:t_fast`,
      `Run ${ann.id}:t_old`,
    ]);
    const { since, recent } = await today(ann);
    // A result's id is its place on this server: its project and its record.
    expect(since.runs[0]).toMatchObject({ id: `${project}/${ann.id}:t_fast`, state: 'done' });
    expect(since).toMatchObject({ summary: null, findings: [] });
    expect(since.memory).toEqual({ added: 0, changed: 0, forgot: 0, topics: 0 });
    expect(since).not.toHaveProperty('attempts');
    // What changed in the project since then, as Home listed it.
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.every((r) => r.project === project && r.projectName === 'harbour-api')).toBe(
      true,
    );
    expect((await today(carl)).recent).toEqual([]);
  });

  it('lists the projects for the rail, the most recently changed first, and only your own', async () => {
    const projects = async (who: Person) =>
      (
        await app<{ projects: { id: string; name: string }[] }>(
          server.base,
          who.cookie,
          'GET',
          'projects',
        )
      ).body.projects;
    expect((await projects(bob)).map((p) => p.name)).toEqual(['harbour-api']);
    expect((await projects(ann))[0]).toMatchObject({ id: project, name: 'harbour-api' });
    expect((await projects(carl)).map((p) => p.id)).not.toContain(project);
  });

  it("names the person's computers that are offline, and nobody else's", async () => {
    expect((await today(ann)).offline).toEqual(["Ann's laptop · Work"]);
    expect((await today(bob)).offline).toEqual([]);
    expect((await today(ann)).start).toBeNull();
  });

  it("keeps the client's field names (the type check compares them)", () => {
    type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
    const same: [
      Same<Client.TodayKind, Platform.TodayKind>,
      Same<keyof Client.TodayProject, keyof Platform.TodayProject>,
      Same<keyof Client.TodayAction, keyof Platform.TodayAction>,
      Same<keyof Client.TodayItem, keyof Platform.TodayItem>,
      Same<keyof Client.HomeRun, keyof Platform.HomeRun>,
      Same<keyof Client.TodayRunning, keyof Platform.TodayRunning>,
      Same<keyof Client.TodaySince, keyof Platform.TodaySince>,
      Same<keyof Client.TodayFeed, keyof Platform.TodayFeed>,
    ] = [true, true, true, true, true, true, true, true];
    expect(same.every(Boolean)).toBe(true);
  });
});

describe("a run's kind on Today", () => {
  const kind = (run: Record<string, unknown>) => homeRun('r', run).kind;

  it('reads the kind a card or a result says (0.29 on), whether or not it has a metric', () => {
    expect(kind({ kind: 'optimize', metric: 'ms' })).toBe('optimize');
    expect(kind({ kind: 'optimize' })).toBe('optimize');
    expect(kind({ kind: 'build' })).toBe('build');
    expect(kind({ kind: 'build', metric: 'tests_passed' })).toBe('build');
    expect(kind({ kind: 'explore' })).toBe('explore');
    expect(kind({ kind: 'explore', metric: 'ms' })).toBe('explore');
  });

  it('guesses only when it does not say (a computer before 0.29): a metric means Improve', () => {
    expect(kind({ metric: 'ms' })).toBe('optimize');
    expect(kind({})).toBe('build');
    expect(kind({ metric: null })).toBe('build');
    // A kind it does not know is no kind.
    expect(kind({ kind: 'watch', metric: 'ms' })).toBe('optimize');
    expect(kind({ kind: 7 })).toBe('build');
  });
});

interface WorkRuns {
  runs: {
    uid: string;
    project: string;
    projectName: string;
    personal: boolean;
    author: { id: string; name: string };
    mine: boolean;
    data: Record<string, unknown>;
  }[];
  live: {
    uid: string;
    project: string;
    projectName: string;
    personal: boolean;
    author: string;
    by: string;
    mine: boolean;
    card: Record<string, unknown>;
  }[];
}
const runs = async (who: Person) =>
  (await app<WorkRuns>(server.base, who.cookie, 'GET', 'runs')).body;

describe("Work's runs (0.29)", () => {
  let diary = '';
  // After Today's tests, which made the results and the run at work this list shows.
  beforeAll(async () => {
    diary = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
        name: 'diary',
        remote: 'github.com/ann/diary',
      })
    ).body.id;
    const res = await v1<{ results: { ok: boolean }[] }>(server.base, ann.token, 'POST', 'push', {
      ops: [
        {
          opId: `op-overview-diary-${Date.now()}`,
          project: diary,
          kind: 'run',
          uid: `${ann.id}:t_diary`,
          patch: {
            name: 'Quicker diary',
            state: 'done',
            playbook: [{ section: 'worked', text: 'Caching.' }],
            findings: ['Reads dominate.'],
            report: '# Quicker',
          },
        },
      ],
    });
    expect(res.body.results.every((r) => r.ok)).toBe(true);
  });

  it('lists the results in every project you are in, a teammate’s too, with names', async () => {
    const anns = await runs(ann);
    expect(anns.runs.map((r) => r.uid).sort()).toEqual(
      [`${ann.id}:t_diary`, `${ann.id}:t_fast`, `${ann.id}:t_old`, `${bob.id}:t_broke`].sort(),
    );
    const broke = anns.runs.find((r) => r.uid === `${bob.id}:t_broke`)!;
    expect(broke).toMatchObject({
      project,
      projectName: 'harbour-api',
      personal: false,
      author: { id: bob.id, name: 'Bob' },
      mine: false,
      data: { name: `Run ${bob.id}:t_broke`, state: 'failed', metric: 'ms', baseline: 10, best: 8 },
    });
    expect(anns.runs.find((r) => r.uid === `${ann.id}:t_diary`)).toMatchObject({
      projectName: 'diary',
      personal: true,
      mine: true,
    });
    // Newest first.
    const updated = anns.runs.map((r) => (r as unknown as { updated: number }).updated);
    expect(updated).toEqual([...updated].sort((a, b) => b - a));
  });

  it('keeps the report, the playbook and the findings for the result’s own page', async () => {
    const diaryRun = (await runs(ann)).runs.find((r) => r.uid === `${ann.id}:t_diary`)!;
    expect(diaryRun.data).not.toHaveProperty('report');
    expect(diaryRun.data).not.toHaveProperty('playbook');
    expect(diaryRun.data).not.toHaveProperty('findings');
    const page = await app<{ run: { data: Record<string, unknown> } }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${diary}/runs/${encodeURIComponent(`${ann.id}:t_diary`)}`,
    );
    expect(page.body.run.data).toMatchObject({
      report: '# Quicker',
      findings: ['Reads dominate.'],
    });
  });

  it('lists the runs at work with whose they are', async () => {
    expect((await runs(ann)).live).toMatchObject([
      {
        uid: `${ann.id}:t_live`,
        project,
        projectName: 'harbour-api',
        personal: false,
        by: 'Ann',
        mine: true,
        card: { name: 'Gentler grip', state: 'running' },
      },
    ]);
    expect((await runs(bob)).live).toMatchObject([{ by: 'Ann', mine: false }]);
  });

  it('shows a teammate only the projects you share, and an outsider nothing', async () => {
    const bobs = await runs(bob);
    expect(bobs.runs.map((r) => r.uid)).not.toContain(`${ann.id}:t_diary`);
    expect(bobs.runs.every((r) => r.project === project)).toBe(true);
    expect(await runs(carl)).toEqual({ runs: [], live: [] });
  });

  it('leaves out results last changed more than 30 days ago', async () => {
    server.ctx.db
      .prepare('UPDATE records SET updated = ? WHERE uid = ?')
      .run(Date.now() - 40 * 86_400_000, `${ann.id}:t_old`);
    expect((await runs(ann)).runs.map((r) => r.uid)).not.toContain(`${ann.id}:t_old`);
    // A project's own list keeps every result.
    const all = await app<{ runs: { uid: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${project}/runs`,
    );
    expect(all.body.runs.map((r) => r.uid)).toContain(`${ann.id}:t_old`);
  });

  it('keeps the kind a result says, and refuses a kind it does not know (0.29)', async () => {
    const send = (uid: string, kind: string) =>
      v1<{ results: { ok: boolean; error?: string }[] }>(server.base, ann.token, 'POST', 'push', {
        ops: [
          {
            opId: `op-overview-${uid}-${Date.now()}`,
            project: diary,
            kind: 'run',
            uid: `${ann.id}:${uid}`,
            patch: { name: 'Smaller bundle', state: 'done', kind },
          },
        ],
      });
    expect((await send('t_build', 'build')).body.results[0]).toMatchObject({ ok: true });
    const listed = (await runs(ann)).runs.find((r) => r.uid === `${ann.id}:t_build`);
    expect(listed?.data).toMatchObject({ name: 'Smaller bundle', kind: 'build' });
    const refused = (await send('t_poem', 'poem')).body.results[0];
    expect(refused).toMatchObject({ ok: false });
    expect(refused?.error).toContain('"kind" is not valid');
    expect((await runs(ann)).runs.map((r) => r.uid)).not.toContain(`${ann.id}:t_poem`);
  });

  it('gives each project in the rail its key', async () => {
    const res = await app<{ projects: { id: string; remote: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      'projects',
    );
    expect(res.body.projects.find((p) => p.id === project)?.remote).toBe('github.com/harbour/api');
  });
});
