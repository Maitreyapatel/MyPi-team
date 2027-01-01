// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_ROUTES, ROUTES, type Route } from '@mypi/platform';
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
import { weekOf } from '../../packages/platform/src/lib.js';
import { fakeBrowser, fakeLink, type FakeLink, type Sse } from '../helpers/links.js';
import { postForm } from '../helpers/team.js';
import { messageId, threadId } from '../helpers/threads.js';
import { goalId } from '../helpers/goals.js';
import { tempDir } from '../helpers/tmp.js';
import { inOneWeek, UP_TO_A_MINUTE } from '../helpers/week.js';
import { browserProof, newCallId, newPairCode, pairLookup, rulesPrint } from '@mypi/protocol';

// One workspace never sees another. Ann and Bob share a team; Eve has her own account and team.
// Eve calls every route that reads or changes a project or a team, aimed at Ann's things.
//
// And one teammate does not see everything of another (0.35): Bob asked Dara something, through
// their MyPis. Chen, who is in the team and in the project it is about, also as an admin, and Ann,
// who owns the team, are aimed at that thread as Eve is.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let eve: Person;
let chen: Person;
let dara: Person;
let team: { id: string; slug: string };
let evesTeam: { id: string; slug: string };
let shared: string;
let personal: string;
let invite: string;
let device: string;
// Ann's memory on her laptop, reachable from her dashboard: a call waiting, a feed, a pairing.
let memory: FakeLink;
let memoryStream: Sse;
let pageStream: Sse;
let call: string;
let sub: string;
let lookup: string;
// Ann's session summary in her own project (0.22): only she reads it or forgets it.
let summary: string;
// Bob's thread with Dara, and her answer in it.
let thread: string;
let message: string;
// What a stranger wrote through Reach out (0.35.1): for the people who run the server.
let contact: string;
// 0.36: Bob's goal on the shared project's board.
let goal: string;
// 0.39: Ann's expert in her own project, and Ben, who is in no team.
const EXPERT = 'x_servo';
let ben: Person;
const SECRETS = [
  // 0.22: which computer added a note, a session summary and a computer's topic names.
  "Ann's laptop",
  'Tuned the gripper',
  'Gripper tuning',
  'Calibrate the arm',
  'private idea',
  'Acme Robotics',
  'Parallel workers',
  'bob@example.com',
  'Secret memory',
  // 0.28: a hand-off to the team, on Today.
  'Hand over the gripper',
  // 0.29: a run in Ann's private workspace, which Work lists for her alone.
  'Diary speed-up',
  // 0.30: what Ann's runs tried, in the team's project and in her private one.
  'Warm the gripper first',
  'Index the diary by date',
  // 0.33: the GitHub account Ann's team is connected to, and a repository its list covers.
  'acme-robotics-hub',
  'gripper-firmware',
  // 0.33: an evidence card on a pull request of the shared project, and its record.
  'Grip the cup gently',
  'feature/soft-grip',
  'grip-sensor.ts',
  // 0.35: a thread between Bob and Dara.
  'Where is the torque limit set',
  'It is in the arm controller',
  // 0.35.1: a request through Reach out.
  'Crate Movers',
  'cy@crates.example',
  'We lift sixty crates a day',
  // 0.36: a goal on the team's board, and the name of a file that Bob's agent changes.
  'Teach the arm to wave',
  'src/wave-motion.ts',
  // 0.39: Ann's expert, in her own project.
  'Servo calibration',
  'Reads the servo table aloud',
];
/** The installation Ann's team is connected to, as GitHub numbers it. */
const INSTALLATION = '7001';
/** GitHub's number for the one repository on that connection's list. */
const REPOSITORY = '880011';
/** One measured attempt, as a 0.30 client's run record carries it. */
const tried = (change: string) => ({
  n: 1,
  cause: null,
  change,
  expected: 2,
  measured: 3,
  base: 4,
  result: 'kept',
  gain: 1,
  agent: 'pi',
  model: null,
  at: Date.now(),
});
const snapshot = () =>
  JSON.stringify([
    ...[
      'records',
      'members',
      'team_members',
      'projects',
      'teams',
      'invites',
      'note_topics',
      'note_use',
      'github_installations',
      'team_github',
      'team_github_repos',
      'github_cards',
      'flows',
      'threads',
      'thread_messages',
      'thread_taken',
      'thread_claims',
      'team_agents',
      'thread_gone',
      'thread_weeks',
      'thread_counts',
      'thread_numbers',
      'thread_log',
      'thread_shown',
      'contacts',
      'goals',
      'goal_events',
      'goal_follows',
      'goal_gone',
      'file_yes',
      'file_touches',
      'codes',
      // Who may sign up, and who runs the server.
      'meta',
    ].map((table) => server.ctx.db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all()),
    // Sign-ins and memories (without when they were last used: every request changes that).
    server.ctx.db
      .prepare('SELECT id, user, kind, label, created, expires FROM tokens ORDER BY id')
      .all(),
    server.ctx.db
      .prepare(
        'SELECT id, user, token, key, computer, memory, version, ops, mode FROM links ORDER BY id',
      )
      .all(),
    server.ctx.links.counts(),
  ]);

