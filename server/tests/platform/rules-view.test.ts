// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type NoteUseCount } from '@mypi/protocol';
import { weekOf } from '../../packages/platform/src/lib.js';
import { RULE_WEEKS, ruleWeeks } from '../../packages/platform/src/rule-weeks.js';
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
import { tempDir } from '../helpers/tmp.js';

// Team rules on the dashboard (0.34, K4, STEP2 R6, R9, R12): a rule's row shows where it applies
// and the team's sums of use; only its author changes where it applies, through the same push as
// any edit. A team's page shows two weekly lines, rules made and rules said again: counts of
// work, never of people.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let eve: Person;
let team: { id: string; slug: string };
/** The team's project, its handbook, Ann's private project and Eve's team's project. */
let api: string;
let handbook: string;
let diary: string;
let evesTeam: { id: string; slug: string };
let evesProject: string;

const push = (who: { token: string }, ops: unknown[]) =>
  v1<{ results: { ok: boolean; error?: string }[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops },
    3,
  );
const rule = (text: string, extra: Record<string, unknown> = {}) =>
  note(text, { type: 'convention', ...extra });
/** A computer sends its counts (a minute apart from its last call: the limit is one a minute). */
const send = (who: { token: string }, ...counts: NoteUseCount[]) => {
  server.ctx.hits.clear();
  return v1(server.base, who.token, 'POST', 'notes/use', { counts });
};
interface Shown {
  uid: string;
  type: string;
  author: { id: string; name: string };
  text: string;
  paths?: string[];
  use?: { reached: number; cited: number; again: number };
}
const notesOf = async (who: Person, project: string) =>
  (await app<{ notes: Shown[] }>(server.base, who.cookie, 'GET', `projects/${project}/notes`)).body
    .notes;
const byUid = (notes: Shown[], uid: string) => notes.find((n) => n.uid === uid);
const act = (who: Person, project: string, uid: string, body: Record<string, unknown>) =>
  app<{ note?: Shown; replaced?: string; error?: { message: string } }>(
    server.base,
    who.cookie,
    'POST',
    `projects/${project}/notes/${uid}`,
    body,
  );
const said = (uid: string, project: string, number: number, at: number) =>
  server.ctx.db
    .prepare('INSERT INTO github_said_again(uid, project, number, at) VALUES (?, ?, ?, ?)')
    .run(uid, project, number, at);

beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
  team = (
    await v1<{ id: string; slug: string }>(server.base, ann.token, 'POST', 'teams', {
      name: 'Acme',
    })
  ).body;
  const link = (
    await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
  ).body.link;
  bob = await joinByInvite(server, link, 'Bob');
  const create = async (who: Person, name: string, where?: string) =>
    (
      await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        ...(where ? { team: where } : {}),
      })
    ).body.id;
  api = await create(ann, 'api', team.id);
  diary = await create(ann, 'diary');
  handbook = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', `teams/${team.id}/handbook`, {}, 3)
  ).body.id;
  const pushed = await push(ann, [
    op(api, {
      kind: 'note',
      uid: 'n_reset',
      patch: rule('Reset the database for each test.', { paths: ['tests/**'] }),
    }),
    op(api, { kind: 'note', uid: 'n_names', patch: rule('Name each test after the behaviour.') }),
    op(api, { kind: 'note', uid: 'n_fact', patch: note('The parser is hand written.') }),
    op(handbook, { kind: 'note', uid: 'n_why', patch: rule('Commit messages say why.') }),
    op(diary, { kind: 'note', uid: 'n_diary', patch: rule('Keep a diary of slow tests.') }),
  ]);
  expect(pushed.body.results.every((r) => r.ok)).toBe(true);
  expect(
    (
      await push(bob, [
        op(api, { kind: 'note', uid: 'n_bobs', patch: rule('Squash before merging.') }),
      ])
    ).body.results[0],
  ).toMatchObject({ ok: true });
  evesTeam = (
    await v1<{ id: string; slug: string }>(server.base, eve.token, 'POST', 'teams', {
      name: 'Eve Corp',
    })
  ).body;
  evesProject = await create(eve, 'robot', evesTeam.id);
  await push(eve, [
    op(evesProject, { kind: 'note', uid: 'n_eve', patch: rule('Calibrate the arm first.') }),
  ]);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('a team rule on the dashboard', () => {
  it('carries where it applies, and only the team’s sums of use', async () => {
    await send(
      ann,
      { uid: 'n_reset', reached: 9, cited: 2 },
      { uid: 'n_fact', reached: 4, cited: 4 },
    );
    await send(
      bob,
      { uid: 'n_reset', reached: 5, cited: 1 },
      { uid: 'n_why', reached: 3, cited: 0 },
    );
    said('n_reset', api, 12, Date.now());
    const notes = await notesOf(bob, api);
    expect(byUid(notes, 'n_reset')).toMatchObject({
      paths: ['tests/**'],
      use: { reached: 14, cited: 3, again: 1 },
    });
    // A rule with no numbers yet has none to show; a note that is no rule never shows them.
    expect(byUid(notes, 'n_names')!.use).toBeUndefined();
    expect(byUid(notes, 'n_names')!.paths).toBeUndefined();
    expect(byUid(notes, 'n_fact')!.use).toBeUndefined();
    // The handbook's rules, the note's own page and a search say the same.
    expect(byUid(await notesOf(ann, handbook), 'n_why')!.use).toEqual({
      reached: 3,
      cited: 0,
      again: 0,
    });
    const page = await app<{ note: Shown }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${api}/notes/n_reset`,
    );
    expect(page.body.note.use).toEqual({ reached: 14, cited: 3, again: 1 });
    const found = await app<{ notes: Shown[] }>(server.base, ann.cookie, 'GET', 'search?q=reset');
    expect(byUid(found.body.notes, 'n_reset')!.use).toEqual({ reached: 14, cited: 3, again: 1 });
    // Never one computer's counts.
    expect(JSON.stringify(notes)).not.toMatch(/"reached":(9|5)\b/);
    // A private project's rule has no sums, even for its owner.
    expect(byUid(await notesOf(ann, diary), 'n_diary')!.use).toBeUndefined();
  });

  it('only its author changes where it applies, through the same push as its text', async () => {
    // Ann's own rule: she sets, changes and clears where it applies.
    const set = await act(ann, api, 'n_names', { action: 'paths', paths: [' src/', 'tests/**'] });
    expect(set.status).toBe(200);
    expect(set.body.note!.paths).toEqual(['src/', 'tests/**']);
    const both = await act(ann, api, 'n_names', {
      action: 'edit',
      text: 'Name each test after what it checks.',
      before: 'Name each test after the behaviour.',
      paths: ['tests/'],
    });
    expect(both.body.note).toMatchObject({
      text: 'Name each test after what it checks.',
      paths: ['tests/'],
    });
    // An edit that does not say where keeps it.
    const words = await act(ann, api, 'n_names', { action: 'edit', text: 'Name tests well.' });
    expect(words.body.note!.paths).toEqual(['tests/']);
    const cleared = await act(ann, api, 'n_names', { action: 'paths', paths: [] });
    expect(cleared.body.note!.paths).toBeUndefined();
    // Patterns the protocol refuses, in its own words.
    for (const [paths, words] of [
      [['/etc/passwd'], 'repository'],
      [['a', 'a'], 'twice'],
      [Array.from({ length: 9 }, (_, i) => `p${i}/`), '1 to 8'],
      ['tests/', 'list of patterns'],
    ] as const) {
      const res = await act(ann, api, 'n_names', { action: 'paths', paths });
      expect(res.status, String(paths)).toBe(400);
      expect(res.body.error!.message).toContain(words);
    }
    // Bob's rule: Ann, a team owner, may not change where it applies; mergeOp refuses.
    const refused = await act(ann, api, 'n_bobs', { action: 'paths', paths: ['src/'] });
    expect(refused.status).toBe(400);
    expect(refused.body.error!.message).toBe("Only the author can change a note's paths.");
    expect(byUid(await notesOf(ann, api), 'n_bobs')!.paths).toBeUndefined();
  });

  it('a correction replaces a teammate’s rule, where it applied unless it says otherwise', async () => {
    const kept = await act(bob, api, 'n_reset', { action: 'edit', text: 'Reset it per file.' });
    expect(kept.body.replaced).toBe('n_reset');
    expect(kept.body.note).toMatchObject({
      type: 'convention',
      text: 'Reset it per file.',
      author: { id: bob.id },
      paths: ['tests/**'],
    });
    // The correction's patterns are checked as any.
    const wrong = await act(ann, api, 'n_bobs', {
      action: 'edit',
      text: 'Squash before merging to main.',
      paths: ['../src/'],
    });
    expect(wrong.status).toBe(400);
    const elsewhere = await act(ann, api, 'n_bobs', {
      action: 'edit',
      text: 'Squash before merging to main.',
      paths: ['src/'],
    });
    expect(elsewhere.body.note).toMatchObject({ author: { id: ann.id }, paths: ['src/'] });
  });

  it('a new rule may say where it applies', async () => {
    const added = await app<{ note: Shown }>(
      server.base,
      bob.cookie,
      'POST',
      `projects/${handbook}/notes`,
      { text: 'Pin each dependency.', type: 'convention', paths: ['package.json', ''] },
    );
    expect(added.status).toBe(200);
    expect(added.body.note).toMatchObject({ type: 'convention', paths: ['package.json'] });
    const everywhere = await app<{ note: Shown }>(
      server.base,
      bob.cookie,
      'POST',
      `projects/${handbook}/notes`,
      { text: 'Write the why.', type: 'convention', paths: [] },
    );
    expect(everywhere.body.note.paths).toBeUndefined();
  });
});

describe('the team’s two weekly lines', () => {
  const DAY = 86_400_000;
  const WEEK = 7 * DAY;
  // Wednesday 16 December 2026, at noon UTC: its week began on Monday the 14th.
  const AT = Date.UTC(2026, 11, 16, 12);
  const created = (uid: string, at: number) =>
    server.ctx.db
      .prepare("UPDATE records SET created = ? WHERE kind = 'note' AND uid = ?")
      .run(at, uid);

  it('weeks begin on Monday, UTC', () => {
    expect(weekOf(AT)).toBe(Date.UTC(2026, 11, 14));
    expect(weekOf(Date.UTC(2026, 11, 14))).toBe(Date.UTC(2026, 11, 14));
    expect(weekOf(Date.UTC(2026, 11, 13, 23, 59))).toBe(Date.UTC(2026, 11, 7));
  });

  it('counts rules made and said again each week, in the projects the person sees', async () => {
    // This week: Ann's two rules in api. Three weeks ago: the handbook's and Bob's. A fact, a
    // private rule, Eve's team's rule and a deleted rule never count; nor does one 12 weeks ago.
    for (const uid of ['n_reset', 'n_names', 'n_fact', 'n_diary', 'n_eve']) created(uid, AT - DAY);
    created('n_why', AT - 3 * WEEK);
    created('n_bobs', AT - 3 * WEEK);
    await push(ann, [
      op(api, { kind: 'note', uid: 'n_gone', patch: rule('Gone soon.') }),
      op(api, { kind: 'note', uid: 'n_old', patch: rule('Long ago.') }),
    ]);
    await push(ann, [op(api, { kind: 'note', uid: 'n_gone', deleted: true })]);
    created('n_gone', AT - DAY);
    created('n_old', weekOf(AT) - 11 * WEEK - 1);
    // Said again: twice this week, once last week, once in Eve's team and once in the private one.
    said('n_reset', api, 5, AT - 2 * DAY);
    said('n_reset', api, 6, AT - DAY);
    said('n_why', handbook, 6, AT - WEEK);
    said('n_eve', evesProject, 1, AT - DAY);
    said('n_diary', diary, 2, AT - DAY);
    const { weeks } = ruleWeeks(server.ctx.db, team.id, bob.id, AT);
    expect(weeks).toHaveLength(RULE_WEEKS);
    expect(weeks.map((w) => w.from)).toEqual(
      Array.from({ length: RULE_WEEKS }, (_, i) => weekOf(AT) - (RULE_WEEKS - 1 - i) * WEEK),
    );
    expect(weeks.map((w) => w.made)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 2]);
    expect(weeks.map((w) => w.again)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
    // The answer holds numbers and Mondays, nothing else: no name, no rule, no project.
    for (const week of weeks) expect(Object.keys(week)).toEqual(['from', 'made', 'again']);
    // Through the route, for a member: the same shape, never a name.
    const res = await app<{ weeks: unknown[] }>(
      server.base,
      bob.cookie,
      'GET',
      `teams/${team.slug}/rules`,
    );
    expect(res.status).toBe(200);
    expect(res.body.weeks).toHaveLength(RULE_WEEKS);
    expect(res.text).not.toMatch(/Ann|Bob|Reset|n_reset|Acme|github\.com/);
  });

  it('a team with nothing shows zeros, and an outsider gets nothing', async () => {
    const { weeks } = ruleWeeks(server.ctx.db, evesTeam.id, eve.id, AT);
    expect(weeks.map((w) => [w.made, w.again])).toEqual(
      Array.from({ length: RULE_WEEKS }, () => [0, 0]),
    );
    // A private workspace has no team rules.
    const own = (
      server.ctx.db.prepare('SELECT p.team FROM projects p WHERE p.id = ?').get(diary) as {
        team: string;
      }
    ).team;
    expect(
      ruleWeeks(server.ctx.db, own, ann.id, Date.now()).weeks.every((w) => !w.made && !w.again),
    ).toBe(true);
    for (const key of [team.id, team.slug]) {
      const res = await app(server.base, eve.cookie, 'GET', `teams/${key}/rules`);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('weeks');
    }
  });
});
