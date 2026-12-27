// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  evidenceProblem,
  fitEvidence,
  forTeam,
  type EvidenceNote,
  type EvidenceRule,
  type EvidenceV2,
  type PullResponse,
  type PushResult,
  type TeamRecord,
} from '@mypi/protocol';
import { exportTeam, joinTeam } from '@mypi/platform';
import {
  app,
  cloudServer,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// What a team reads of its people's notes (0.34.2, given-out.ts). A released client puts the first
// line of a note its person keeps into a run's evidence, and a reason in free words into a
// suggestion. MARK stands in such words: no teammate may read it, whichever way they ask.
const MARK = 'quokkalantern';
const KEPT = `Ann thinks the ${MARK} deal is off`;
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let team: { id: string; slug: string };
let api: string;
let book: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  bob = await signUp(server, 'Bob');
  team = (await app<typeof team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
  joinTeam(server.ctx.db, team.id, bob.id);
  api = await project('api', team.id);
  book = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', `teams/${team.id}/handbook`, {}, 3)
  ).body.id;
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
async function project(name: string, where?: string) {
  const made = await v1<{ id: string }>(
    server.base,
    ann.token,
    'POST',
    'projects',
    { name, remote: `github.com/acme/${name}`, ...(where ? { team: where } : {}) },
    3,
  );
  return made.body.id;
}
async function push(who: Person, ...ops: Record<string, unknown>[]) {
  const sent = await v1<{ results: PushResult[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops },
    3,
  );
  expect(sent.body.results.filter((result) => !result.ok)).toEqual([]);
  return sent.body.results;
}
const pull = async (who: Person) =>
  (await v1<PullResponse>(server.base, who.token, 'GET', 'pull?since=', undefined, 3)).body;
/** Put back what a server from before 0.34.2 kept, as it kept it. */
const asBefore = (kind: string, uid: string, data: unknown) =>
  server.ctx.db
    .prepare('UPDATE records SET data = ? WHERE kind = ? AND uid = ?')
    .run(JSON.stringify(data), kind, uid);
const stored = (kind: string, uid: string) =>
  JSON.parse(
    (
      server.ctx.db
        .prepare('SELECT data FROM records WHERE kind = ? AND uid = ?')
        .get(kind, uid) as {
        data: string;
      }
    ).data,
  ) as Record<string, unknown>;

const line = (text: string): EvidenceNote => ({ text, author: 'Ann', at: 1 });
const rule = (uid: string, first: string, n = 1): EvidenceRule => ({
  n,
  uid,
  first,
  author: 'Ann',
  paths: ['src/'],
  had: true,
});
const evidence = (shared: EvidenceNote[], rules: EvidenceRule[] = []): EvidenceV2 => ({
  v: 2,
  source: 'run',
  ref: 'speed',
  goal: 'Make it faster',
  repo: null,
  branch: null,
  base: null,
  covers: { commit: null, files: [], total: 0 },
  checks: [],
  measure: null,
  tried: [],
  attempts: 0,
  kept: 0,
  opinion: null,
  relied: { shared, private: 1, shown: 9 },
  repeats: [],
  gaps: [],
  who: { person: 'Ann', agent: 'pi', model: null },
  made: 1,
  client: '0.34.0',
  rules: rules.map((one, i) => ({ ...one, n: i + 1 })),
  knows: [{ name: 'Bob', why: 'wrote 1 rule for src/' }],
});
const runOf = (where: string, e: EvidenceV2, name = 'speed') =>
  op(where, {
    kind: 'run',
    uid: `${ann.id}:${name}`,
    patch: { name, state: 'done', evidence: e },
  });
/** Every way a teammate, or Ann in a browser, gets a project's records. */
async function everyWay(who: Person): Promise<[way: string, text: string][]> {
  const get = async (path: string) => {
    const { status, text } = await app(server.base, who.cookie, 'GET', path);
    expect(status, path).toBe(200);
    return text;
  };
  const threads = await v1(server.base, who.token, 'GET', 'threads', undefined, 3);
  expect(threads.status).toBe(200);
  const copy = join(dir.path, `copy-${Math.random()}`);
  exportTeam(server.ctx.db, team.slug, copy);
  const db = new DatabaseSync(join(copy, 'server.sqlite'), { readOnly: true });
  const rows = JSON.stringify(db.prepare('SELECT data FROM records').all());
  db.close();
  return [
    ['pull', JSON.stringify(await pull(who))],
    [
      'the result’s page',
      await get(`projects/${api}/runs/${encodeURIComponent(`${ann.id}:speed`)}`),
    ],
    ['the results', await get(`projects/${api}/runs`)],
    ['the comments', await get(`projects/${api}/comments?on=${encodeURIComponent('note:n_bob')}`)],
    ['Today', await get('today')],
    ['the overview', await get('inbox')],
    ['the team’s download', await get(`teams/${team.id}/export`)],
    ['the account’s download', await get('account/export')],
    ['the team’s export', rows],
    // 0.35: the pages of people, the threads with them, and the team's weekly numbers.
    ['the people, no comment', await get('people')],
    ['Ann’s page, no comment', await get(`people/${ann.id}`)],
    ['the numbers, no comment', await get(`teams/${team.id}/thread-weeks`)],
    ['the threads, no comment', JSON.stringify(threads.body)],
  ];
}

describe('a run’s evidence names only notes its team has', () => {
  /** What the team has, and what it has not; then a record that names all of it. */
  const everything = async () => {
    await push(
      ann,
      op(api, { kind: 'note', uid: 'n_team', patch: note('Builds run with pnpm\nand node 24') }),
      op(book, { kind: 'note', uid: 'n_book', patch: note('Say why in a commit') }),
      op(api, { kind: 'note', uid: 'n_rule', patch: note('Reset it.', { type: 'convention' }) }),
      op(book, { kind: 'note', uid: 'n_rule2', patch: note('Name it.', { type: 'convention' }) }),
      op(api, {
        kind: 'note',
        uid: 'n_old',
        patch: note('Tabs, not spaces', { status: 'retired' }),
      }),
      op(api, { kind: 'note', uid: 'n_gone', patch: note(`${MARK} was here`) }),
      op(api, {
        kind: 'note',
        uid: 'n_held',
        patch: note(`${MARK} on the web`, { source: 'web' }),
      }),
    );
    await push(ann, op(api, { kind: 'note', uid: 'n_gone', deleted: true }));
    return evidence(
      [
        line('Builds run with pnpm'),
        line(KEPT),
        line('Say why in a commit'),
        line(`${MARK} was here`),
        line(`${MARK} on the web`),
        line('Tabs, not spaces'),
      ],
      [
        rule('n_kept', `Never tell ${MARK}`),
        rule('n_rule', 'Reset it.'),
        // The words of a rule under another's id, and the id of a rule with other words.
        rule('n_other', 'Reset it.'),
        rule('n_team', `Reset ${MARK}.`),
        rule('n_rule2', 'Name it.'),
      ],
    );
  };
  const JUDGED = {
    relied: {
      shared: [line('Builds run with pnpm'), line('Say why in a commit'), line('Tabs, not spaces')],
      private: 4,
      shown: 9,
    },
    rules: [rule('n_rule', 'Reset it.', 1), rule('n_rule2', 'Name it.', 2)],
  };

  it('whichever way they ask; its own computer is answered as it sent it', async () => {
    const e = await everything();
    expect(evidenceProblem(e)).toBeNull();
    const [answer] = await push(ann, runOf(api, e));
    // The sync rules say so, and released computers count on it.
    expect(answer!.record!.data.evidence).toEqual(e);
    expect(stored('run', `${ann.id}:speed`).evidence).toEqual(e);
    for (const [way, text] of await everyWay(bob)) {
      expect(text, way).not.toContain('deal is off');
      expect(text, way).not.toContain(`Never tell ${MARK}`);
    }
    for (const who of [ann, bob]) {
      const got = (await pull(who)).records.find((r) => r.kind === 'run')!;
      expect(got.data.evidence).toEqual({ ...e, ...JUDGED });
      expect(evidenceProblem(got.data.evidence)).toBeNull();
    }
    // A note that goes away since takes its line with it.
    await push(ann, op(api, { kind: 'note', uid: 'n_team', deleted: true }));
    const later = (await pull(bob)).records.find((r) => r.kind === 'run')!;
    const { relied } = later.data.evidence as EvidenceV2;
    expect(relied.shared.map((one) => one.text)).toEqual([
      'Say why in a commit',
      'Tabs, not spaces',
    ]);
    expect(relied.private).toBe(5);
  });

  it('knows a line as a computer cuts it: home folders, spaces and all', async () => {
    const texts = [
      `\n\n  Run   /home/ann/tools/build.sh first,\u200b then ${'wait and '.repeat(40)}\nand more`,
      '/Users/ann/x is where the cache lives',
      'x',
      // The 199th character is the first half of one that takes two, and one ends in a space there.
      `${'a'.repeat(198)}🚀 and more`,
      `${'b'.repeat(198)} and more`,
      // A home folder that shows only once another is gone.
      '/home/home/ann/ann/y',
      'Ship it ✔️ caf\u00e9\ufe0f\u3164 done',
    ];
    await push(
      ann,
      ...texts.map((text, i) =>
        op(api, { kind: 'note', uid: `n_${i}`, patch: note(forTeam(text)) }),
      ),
      // One typed on the dashboard keeps its home folder here.
      op(api, { kind: 'note', uid: 'n_raw', patch: note('/home/ann/y is where the logs are') }),
    );
    const first = (text: string) =>
      text
        .split('\n')
        .find((one) => one.trim())!
        .trim();
    const all = [...texts, '/home/ann/y is where the logs are'].map((text) => line(first(text)));
    // A record holds six at most.
    for (const some of [all.slice(0, 4), all.slice(4)]) {
      const e = fitEvidence(evidence(some));
      expect(e.relied.shared).toHaveLength(some.length);
      await push(ann, runOf(api, e));
      const got = (await pull(bob)).records.find((r) => r.kind === 'run')!;
      expect(got.data.evidence).toEqual(e);
    }
  });

  it('stays whole for its person in a private workspace, and is judged once a team has it', async () => {
    const own = await project('own');
    const e = evidence([line(KEPT)], [rule('n_mine', `Never tell ${MARK}`)]);
    await push(
      ann,
      op(own, { kind: 'note', uid: 'n_mine', patch: note(KEPT) }),
      runOf(own, e, 'own'),
    );
    const mine = async () =>
      (await pull(ann)).records.find((r) => r.uid === `${ann.id}:own`)!.data.evidence;
    expect(await mine()).toEqual(e);
    // Ann keeps the note, and shares the project from her computer.
    await push(ann, op(own, { kind: 'note', uid: 'n_mine', deleted: true, patch: { kept: true } }));
    const moved = await v1(
      server.base,
      ann.token,
      'POST',
      `projects/${own}/move`,
      { team: team.id },
      3,
    );
    expect(moved.status).toBe(200);
    const bobs = (await pull(bob)).records.filter((r) => r.project === own);
    expect(bobs.map((r) => r.kind)).toContain('run');
    expect(JSON.stringify(bobs)).not.toContain(MARK);
  });
});

describe('a suggestion says no reason of an older MyPi', () => {
  const TEXT = `MyPi thinks this note is out of date (Ann said (twice) that ${MARK} moved).`;
  const says = (uid: string, text: string, suggestion?: unknown) =>
    op(api, {
      kind: 'comment',
      uid,
      patch: { on: 'note:n_bob', text, ...(suggestion ? { suggestion } : {}) },
    });
  beforeEach(async () => {
    await push(
      bob,
      op(api, { kind: 'note', uid: 'n_bob', patch: note('The panel is on port 80') }),
    );
  });
  const cause = `extract: Ann said that ${MARK} moved`;

  it('when it arrives', async () => {
    await push(
      ann,
      says('c_old', TEXT, { status: 'retired', cause }),
      says('c_change', `MyPi suggests a change (${cause}).`, { type: 'fact', cause }),
      says('c_text', 'MyPi suggests: The panel is on port 81', { text: 'on port 81', cause }),
      says('c_own', 'I think (as Bob does) that this is old.'),
    );
    expect(stored('comment', 'c_old')).toEqual({
      on: 'note:n_bob',
      text: 'MyPi thinks this note is out of date.',
      suggestion: { status: 'retired' },
    });
    expect(stored('comment', 'c_change').text).toBe('MyPi suggests a change.');
    // What it suggests stays: Bob can still take it.
    expect(stored('comment', 'c_text')).toEqual({
      on: 'note:n_bob',
      text: 'MyPi suggests: The panel is on port 81',
      suggestion: { text: 'on port 81' },
    });
    expect(stored('comment', 'c_own').text).toBe('I think (as Bob does) that this is old.');
    for (const table of ['records', 'applied'])
      expect(JSON.stringify(server.ctx.db.prepare(`SELECT * FROM ${table}`).all())).not.toContain(
        MARK,
      );
  });

  it('and every time it is given out, when it arrived before 0.34.2', async () => {
    await push(ann, says('c_old', 'x'), runOf(api, evidence([])));
    asBefore('comment', 'c_old', {
      on: 'note:n_bob',
      text: TEXT,
      suggestion: { status: 'retired', cause },
    });
    const ways = await everyWay(bob);
    for (const [way, text] of ways) expect(text, way).not.toContain(MARK);
    // It is there, in each place that shows a comment.
    for (const [way, text] of ways.filter(([way]) => !/result|no comment/.test(way)))
      expect(text, way).toContain('MyPi thinks this note is out of date.');
    const got = (await pull(bob)).records.find((r: TeamRecord) => r.uid === 'c_old')!;
    expect(got.data.suggestion).toEqual({ status: 'retired' });
  });
});