beforeAll(async () => {
  await inOneWeek();
  dir = await tempDir();
  // Names of files and experts are taken here now, or no route would answer for them.
  server = await cloudServer(dir.path, { filesFrom: 0, expertsFrom: 0 });
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
  ben = await signUp(server, 'Ben');
  team = (await v1<typeof team>(server.base, ann.token, 'POST', 'teams', { name: 'Acme Robotics' }))
    .body;
  evesTeam = (await v1<typeof team>(server.base, eve.token, 'POST', 'teams', { name: 'Eve Corp' }))
    .body;
  const link = (
    await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
  ).body.link;
  bob = await joinByInvite(server, link, 'Bob');
  const more = async () =>
    (await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {}))
      .body.link;
  chen = await joinByInvite(server, await more(), 'Chen');
  dara = await joinByInvite(server, await more(), 'Dara');
  const create = async (name: string, where?: string) =>
    (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        ...(where ? { team: where } : {}),
      })
    ).body.id;
  shared = await create('robot', team.id);
  personal = await create('diary');
  await v1(server.base, ann.token, 'POST', 'push', {
    ops: [
      op(shared, { kind: 'note', uid: 'n1', patch: note('Calibrate the arm before each run') }),
      op(shared, {
        kind: 'run',
        uid: `${ann.id}:r1`,
        patch: {
          name: 'speed',
          goal: 'faster',
          report: '# Speed\nParallel workers won.',
          tried: [tried('Warm the gripper first')],
        },
      }),
      op(shared, { kind: 'comment', uid: 'c1', patch: { on: 'note:n1', text: 'Still true?' } }),
      op(shared, {
        kind: 'handoff',
        uid: 'h1',
        patch: { goal: 'Hand over the gripper', done: 'Tuned it.', openThreads: [], to: null },
      }),
      op(personal, { kind: 'note', uid: 'n1', patch: note('A private idea for later') }),
      op(personal, {
        kind: 'run',
        uid: `${ann.id}:r_diary`,
        patch: { name: 'Diary speed-up', state: 'done', tried: [tried('Index the diary by date')] },
      }),
    ],
  });
  await v1(server.base, ann.token, 'PUT', 'live', {
    project: shared,
    uid: `${ann.id}:r2`,
    card: { name: 'Parallel workers' },
  });
  // Ann's own project: a session summary about robot, and her laptop's topic for its note.
  const own = (
    await v1<{ projects: { id: string; remote: string }[] }>(
      server.base,
      ann.token,
      'GET',
      'me',
      undefined,
      3,
    )
  ).body.projects.find((p) => p?.remote === 'me:')!.id;
  summary = 'e_isolation1';
  await v1(
    server.base,
    ann.token,
    'POST',
    'push',
    {
      ops: [
        op(own, {
          kind: 'summary',
          uid: summary,
          patch: {
            goal: 'Tuned the gripper',
            summary: 'Tuned the gripper for the new arm.',
            scope: 'github.com/acme/robot',
            scopeName: 'robot',
            started: 1,
            ended: 2,
          },
        }),
        op(own, {
          kind: 'expert',
          uid: EXPERT,
          patch: {
            scope: 'github.com/acme/robot',
            scopeName: 'robot',
            topicName: 'Servo calibration',
            summary: 'Reads the servo table aloud.',
            notes: ['n1'],
            size: { notes: 1, sessions: 1, first: 1, last: 1, used: 0 },
            reason: null,
            writtenAt: 1,
            state: 'used',
            decided: 1,
            name: null,
            slug: 'servo-calibration',
            own: null,
            chosenAt: 1,
          },
        }),
      ],
    },
    3,
  );
  await v1(
    server.base,
    ann.token,
    'PUT',
    `topics/${shared}`,
    { topics: [{ uid: 'n1', name: 'Gripper tuning' }] },
    3,
  );
  // The seeds took: an outsider seeing none of them means something.
  const db = server.ctx.db;
  expect(db.prepare('SELECT COUNT(*) AS n FROM records WHERE uid = ?').get(summary)).toEqual({
    n: 1,
  });
  expect(db.prepare('SELECT COUNT(*) AS n FROM records WHERE uid = ?').get(EXPERT)).toEqual({
    n: 1,
  });
  expect(db.prepare('SELECT COUNT(*) AS n FROM note_topics').get()).toEqual({ n: 1 });
  // Ann's laptop's counts of use for the shared note (0.34): kept for the team's sums only. Her
  // private note of the same uid is passed over.
  expect(
    (
      await v1(server.base, ann.token, 'POST', 'notes/use', {
        counts: [{ uid: 'n1', reached: 4, cited: 2 }],
      })
    ).body,
  ).toEqual({ sums: [{ uid: 'n1', reached: 4, cited: 2, again: 0 }] });
  expect(db.prepare('SELECT project, uid FROM note_use').all()).toEqual([
    { project: shared, uid: 'n1' },
  ]);
  // Ann's team is connected to a GitHub account (0.33), as the connecting flow leaves it.
  db.prepare(
    "INSERT INTO github_installations(id, account, kind, repos, created) VALUES (?, 'acme-robotics-hub', 'organisation', 'all', 1)",
  ).run(INSTALLATION);
  db.prepare('INSERT INTO team_github(team, installation, "by", created) VALUES (?, ?, ?, 1)').run(
    team.id,
    INSTALLATION,
    ann.id,
  );
  // Its list covers one repository, which is no project of the team: a name nobody is told.
  db.prepare(
    'INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved) VALUES (?, ?, ?, ?, ?, 1)',
  ).run(team.id, INSTALLATION, 'acme-robotics-hub/gripper-firmware', REPOSITORY, ann.id);
  const connected = await app<{ connections: { account: string; covers: number }[] }>(
    server.base,
    bob.cookie,
    'GET',
    `teams/${team.id}/github`,
  );
  expect(connected.body.connections).toMatchObject([{ account: 'acme-robotics-hub', covers: 1 }]);
  // Not even a teammate reads the names on the list, only how many there are.
  expect(connected.text).not.toContain('gripper-firmware');
  expect(
    db.prepare('SELECT COUNT(*) AS n FROM records WHERE device IS NOT NULL').get(),
  ).not.toEqual({
    n: 0,
  });
  invite = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
  ).body.id;
  // Ann's evidence card on pull request 3 of the shared project (0.33), as a post leaves it.
  db.prepare(
    `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, device, evidence,
       now, head, status, comment, created, changed, posts)
     VALUES (?, 'github.com/acme/robot', '880012', 3, 'feature/soft-grip', ?, ?, ?, ?, ?,
       'complete', '4401', 1, 1, 1)`,
  ).run(
    shared,
    ann.id,
    (
      db.prepare("SELECT id FROM tokens WHERE user = ? AND kind = 'device'").get(ann.id) as {
        id: string;
      }
    ).id,
    JSON.stringify({ goal: 'Grip the cup gently', branch: 'feature/soft-grip' }),
    JSON.stringify({ head: null, files: [{ path: 'src/grip-sensor.ts', id: '' }], total: 1 }),
    'a'.repeat(40),
  );
  device = (
    server.ctx.db
      .prepare("SELECT id FROM tokens WHERE user = ? AND kind = 'device'")
      .get(ann.id) as { id: string }
  ).id;
  // Dara's MyPi is on, and holds the thread Bob began (0.35).
  const rules = { stamp: 1, rules: rulesPrint([]) };
  const put = { on: true, answers: true, code: true, work: true, ...rules };
  await v1(server.base, dara.token, 'PUT', `teams/${team.id}/agent`, put);
  goal = goalId();
  await v1(server.base, bob.token, 'POST', `projects/${shared}/goals`, {
    id: goal,
    text: 'Teach the arm to wave',
    check: { kind: 'command', command: 'pnpm test wave' },
    take: true,
  });
  await v1(server.base, bob.token, 'PUT', `projects/${shared}/files/yes`, { on: true });
  await v1(server.base, bob.token, 'POST', `projects/${shared}/files`, {
    files: [{ path: 'src/wave-motion.ts', ago: 0 }],
  });
  thread = threadId();
  message = messageId();
  await v1(server.base, bob.token, 'POST', `teams/${team.id}/threads`, {
    id: thread,
    to: dara.id,
    kind: 'ask',
    text: 'Where is the torque limit set?',
    project: 'github.com/acme/robot',
  });
  await v1(server.base, dara.token, 'POST', `threads/${thread}/messages`, {
    id: message,
    text: 'It is in the arm controller.',
    via: 'person',
  });
  await v1(server.base, bob.token, 'POST', `threads/${thread}/messages`, {
    id: messageId(),
    text: 'In which file?',
    via: 'person',
  });
  const claim = await v1(server.base, dara.token, 'POST', `threads/${thread}/claim`, rules);
  expect(claim).toMatchObject({ status: 200, body: { reads: [shared] } });
  memory = await fakeLink(server.base, ann.token, { memory: 'Secret memory' });
  const nonce = newCallId();
  memoryStream = await memory.open(nonce);
  const browser = await fakeBrowser(server.base, ann.cookie);
  pageStream = await browser.stream();
  const stream = String((await pageStream.next('hello')).data.stream);
  // A call the memory never answers (it stays pending), and a feed.
  void browser.call(memory.link, nonce, 'memory/list');
  call = String((await memoryStream.next('call')).data.call);
  sub = (
    await browser.app<{ sub: string }>('POST', `links/${memory.link}/subscriptions`, {
      stream,
      ...(await browser.sign(memory.link, nonce, 'subscribe', {})),
    })
  ).body.sub;
  await memoryStream.next('subscribe');
  // A code pairing waiting for Ann's computer, and a one-click pairing waiting for her browser.
  const code = newPairCode();
  lookup = await pairLookup(code);
  await browser.app('POST', 'requests', {
    lookup,
    key: browser.key,
    label: 'Phone',
    mac: await browserProof(code, lookup, browser.key),
  });
  const wrote = await postForm(`${server.base}/contact`, {
    name: 'Cy',
    email: 'cy@crates.example',
    company: 'Crate Movers',
    people: '250',
    place: 'own',
    message: 'We lift sixty crates a day.',
  });
  expect(wrote.status).toBe(303);
  contact = String(db.prepare('SELECT id FROM contacts').get()!.id);
}, UP_TO_A_MINUTE);
afterAll(async () => {
  await memoryStream?.close();
  await pageStream?.close();
  await server.close().catch(() => {});
  await dir.cleanup();
});

/** Changes that only touch the caller's own account or data; each is tested where it lives. */
const OWN_CHANGES = new Set<string>([
  'POST v1/auth/revoke', // your own sign-ins (safety.test.ts)
  'POST v1/projects', // a project in your own workspace (cloud.test.ts)
  'POST v1/switches', // projects of your own workspace, by your account's fingerprints (switches.test.ts)
  'POST v1/teams', // a team you own (cloud.test.ts)
  'POST app/signout', // this browser
  'POST app/teams', // a team you own
  'POST app/account/name', // your name (cloud.test.ts)
  'POST app/account/password', // your password (cloud.test.ts)
  'POST app/account/delete', // your account (cloud.test.ts)
  'POST app/account/github/link', // linking your own GitHub account (github-link.test.ts)
  'DELETE app/account/github', // unlinking your own GitHub account (github-link.test.ts)
  'POST app/admin/codes', // operators only, as all of `admin/`: its own test below
  'POST app/admin/github/manifest',
  'POST app/admin/signup',
  'POST app/admin/who-runs',
  'POST app/admin/team-size',
  'POST app/admin/github-signin',
  'DELETE app/admin/github-signin',
  'POST v1/links/challenge', // a challenge for your own sign-in (links.test.ts)
  'POST v1/links', // your own memory, proved by its key (links.test.ts)
  'POST app/requests', // your own pairing request (links.test.ts)
  'POST app/invites', // an invite of your own to MyPi Cloud (invites.test.ts)
  'POST v1/progress', // your own Get started progress (progress.test.ts)
  'POST app/setup', // hiding or showing your own Get started (progress.test.ts)
  'PUT app/me/default-computer', // one of your own computers (experts.test.ts, and below)
]);
/** Ann's things in place of a route's `:name` parts. */
const fill = (path: string, project: string, teamKey: string) =>
  path
    .replace(':id', project)
    .replace(':team', teamKey)
    .replace(':user', bob.id)
    .replace(':person', bob.id)
    .replace(':invite', invite)
    .replace(':device', device)
    .replace(
      ':uid',
      path.includes('runs/') ? `${ann.id}:r1` : path.includes('agents/') ? EXPERT : 'n1',
    )
    .replace(':link', memory.link)
    .replace(':call', call)
    .replace(':sub', sub)
    .replace(':lookup', lookup)
    .replace(':goal', goal)
    .replace(':thread', thread)
    .replace(':message', message)
    .replace(':contact', contact);
const BODY = () => ({
  team: evesTeam.id,
  role: 'owner',
  name: 'x',
  action: 'ok',
  value: 1,
  on: 'note:n1',
  text: 'hello',
  project: shared,
  uid: `${ann.id}:r2`,
  card: { name: 'x' },
  installation: INSTALLATION,
  ops: [op(shared, { kind: 'note', uid: 'n1', patch: { status: 'retired' } })],
});
const scoped = (routes: Route[]) =>
  routes.filter((r) => r.scope === 'project' || r.scope === 'team' || r.path.includes(':'));

describe('one workspace never sees another', () => {
  it('every sync route (/v1) refuses an outsider and leaks nothing', async () => {
    const before = snapshot();
    const tried: string[] = [];
    for (const route of scoped(ROUTES)) {
      const method = route.method === 'ANY' ? 'GET' : route.method;
      const name = `${method} ${route.path}`;
      for (const [project, key] of [
        [shared, team.id],
        [personal, team.slug],
      ] as const) {
        let path = fill(route.path, project, key);
        if (route.path === 'pull') path = `pull?since=${shared}:0,${personal}:0`;
        if (route.path === 'activity') path = `activity?project=${project}`;
        if (route.path === 'events') continue; // its own test below
        if (route.path === 'notes/use') {
          // No project in its path (0.34): Eve's counts for Ann's notes are passed over, and the
          // answer has no sums of them. Once: a computer sends one call a minute.
          if (project !== shared) continue;
          const res = await v1(server.base, eve.token, 'POST', path, {
            counts: [{ uid: 'n1', reached: 9, cited: 9 }],
          });
          expect(res, name).toEqual({ status: 200, body: { sums: [] } });
          continue;
        }
        const res = await v1<unknown>(
          server.base,
          eve.token,
          method,
          path,
          method === 'GET' ? undefined : BODY(),
        );
        const text = JSON.stringify(res.body);
        for (const secret of SECRETS)
          expect(text, `${name} leaked "${secret}"`).not.toContain(secret);
        if (route.path === 'push') {
          const results = (res.body as { results: PushResult[] }).results;
          expect(results.every((r) => !r.ok && /not a member/.test(r.error ?? ''))).toBe(true);
        } else if (route.path === 'pull') {
          const pulled = res.body as PullResponse;
          expect(pulled.records).toEqual([]);
          expect(pulled.removed.sort()).toEqual([shared, personal].sort());
        } else if (name === 'GET live') expect(res.body).toEqual([]);
        else expect([403, 404], `${name} answered ${res.status}`).toContain(res.status);
      }
      tried.push(name);
    }
    expect(snapshot()).toBe(before);
    // Every route that touches a project or a team was aimed at someone else's.
    expect(tried.length).toBeGreaterThan(15);
  });

  it('a thread is for its two people: no teammate, admin, team owner or outsider learns of it (0.35)', async () => {
    const before = snapshot();
    const teamPage = `teams/${team.id}`;
    const none = threadId();
    let tried = 0;
    const chenIs = (role: string) =>
      server.ctx.db
        .prepare('UPDATE team_members SET role = ? WHERE team = ? AND user = ?')
        .run(role, team.id, chen.id);
    for (const [who, role] of [
      [chen, 'member'],
      [chen, 'admin'],
      [ann, 'owner'],
      [eve, null],
    ] as const) {
      if (who === chen) chenIs(role!);
      // Each call is one of hundreds here: the limits of calls a minute have tests of their own.
      server.ctx.hits.clear();
      for (const [base, routes] of [
        ['v1', ROUTES],
        ['app', APP_ROUTES],
      ] as const) {
        const call = (method: string, path: string, body?: unknown) =>
          base === 'v1'
            ? v1<unknown>(server.base, who.token, method, path, body)
            : app<unknown>(server.base, who.cookie, method, path, body);
        // Every route with a thread in its path, those to come too: the same answer, to the
        // letter, as for a thread that does not exist.
        for (const { method, path } of routes.filter((r) => r.path.includes(':thread'))) {
          for (const body of [
            BODY(),
            { id: messageId(), text: 'Hello', via: 'person' },
            { id: messageId(), text: 'Hello', via: 'mypi', sources: [{ kind: 'page' }] },
            // The work of a request, as its computer reports it.
            { id: messageId(), text: 'https://github.com/acme/robot/pull/1', via: 'mypi' },
            { from: 'working', state: 'declined' },
            { from: 'waiting', state: 'closed' },
            { stamp: 1, rules: rulesPrint([]) },
            { seq: 1 },
          ]) {
            const send = method === 'GET' || method === 'DELETE' ? undefined : body;
            const real = await call(method, fill(path, shared, team.id), send);
            const missing = await call(
              method,
              fill(path, shared, team.id).replace(thread, none),
              send,
            );
            expect(real.status, `${who.name} ${method} ${base}/${path}`).toBe(404);
            expect(real).toEqual(missing);
          }
          tried++;
        }
        const list = await call('GET', 'threads');
        expect(list.body).toMatchObject({ threads: [], gone: [], cursor: 0, more: false });
        // Nor by any other page they read: the team's and the project's among them, their Today,
        // and the pages of the two (`people/:person`: Bob's, then Dara's).
        const paths = routes
          .filter((r) => r.method === 'GET' && r.auth !== 'none')
          .map((r) => r.path)
          .filter((path) => !['events', 'stream'].includes(path))
          .filter((path) => !/:(lookup|link|call|sub|thread)/.test(path));
        for (const path of [
          ...paths.map((one) => fill(one, shared, team.id)),
          ...(base === 'app' ? [`people/${dara.id}`] : []),
        ]) {
          const page = await call('GET', path);
          const text = JSON.stringify(page.body) + ('text' in page ? page.text : '');
          for (const word of [thread, message, 'torque', 'arm controller', 'thread.'])
            expect(text, `${who.name} GET ${base}/${path}`).not.toContain(word);
          // A teammate's page says who they are, and to an outsider that there is nobody.
          if (path.startsWith('people/'))
            expect(page).toMatchObject(
              who === eve ? { status: 404 } : { status: 200, body: { threads: [] } },
            );
        }
      }
      // Of the team's MyPis they learn who has one that answers. An outsider does not.
      const agents = await v1<unknown>(server.base, who.token, 'GET', `${teamPage}/agents`);
      if (who === eve) expect(agents.status).toBe(404);
      else
        expect(agents.body).toMatchObject({
          people: [{ on: false }, { on: false }, { on: false }, { name: 'Dara', on: true }],
        });
    }
    chenIs('member');
    // Seven routes on the computers' set and six on the dashboard's, for each of the four.
    expect(tried).toBeGreaterThanOrEqual(4 * 13);
    expect(snapshot()).toBe(before);
    // The two themselves see it, on each of the dashboard's pages too, so there was something to
    // hide. While Dara's computer holds it, it is not hers to answer, so it is not on her Today.
    server.ctx.hits.clear();
    for (const [who, other] of [
      [bob, dara],
      [dara, bob],
    ] as const) {
      expect((await v1(server.base, who.token, 'GET', `threads/${thread}`)).body).toMatchObject({
        id: thread,
        messages: [{}, { id: message }, {}],
      });
      for (const path of [`threads/${thread}`, 'people', `people/${other.id}`])
        expect((await app(server.base, who.cookie, 'GET', path)).text, path).toContain(thread);
    }
    const claim = server.ctx.db.prepare('SELECT until FROM thread_claims').get() as {
      until: number;
    };
    server.ctx.db.prepare('UPDATE thread_claims SET until = 1').run();
    const daras = await app(server.base, dara.cookie, 'GET', 'today');
    expect(daras.text).toContain(`ask:${thread}`);
    server.ctx.db.prepare('UPDATE thread_claims SET until = ?').run(claim.until);
  });

  it('the evidence card’s routes tell an outsider nothing, by branch or by pull request (0.33)', async () => {
    const before = snapshot();
    const evesOwn = (
      await v1<{ id: string }>(server.base, eve.token, 'POST', 'projects', {
        name: 'robot',
        remote: 'github.com/acme/robot',
        team: evesTeam.id,
      })
    ).body.id;
    for (const query of ['pr=3', 'branch=feature/soft-grip']) {
      const theirs = await v1(
        server.base,
        eve.token,
        'GET',
        `projects/${shared}/evidence?${query}`,
      );
      expect(theirs).toEqual({
        status: 404,
        body: { error: { message: 'You are not a member of this project.' } },
      });
      // Her own project with the same key holds no card: Ann's is not hers.
      const own = await v1(server.base, eve.token, 'GET', `projects/${evesOwn}/evidence?${query}`);
      expect(own.status).toBe(200);
      expect(own.body).toMatchObject({ state: 'none', pr: null, url: null });
      for (const secret of SECRETS) expect(JSON.stringify(own.body)).not.toContain(secret);
    }
    for (const path of ['evidence', 'evidence/repeat']) {
      const res = await v1(server.base, eve.token, 'POST', `projects/${shared}/${path}`, {
        pr: 3,
        head: 'a'.repeat(40),
        repeat: { base: 1, head: 1, noise: 0, verdict: 'confirmed', at: 1 },
      });
      expect(res.status).toBe(404);
    }
    // Bob, a member, reads the card of pull request 3, though he did not send it.
    const bobs = await v1(server.base, bob.token, 'GET', `projects/${shared}/evidence?pr=3`);
    expect(bobs.body).toMatchObject({ state: 'posted', pr: 3, mine: false });
    server.ctx.db.prepare('DELETE FROM projects WHERE id = ?').run(evesOwn);
    expect(snapshot()).toBe(before);
  });

  it('a team’s sums of use reach its members, never an outsider (0.34)', async () => {
    const before = snapshot();
    const sums = { sums: [{ uid: 'n1', reached: 4, cited: 2, again: 0 }] };
    expect(await v1(server.base, bob.token, 'GET', `projects/${shared}/notes/use`)).toEqual({
      status: 200,
      body: sums,
    });
    const eves = await v1(server.base, eve.token, 'GET', `projects/${shared}/notes/use`);
    expect(eves.status).toBe(404);
    expect(JSON.stringify(eves.body)).not.toContain('reached');
    // A private project has no sums, even for its owner.
    expect(await v1(server.base, ann.token, 'GET', `projects/${personal}/notes/use`)).toEqual({
      status: 200,
      body: { sums: [] },
    });
    expect(snapshot()).toBe(before);
  });

  it('every other route answers an outsider with nothing of anyone else, or is listed here', async () => {
    const before = snapshot();
    const unchecked: string[] = [];
    for (const [base, routes] of [
      ['v1', ROUTES],
      ['app', APP_ROUTES],
    ] as const) {
      for (const route of routes.filter((r) => !scoped([r]).length && r.auth !== 'none')) {
        const name = `${route.method} ${base}/${route.path}`;
        if (route.method !== 'GET') {
          // A change that only touches the caller's own account or data (tested on its own).
          if (!OWN_CHANGES.has(name)) unchecked.push(name);
          continue;
        }
        if (route.path === 'events' || route.path === 'stream') continue; // streams: below
        const res =
          base === 'v1'
            ? await v1<unknown>(server.base, eve.token, 'GET', route.path)
            : await app(server.base, eve.cookie, 'GET', route.path);
        const text = JSON.stringify(res.body);
        for (const secret of SECRETS)
          expect(text, `${name} leaked "${secret}"`).not.toContain(secret);
      }
    }
    expect(unchecked, 'add these to the isolation test').toEqual([]);
    expect(snapshot()).toBe(before);
  });

  it('what only an operator may do answers everyone else that there is no such address', async () => {
    const before = snapshot();
    const routes = [...ROUTES, ...APP_ROUTES].filter((route) => route.path.startsWith('admin/'));
    // The Operator page: its counts, codes, sign-up, keys, name, team sizes, requests and the App.
    expect(routes.length).toBeGreaterThanOrEqual(12);
    for (const { method, path } of routes) {
      const body = {
        ...BODY(),
        who: 'open',
        perDay: 1,
        name: 'Eve',
        people: 100,
        answered: true,
        id: 'Ov23liAAAAAAAAAAAAAA',
        secret: 'b'.repeat(40),
      };
      const send = method === 'GET' ? undefined : body;
      const where = fill(path, shared, team.id);
      // Eve; Bob, a teammate; Ann, who owns a team. None of them runs the server.
      for (const who of [eve, bob, ann]) {
        const res = await app(server.base, who.cookie, method, where, send);
        expect(res.status, `${who.name} ${method} ${path}`).toBe(404);
        for (const secret of SECRETS) expect(res.text).not.toContain(secret);
        // Nor is it there for a computer's sign-in, an operator's or not.
        const byComputer = await v1(server.base, who.token, method, where, send);
        expect(byComputer.status, `${who.name} ${method} v1/${path}`).toBe(404);
      }
      expect((await app(server.base, '', method, where, send)).status, `${method} ${path}`).toBe(
        401,
      );
    }
    expect(snapshot()).toBe(before);
    // Ann made an operator reads the request, so there was something to hide.
    const set = server.ctx.db.prepare('UPDATE users SET operator = ? WHERE id = ?');
    set.run(1, ann.id);
    const read = await app(server.base, ann.cookie, 'GET', 'admin/contacts');
    set.run(0, ann.id);
    for (const word of ['Crate Movers', 'cy@crates.example', 'We lift sixty crates a day.'])
      expect(read.text).toContain(word);
  });

  it('every dashboard route (/app/api) refuses an outsider and leaks nothing', async () => {
    const before = snapshot();
    let tried = 0;
    for (const route of scoped(APP_ROUTES)) {
      const method = route.method === 'ANY' ? 'GET' : route.method;
      for (const [project, key] of [
        [shared, team.id],
        [personal, team.slug],
      ] as const) {
        const res = await app(
          server.base,
          eve.cookie,
          method,
          fill(route.path, project, key),
          method === 'GET' ? undefined : BODY(),
        );
        for (const secret of SECRETS)
          expect(res.text, `${method} ${route.path} leaked "${secret}"`).not.toContain(secret);
        expect([403, 404], `${method} ${route.path} answered ${res.status}`).toContain(res.status);
      }
      tried++;
    }
    // Ann's session summary cannot be forgotten by anyone else.
    const forget = await app(server.base, eve.cookie, 'POST', `memory/summaries/${summary}`, {
      action: 'delete',
    });
    expect(forget.status).toBe(404);
    expect(snapshot()).toBe(before);
    expect(tried).toBeGreaterThan(15);
    // Search and export only cover what you can see.
    const found = await app<{ notes: unknown[] }>(
      server.base,
      eve.cookie,
      'GET',
      'search?q=calibrate%20private',
    );
    expect(found.body.notes).toEqual([]);
    const mine = await app(server.base, eve.cookie, 'GET', 'account/export');
    for (const secret of SECRETS) expect(mine.text).not.toContain(secret);
  });

  it('the Evidence panel gives a teammate the team’s numbers, and an outsider nothing (0.33)', async () => {
    // The walk above reads Eve's panel too; this says there were numbers to leak. The shared
    // project's repository goes on the team's list, with pull request 3 (Ann's card is on it).
    const db = server.ctx.db;
    const at = Date.now();
    db.prepare(
      'INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved) VALUES (?, ?, ?, ?, ?, 1)',
    ).run(team.id, INSTALLATION, 'acme/robot', '880012', ann.id);
    db.prepare(
      `INSERT INTO github_pulls(repo_id, number, repo, opened, ready, approved, head, branch, updated)
       VALUES ('880012', 3, 'github.com/acme/robot', ?, ?, ?, ?, 'feature/soft-grip', ?)`,
    ).run(at - 3_600_000, at - 3_600_000, at, 'b'.repeat(40), at);
    try {
      const bobs = await app<{ repos: { repo: string; numbers: Record<string, unknown> }[] }>(
        server.base,
        bob.cookie,
        'GET',
        `teams/${team.id}/evidence`,
      );
      expect(bobs.body.repos).toMatchObject([
        {
          repo: 'github.com/acme/robot',
          numbers: { opened: 1, approved: 1, cards: 1, complete: 1 },
        },
      ]);
      // Never the sign-in a card came from, a branch, or a card's record.
      expect(bobs.text).not.toContain(device);
      for (const secret of SECRETS) expect(bobs.text).not.toContain(secret);
      for (const key of [team.id, team.slug]) {
        const eves = await app(server.base, eve.cookie, 'GET', `teams/${key}/evidence`);
        expect(eves.status).toBe(404);
        expect(eves.text).not.toContain('acme/robot');
        const again = await app(server.base, eve.cookie, 'POST', `teams/${key}/evidence/again`, {
          repo: 'github.com/acme/robot',
        });
        expect(again.status).toBe(404);
      }
      // Her own team has no connection, and nothing of Ann's.
      const own = await app(server.base, eve.cookie, 'GET', `teams/${evesTeam.id}/evidence`);
      expect(own.body).toMatchObject({ connected: false, repos: [] });
    } finally {
      db.prepare("DELETE FROM github_pulls WHERE repo_id = '880012'").run();
      db.prepare("DELETE FROM team_github_repos WHERE repo_id = '880012'").run();
    }
  });

  it('the team’s weekly lines give a teammate its numbers, and an outsider nothing (0.34)', async () => {
    // The walk above reads Eve's lines too; this says there were numbers to leak. A reviewer
    // said a note of the shared project again just now.
    const db = server.ctx.db;
    db.prepare(
      "INSERT INTO github_said_again(uid, project, number, at) VALUES ('n1', ?, 3, ?)",
    ).run(shared, Date.now());
    try {
      type Weeks = { weeks: { from: number; made: number; again: number }[] };
      const bobs = await app<Weeks>(server.base, bob.cookie, 'GET', `teams/${team.id}/rules`);
      expect(bobs.body.weeks.at(-1)!.again).toBe(1);
      for (const secret of SECRETS) expect(bobs.text).not.toContain(secret);
      for (const key of [team.id, team.slug]) {
        const eves = await app(server.base, eve.cookie, 'GET', `teams/${key}/rules`);
        expect(eves.status).toBe(404);
        expect(eves.text).not.toContain('again');
      }
      // Her own team has none of Ann's.
      const own = await app<Weeks>(server.base, eve.cookie, 'GET', `teams/${evesTeam.id}/rules`);
      expect(own.body.weeks.every((week) => !week.made && !week.again)).toBe(true);
    } finally {
      db.prepare("DELETE FROM github_said_again WHERE uid = 'n1'").run();
    }
  });

  it('a team’s measure of threads is one answer for all of it, names nobody, and is no outsider’s (0.35)', async () => {
    // Threads the two of them alone could tell from a sum: enough of them, and enough people behind.
    const { db } = server.ctx;
    const four = [ann, bob, chen, dara];
    const before = snapshot();
    // Last week: this one is not over.
    const last = weekOf(Date.now()) - 7 * 86_400_000;
    db.exec('SAVEPOINT measure');
    try {
      const add = db.prepare(
        `INSERT INTO threads(id, team, asker, owner, kind, title, state, created, updated, asker_seq,
           owner_seq) VALUES (?, ?, ?, ?, 'ask', 'Counted', 'waiting', 1, 1, 1, 1) RETURNING key`,
      );
      for (const asker of four)
        for (const owner of four.filter((who) => who !== asker))
          for (let i = 0; i < 4; i++) {
            const { key } = add.get(threadId(), team.id, asker.id, owner.id) as { key: number };
            db.prepare("INSERT INTO thread_counts VALUES (?, 1, 'asked', ?)").run(key, last);
          }
      db.prepare(
        `INSERT INTO thread_weeks(team, week, asked) VALUES (?, ?, 48)
         ON CONFLICT DO UPDATE SET asked = 48`,
      ).run(team.id, last);
      type Weeks = { sums: Record<string, { all: number | null } | null> | null };
      const page = (who: Person, key: string) =>
        app<Weeks>(server.base, who.cookie, 'GET', `teams/${key}/thread-weeks`);
      const anns = await page(ann, team.id);
      expect(anns.body.sums!.asked!.all).toBeGreaterThan(20);
      for (const who of [bob, chen, dara]) expect(await page(who, team.slug)).toEqual(anns);
      for (const word of [...four.flatMap((who) => [who.id, who.name]), thread, 'Counted'])
        expect(anns.text).not.toContain(word);
      for (const key of [team.id, team.slug]) {
        const eves = await page(eve, key);
        expect(eves.status).toBe(404);
        expect(eves.text).not.toContain('asked');
      }
      // Her own team is hers alone: nothing to count, and nothing of Ann's.
      expect((await page(eve, evesTeam.id)).body.sums).toBeNull();
    } finally {
      db.exec('ROLLBACK TO measure; RELEASE measure');
    }
    expect(snapshot()).toBe(before);
  });

  it('Today shows a teammate the hand-off and the run at work, and an outsider nothing', async () => {
    // The walk above reads Eve's Today too; this says the seeds were there to leak.
    const bobs = await app<{ needs: { id: string }[]; running: { title: string }[] }>(
      server.base,
      bob.cookie,
      'GET',
      'today',
    );
    expect(bobs.body.needs.map((n) => n.id)).toContain('handoff:h1');
    expect(bobs.body.running.map((r) => r.title)).toContain('Parallel workers');
    const eves = await app(server.base, eve.cookie, 'GET', 'today');
    expect(eves.body).toMatchObject({ needs: [], running: [], since: { runs: [] } });
    for (const secret of SECRETS) expect(eves.text).not.toContain(secret);
  });

  it("Work's runs show a teammate the shared project's run and run at work, and an outsider nothing", async () => {
    // The walk above reads Eve's runs too; this says the seeds were there to leak.
    interface Runs {
      runs: { uid: string; project: string }[];
      live: { uid: string; project: string; card: { name: string } }[];
    }
    const anns = await app<Runs>(server.base, ann.cookie, 'GET', 'runs');
    expect(anns.body.runs.map((r) => r.uid).sort()).toEqual(
      [`${ann.id}:r1`, `${ann.id}:r_diary`].sort(),
    );
    const bobs = await app<Runs>(server.base, bob.cookie, 'GET', 'runs');
    expect(bobs.body.runs.map((r) => r.uid)).toEqual([`${ann.id}:r1`]);
    expect(bobs.body.live.map((c) => c.card.name)).toEqual(['Parallel workers']);
    expect(bobs.text).not.toContain('Diary speed-up');
    const eves = await app<Runs>(server.base, eve.cookie, 'GET', 'runs');
    expect(eves.body).toEqual({ runs: [], live: [] });
    for (const secret of SECRETS) expect(eves.text).not.toContain(secret);
  });

  it('What was tried shows a teammate the shared project, and an outsider nothing (0.30)', async () => {
    // The walk above reads Eve's copy too; this says the seeds were there to leak.
    const list = (who: Person, project: string) =>
      app<{ tried: { change: string }[] }>(
        server.base,
        who.cookie,
        'GET',
        `projects/${project}/tried`,
      );
    expect((await list(bob, shared)).body.tried.map((t) => t.change)).toEqual([
      'Warm the gripper first',
    ]);
    expect((await list(ann, personal)).body.tried.map((t) => t.change)).toEqual([
      'Index the diary by date',
    ]);
    for (const [who, project] of [
      [bob, personal],
      [eve, shared],
      [eve, personal],
    ] as const) {
      const res = await list(who, project);
      expect(res.status).toBe(404);
      for (const secret of SECRETS) expect(res.text).not.toContain(secret);
    }
  });

  it('the live channel tells an outsider nothing', async () => {
    const stream = await fetch(`${server.base}/v1/events`, {
      headers: { authorization: `Bearer ${eve.token}`, 'x-mypi-api': '2' },
    });
    const reader = stream.body!.getReader();
    let seen = '';
    const read = (async () => {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        seen += new TextDecoder().decode(chunk.value);
      }
    })();
    await v1(server.base, ann.token, 'POST', 'push', {
      ops: [op(shared, { kind: 'note', uid: 'n9', patch: note('Calibrate the arm again') })],
    });
    await v1(server.base, ann.token, 'PUT', 'live', {
      project: shared,
      uid: `${ann.id}:r3`,
      card: { name: 'Parallel workers' },
    });
    await v1(server.base, bob.token, 'POST', `threads/${thread}/messages`, {
      id: messageId(),
      text: 'I found it, thank you.',
      via: 'person',
    });
    await new Promise((r) => setTimeout(r, 400));
    await reader.cancel();
    await read;
    expect(seen).toBe(': hello\n\n');
  });

  it('your experts are yours alone: no teammate, other person or one in no team sees or changes them (0.39)', async () => {
    const before = snapshot();
    const own = (who: Person) =>
      server.ctx.db
        .prepare(
          `SELECT p.id FROM projects p JOIN members m ON m.project = p.id AND m.user = ? WHERE p.remote = 'me:'`,
        )
        .get(who.id) as { id: string };
    const anns = own(ann).id;
    const record = () =>
      server.ctx.db
        .prepare('SELECT * FROM records WHERE kind = ? AND uid = ?')
        .all('expert', EXPERT);
    const was = record();
    expect(was).toHaveLength(1);
    server.ctx.hits.clear();
    // Bob shares a team and a project with Ann; Eve has a team of her own; Ben is in none.
    for (const who of [bob, eve, ben]) {
      const pulled = await v1<PullResponse>(
        server.base,
        who.token,
        'GET',
        `pull?since=${anns}:0&experts=1`,
        undefined,
        3,
      );
      expect(
        pulled.body.records.filter((r) => r.kind === 'expert'),
        who.name,
      ).toEqual([]);
      expect(pulled.body.removed, who.name).toContain(anns);
      const all = await v1(server.base, who.token, 'GET', 'experts', undefined, 3);
      expect(all.body, who.name).toEqual({ records: [] });
      const page = await app<{ experts: unknown[] }>(server.base, who.cookie, 'GET', 'agents');
      expect(page.body.experts, who.name).toEqual([]);
      const changed = await app(server.base, who.cookie, 'POST', `agents/${EXPERT}`, {
        state: 'aside',
        name: 'Mine now',
        own: 'Mine.',
      });
      expect(changed.status, who.name).toBe(404);
      const pushed = await v1<{ results: PushResult[] }>(
        server.base,
        who.token,
        'POST',
        'push',
        {
          ops: [
            op(anns, { kind: 'expert', uid: EXPERT, deleted: true }),
            op(anns, {
              kind: 'expert',
              uid: EXPERT,
              patch: {
                state: 'aside',
                decided: 2,
                name: 'Mine',
                slug: 'mine',
                own: null,
                chosenAt: 9,
              },
            }),
          ],
        },
        3,
      );
      for (const result of pushed.body.results)
        expect(result, who.name).toMatchObject({
          ok: false,
          error: 'You are not a member of this project.',
        });
      // Bob reads the team's project, Ann's notes in it among them: never a word of her expert.
      for (const text of [
        JSON.stringify(pulled.body),
        JSON.stringify(all.body),
        page.text,
        changed.text,
      ])
        for (const word of [EXPERT, 'Servo calibration', 'servo table'])
          expect(text, `${who.name}: ${word}`).not.toContain(word);
      // Nor can they make Ann's computer their own default.
      const mine = await app(server.base, who.cookie, 'PUT', 'me/default-computer', {
        link: memory.link,
      });
      expect(mine.status, who.name).toBe(404);
      const me = await app<{ defaultComputer: string | null }>(
        server.base,
        who.cookie,
        'GET',
        'me',
      );
      expect(me.body.defaultComputer, who.name).toBeNull();
    }
    expect(record()).toEqual(was);
    expect(snapshot()).toBe(before);
    // Ann herself has it, on her computers and on the dashboard: there was something to hide.
    const hers = await v1<{ records: { uid: string }[] }>(
      server.base,
      ann.token,
      'GET',
      'experts',
      undefined,
      3,
    );
    expect(hers.body.records.map((r) => r.uid)).toEqual([EXPERT]);
    expect((await app(server.base, ann.cookie, 'GET', 'agents')).text).toContain(
      'Servo calibration',
    );
  });

  it('the same record id in two workspaces is two records', async () => {
    const evesProject = (
      await v1<{ id: string }>(server.base, eve.token, 'POST', 'projects', {
        name: 'robot',
        remote: 'github.com/acme/robot',
      })
    ).body.id;
    expect(evesProject).not.toBe(shared);
    const pushed = await v1<{ results: PushResult[] }>(server.base, eve.token, 'POST', 'push', {
      ops: [op(evesProject, { kind: 'note', uid: 'n1', patch: note('Eve’s own first note') })],
    });
    expect(pushed.body.results[0]).toMatchObject({ ok: true, record: { version: 1 } });
    const anns = (await v1<PullResponse>(server.base, ann.token, 'GET', `pull?since=${shared}:0`))
      .body;
    expect(anns.records.find((r) => r.uid === 'n1' && r.project === shared)!.data.text).toBe(
      'Calibrate the arm before each run',
    );
    // Bob, a teammate, does see the shared project (and not Ann's private one).
    const bobs = (await v1<PullResponse>(server.base, bob.token, 'GET', 'pull?since=')).body;
    expect(bobs.records.some((r) => r.project === shared)).toBe(true);
    expect(bobs.records.some((r) => r.project === personal)).toBe(false);
  });
});
