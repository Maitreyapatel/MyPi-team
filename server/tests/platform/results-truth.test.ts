// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PushResult } from '@mypi/protocol';
import type { TeamResults } from '../../packages/platform/src/results.js';
import { savePull } from '../../packages/platform/src/github-pulls.js';
import { disconnectInstallation } from '../../packages/platform/src/github-installations.js';
import { saveApproval } from '../../packages/platform/src/github-pulls.js';
import {
  headline,
  markOf,
  proofText,
  resultsText,
  saidText,
  titleOf,
  unseenText,
  waitText,
} from '../../apps/dashboard/src/results/model.js';
import { cloudServer, note, op, type Cloud } from '../helpers/cloud.js';
import { board, COMMIT, countRepository, githubSays } from '../helpers/goals.js';
import { acme, type Acme, type Computer, type Refusal } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// What the Results page says, against what is true (0.37). Somebody who did not build the page broke each of these on
// 2026-12-29, through real calls: a computer that tells, a browser that acts, GitHub that says something.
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
const DAY = 86_400_000;
const results = async (who: Computer, query = '', team = a.team) =>
  (await who.app<TeamResults & Refusal>('GET', `teams/${team}/results${query}`)).body;
const github = () => countRepository(server, a.team, a.dara.who.id);
const merge = (number: number, branch: string, head: string) => {
  githubSays(server, 'opened', { number, branch, head });
  githubSays(server, 'closed', { number, branch, head, merged: true });
};
async function checked(text: string, branch: string, commit: string = COMMIT.one, who = a.ben) {
  const { id } = (await board(who).add(a.api, text, { take: true })).body;
  const res = await board(who).told(id, {
    branch,
    passed: { how: 'fresh', ago: 0, commit, of: [3, 3] },
  });
  expect(res.status).toBe(200);
  return id;
}
async function shareRun(who: Computer, name: string, data: object) {
  const uid = `${who.who.id}:${name.replace(/ /g, '-')}`;
  const pushed = await who.v1<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(a.api, {
        kind: 'run',
        uid,
        patch: { name, state: 'done', finished: Date.now(), ...data },
      }),
    ],
  });
  expect(pushed.body.results[0]).toMatchObject({ ok: true });
  return uid;
}
const evidence = (commit: string | null, branch: string, over: object = {}) => ({
  v: 1,
  source: 'run',
  ref: 'orders',
  goal: 'Faster orders',
  repo: 'github.com/acme/api',
  branch,
  base: null,
  covers: { commit, files: [], total: 0 },
  checks: [],
  measure: null,
  tried: [],
  attempts: 14,
  kept: 3,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [],
  who: { person: null, agent: null, model: null },
  made: Date.now(),
  client: '0.36.0',
  ...over,
});
/** What a reader sees: the first sentence, each finished line, each waiting line. */
const page = (r: TeamResults) => ({
  first: saidText(headline(r.sums)),
  finished: r.finished.map(
    (one) =>
      `${markOf(one).word}: ${titleOf(one)}${one.pull ? ` #${one.pull.number}` : ''}: ${proofText(one)}`,
  ),
  waiting: r.waiting.map(
    (one) => `${titleOf(one)}: ${waitText(one, Date.now()).replace(/,.*/, '')}`,
  ),
});

describe('one piece of work is counted once', () => {
  it('a goal its owner said is done, whose pull request is opened after that', async () => {
    github();
    const id = await checked('Say why an import failed', 'imports');
    expect((await board(a.ben).act(id, 'done')).status).toBe(200);
    merge(5, 'imports', COMMIT.one);
    // The goal knows its branch, and no pull request: it was over before there was one.
    expect((await board(a.ben).read(id)).body).toMatchObject({ branch: 'imports', pull: null });
    const r = await results(a.ben);
    expect(r.sums.finished).toBe(1);
  });
  it('the same with a run: all three are one', async () => {
    github();
    const branch = 'mypi/research/orders';
    const { id } = (await board(a.ben).add(a.api, 'Faster orders', { take: true })).body;
    const uid = await shareRun(a.ben, 'Order list', {
      kind: 'build',
      verdict: 'confirmed',
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    await board(a.ben).told(id, {
      run: { uid, ended: true },
      branch,
      passed: { how: 'fresh', ago: 0, commit: COMMIT.one, of: [3, 3] },
    });
    await board(a.ben).act(id, 'done');
    merge(5, branch, COMMIT.one);
    const r = await results(a.ben);
    expect(r.sums.finished).toBe(1);
  });
  it('opened again, and said done again: one line, which says that no check is known since', async () => {
    github();
    const id = await checked('Say why an import failed', 'imports');
    merge(5, 'imports', COMMIT.one);
    const before = page(await results(a.ben));
    expect((await board(a.ben).act(id, 'again')).status).toBe(200);
    expect((await board(a.ben).act(id, 'done')).status).toBe(200);
    const r = await results(a.ben);
    expect(before.finished[0]).toContain('passed, 3 of 3 in a fresh copy');
    expect(r.sums).toMatchObject({ finished: 1, none: 1 });
    expect(page(r).finished[0]).toContain('no check known since it was opened again');
  });
  it('a branch that is used for a second pull request leaves the first one its run', async () => {
    github();
    const branch = 'ben-work';
    await shareRun(a.ben, 'Order list', {
      kind: 'optimize',
      verdict: 'confirmed',
      metric: 'latency (ms)',
      direction: 'minimize',
      baseline: 1240,
      best: 310,
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    merge(5, branch, COMMIT.one);
    merge(6, branch, COMMIT.two);
    const r = await results(a.ben);
    expect(r.finished.filter((one) => one.title === 'Order list')).toHaveLength(1);
  });
});

describe('checked, not used yet: nothing that was merged, closed or done', () => {
  it('not one that was merged before GitHub was connected, which the server read at connect time', async () => {
    await checked('Say why an import failed', 'imports');
    github();
    const { db } = server.ctx;
    const at = Date.now();
    db.prepare(
      'INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES (?, ?, ?, ?, 1)',
    ).run('880011', 'github.com/acme/api', at, at);
    savePull(
      db,
      { repoId: '880011', repo: 'github.com/acme/api' },
      {
        number: 5,
        opened: at - DAY,
        merged: at - 3_600_000,
        closed: at - 3_600_000,
        head: COMMIT.one,
        branch: 'imports',
        fork: false,
        draft: false,
        updated: at - 3_600_000,
        private: true,
      },
      { before: true },
    );
    const r = await results(a.ben);
    expect(r.waiting).toEqual([]);
  });
  it('GitHub is disconnected while a pull request is open: nobody knows any more, and it keeps its number', async () => {
    github();
    await checked('Say why an import failed', 'imports');
    githubSays(server, 'opened', { number: 5, branch: 'imports', head: COMMIT.one });
    expect(disconnectInstallation(server.ctx, a.team, '7001', a.dara.who.id)).not.toBeNull();
    const r = await results(a.ben);
    expect(page(r).waiting).toEqual(['Say why an import failed: checked less than a day ago']);
    expect(r.waiting[0]).toMatchObject({ next: 'unseen', pull: { number: 5 } });
  });
  it('without GitHub nobody can say that there is no pull request, or that nobody merged it', async () => {
    await checked('Say why an import failed', 'imports');
    await shareRun(a.ben, 'Order list', {
      kind: 'optimize',
      verdict: 'confirmed',
      branch: 'mypi/research/orders',
    });
    const r = await results(a.ben);
    expect(r.github).toBe(false);
    for (const line of page(r).waiting) expect(line).not.toContain('has no open pull request');
  });
  it('not the run of a goal that a teammate took over and finished', async () => {
    const branch = 'mypi/research/orders';
    const { id } = (await board(a.ben).add(a.api, 'Faster orders', { take: true })).body;
    const uid = await shareRun(a.ben, 'Order list', {
      kind: 'build',
      verdict: 'confirmed',
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    await board(a.ben).told(id, {
      run: { uid, ended: true },
      branch,
      passed: { how: 'fresh', ago: 0, commit: COMMIT.one, of: [3, 3] },
    });
    expect((await board(a.ben).act(id, 'offer', { to: a.chen.who.id })).status).toBe(200);
    expect((await board(a.chen).act(id, 'take')).status).toBe(200);
    expect((await board(a.chen).act(id, 'done')).status).toBe(200);
    const r = await results(a.ben);
    expect(r.waiting).toEqual([]);
  });
  it('nor when the teammate set it aside instead', async () => {
    const branch = 'mypi/research/orders';
    const { id } = (await board(a.ben).add(a.api, 'Faster orders', { take: true })).body;
    const uid = await shareRun(a.ben, 'Order list', {
      kind: 'build',
      verdict: 'confirmed',
      branch,
    });
    await board(a.ben).told(id, { run: { uid, ended: true }, branch });
    await board(a.ben).act(id, 'offer', { to: a.chen.who.id });
    await board(a.chen).act(id, 'take');
    expect((await board(a.chen).act(id, 'aside')).status).toBe(200);
    const r = await results(a.ben);
    expect(r.waiting).toEqual([]);
  });
  it('nor one whose pull request was closed without a merge', async () => {
    github();
    await checked('Say why an import failed', 'imports');
    githubSays(server, 'opened', { number: 5, branch: 'imports', head: COMMIT.one });
    githubSays(server, 'closed', { number: 5, branch: 'imports', head: COMMIT.one });
    const r = await results(a.ben);
    expect(r.waiting).toEqual([]);
  });
});

describe('what is said of a check', () => {
  it('approved on GitHub: no check is known, and it says that somebody approved it', async () => {
    github();
    githubSays(server, 'opened', { number: 5, branch: 'fix-sums', head: COMMIT.one });
    saveApproval(server.ctx.db, '880011', 5, Date.now());
    githubSays(server, 'closed', { number: 5, branch: 'fix-sums', head: COMMIT.one, merged: true });
    const r = await results(a.ben);
    expect(page(r).finished[0]).toContain('no check known, approved by a reviewer');
    expect(r.sums.checked).toBe(0);
  });
  it('a check told only after the merge is not taken, so none is known', async () => {
    github();
    const { id } = (await board(a.ben).add(a.api, 'Say why an import failed', { take: true })).body;
    await board(a.ben).told(id, { branch: 'imports' });
    merge(5, 'imports', COMMIT.one);
    // It passed ten minutes ago, on exactly that commit. The computer was offline, and tells it now.
    const late = await board(a.ben).told(id, {
      passed: { how: 'session', ago: 600_000, commit: COMMIT.one },
    });
    const r = await results(a.ben);
    expect(late.status).toBe(409);
    expect(page(r).finished[0]).toContain('no check known');
  });
  it('a goal opened again after its merge: the merge stays, and says so', async () => {
    github();
    const id = await checked('Say why an import failed', 'imports');
    merge(5, 'imports', COMMIT.one);
    const before = page(await results(a.ben));
    await board(a.ben).act(id, 'again');
    const r = await results(a.ben);
    expect(before.finished).toHaveLength(1);
    expect(page(r).finished).toEqual([
      'Not checked: Say why an import failed #5: no check known · its goal was opened again after that',
    ]);
    expect(r.waiting).toEqual([]);
  });
  it('somebody looked before there was a pull request: on which commit is not known, not “changed”', async () => {
    github();
    const { id } = (
      await board(a.ben).add(a.api, 'A calmer page', {
        take: true,
        check: { kind: 'look', who: a.chen.who.id },
      })
    ).body;
    await board(a.ben).told(id, { branch: 'calm' });
    expect((await board(a.chen).act(id, 'good')).status).toBe(200);
    merge(5, 'calm', COMMIT.one);
    const r = await results(a.ben);
    expect(page(r).finished[0]).toContain('on which commit is not known');
  });
  it('the same for a run’s record from before evidence existed', async () => {
    github();
    const branch = 'mypi/research/orders';
    await shareRun(a.ben, 'Order list', { kind: 'optimize', verdict: 'confirmed', branch });
    merge(5, branch, COMMIT.one);
    const r = await results(a.ben);
    expect(page(r).finished[0]).toContain('on which commit is not known');
  });
  it('who was to look said “not yet”: not checked, though its run was confirmed', async () => {
    const branch = 'mypi/research/orders';
    const { id } = (
      await board(a.ben).add(a.api, 'Faster orders', {
        take: true,
        check: { kind: 'look', who: a.chen.who.id },
      })
    ).body;
    const uid = await shareRun(a.ben, 'Order list', {
      kind: 'optimize',
      verdict: 'confirmed',
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    await board(a.ben).told(id, { run: { uid, ended: true }, branch });
    expect((await board(a.chen).act(id, 'not-good')).body.failed).not.toBeNull();
    await board(a.ben).act(id, 'done');
    const r = await results(a.ben);
    expect(r.finished[0]!.proof.state).not.toBe('checked');
  });
  it('a goal’s number got worse again after its run: not checked, and not better', async () => {
    const branch = 'mypi/research/orders';
    const { id } = (
      await board(a.ben).add(a.api, 'Orders under 500 ms', {
        take: true,
        check: {
          kind: 'number',
          name: 'latency',
          unit: 'ms',
          direction: 'lower',
          target: 500,
          now: 1240,
          noise: null,
          key: 'orders',
        },
      })
    ).body;
    const uid = await shareRun(a.ben, 'Order list', {
      kind: 'optimize',
      verdict: 'confirmed',
      metric: 'latency (ms)',
      direction: 'minimize',
      baseline: 1240,
      best: 310,
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    await board(a.ben).told(id, {
      run: { uid, ended: true },
      branch,
      passed: { how: 'fresh', ago: 1000, commit: COMMIT.one, value: 310 },
    });
    const worse = await board(a.ben).told(id, { failed: { ago: 0, value: 1300 } });
    expect(worse.body.failed).toMatchObject({ value: 1300 });
    await board(a.ben).act(id, 'done');
    const r = await results(a.ben);
    expect(r.better).toEqual([]);
    expect(r.finished[0]!.proof.state).not.toBe('checked');
  });
  it('the command failed in a session after its run: not checked', async () => {
    const branch = 'mypi/research/orders';
    const { id } = (await board(a.ben).add(a.api, 'Imports say why', { take: true })).body;
    const uid = await shareRun(a.ben, 'Imports', {
      kind: 'build',
      verdict: 'confirmed',
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    await board(a.ben).told(id, {
      run: { uid, ended: true },
      branch,
      passed: { how: 'fresh', ago: 1000, commit: COMMIT.one, of: [3, 3] },
    });
    expect((await board(a.ben).told(id, { failed: { ago: 0 } })).body.passed).toBeNull();
    await board(a.ben).act(id, 'done');
    const r = await results(a.ben);
    expect(r.finished[0]!.proof.state).not.toBe('checked');
  });
});

describe('taken back', () => {
  it('taken back and put in again within one week is no news from before', async () => {
    github();
    merge(5, 'fix-sums', COMMIT.one);
    merge(6, 'revert-5-fix-sums', COMMIT.two);
    merge(7, 'revert-6-revert-5-fix-sums', COMMIT.three);
    const r = await results(a.ben);
    expect(r.sums).toMatchObject({ finished: 1, back: 0 });
    expect(r.earlier).toEqual([]);
  });
  it('a branch that names an open pull request took nothing back, and is work', async () => {
    github();
    githubSays(server, 'opened', { number: 12, branch: 'columns', head: COMMIT.one });
    merge(13, 'revert-12-columns-idea', COMMIT.two);
    const r = await results(a.ben);
    expect(r.earlier).toEqual([]);
    expect(r.sums.finished).toBe(1);
  });
});

describe('weeks', () => {
  it('weeks from before GitHub was connected: it says since when pull requests count', async () => {
    github();
    const { db } = server.ctx;
    const at = Date.now();
    const started = at - 6 * 7 * DAY;
    db.prepare(
      'INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES (?, ?, ?, ?, 3)',
    ).run('880011', 'github.com/acme/api', started, started);
    for (let n = 1; n <= 3; n++)
      savePull(
        db,
        { repoId: '880011', repo: 'github.com/acme/api' },
        {
          number: n,
          opened: started - n * 7 * DAY,
          merged: started - n * 7 * DAY + 1000,
          closed: started - n * 7 * DAY + 1000,
          head: COMMIT.one,
          branch: `b${n}`,
          fork: false,
          draft: false,
          updated: started - n * 7 * DAY + 1000,
          private: true,
        },
        { before: true },
      );
    merge(9, 'now', COMMIT.two);
    const r = await results(a.ben);
    expect(r.weeks.at(-1)!.other).toBe(1);
    expect(r.began).toEqual([{ project: a.api, at: started }]);
    expect(unseenText(r)[0]).toMatch(
      /^Pull requests count from the day they were connected: api from /,
    );
  });
});

describe('it names nobody', () => {
  it('a person of the team, elsewhere in a branch’s name than in front', async () => {
    github();
    merge(5, 'fix-sums-ben', COMMIT.one);
    merge(6, 'feature-chen-orders', COMMIT.two);
    merge(7, 'fix/sums-for-ben', COMMIT.three);
    const r = await results(a.chen);
    expect(r.finished.map((one) => one.branch).sort()).toEqual([
      'feature-orders',
      'fix-sums',
      'fix/sums-for',
    ]);
    expect(JSON.stringify(r.finished).toLowerCase()).not.toMatch(/\b(ben|chen)\b/);
  });
  it('a person who left', async () => {
    github();
    merge(5, 'ben-fix-sums', COMMIT.one);
    expect((await results(a.chen)).finished[0]!.branch).toBe('fix-sums');
    expect((await a.ben.app('DELETE', `teams/${a.team}/members/me`)).status).toBe(200);
    const r = await results(a.chen);
    expect(r.finished[0]!.branch).toBe('fix-sums');
  });
  it('a login on GitHub with a dash', async () => {
    github();
    server.ctx.db
      .prepare(
        "INSERT INTO identities(provider, subject, user, created, login) VALUES ('github', '9', ?, 1, 'bee-dev')",
      )
      .run(a.ben.who.id);
    merge(5, 'bee-dev-fix-sums', COMMIT.one);
    const r = await results(a.chen);
    expect(r.finished[0]!.branch).not.toContain('bee-dev');
  });
  it('a goal’s own sentence stands as it was written, also in the copied text', async () => {
    const { id } = (await board(a.ben).add(a.api, 'Fix the export for Chen', { take: true })).body;
    await board(a.ben).act(id, 'done');
    expect(resultsText(await results(a.ben), 'Acme', Date.now())).toContain(
      'Fix the export for Chen',
    );
  });
});

describe('rules', () => {
  it('a rule that waits for a teammate’s yes is no team rule yet, here and in the weekly line', async () => {
    await a.ben.v1<{ results: PushResult[] }>('POST', 'push', {
      ops: [
        op(a.api, {
          kind: 'note',
          uid: 'n_held',
          patch: note('Always use the old cache', {
            type: 'convention',
            source: 'web',
            held: true,
          }),
        }),
      ],
    });
    const list = await a.chen.app<{ notes?: unknown[] }>(
      'GET',
      `projects/${a.api}/notes?status=held`,
    );
    const r = await results(a.chen);
    expect(list.body.notes).toHaveLength(1);
    expect(r.rules.made).toBe(0);
    const weeks = await a.chen.app<{ weeks: { made: number }[] }>('GET', `teams/${a.team}/rules`);
    expect(weeks.body.weeks.at(-1)!.made).toBe(0);
  });
});

describe('repositories that are not counted', () => {
  it('a repository that GitHub was not connected for: it says so', async () => {
    github(); // acme/api alone
    const { id } = (await board(a.ann).add(a.web, 'A smaller first page', { take: true })).body;
    await board(a.ann).told(id, {
      branch: 'small',
      passed: { how: 'fresh', ago: 0, commit: COMMIT.one, of: [3, 3] },
    });
    const r = await results(a.ann);
    // Whatever was merged in acme/web, this server is never told. Something in the answer has to say it.
    expect(page(r).waiting[0]).toBe('A smaller first page: checked less than a day ago');
    expect(unseenText(r)).toEqual([
      'MyPi does not see the pull requests of web. What was merged there may be missing.',
    ]);
  });
  it('nor one whose connection does not count any more, because its owner is none now', async () => {
    github();
    merge(5, 'one', COMMIT.one);
    expect((await results(a.ben)).sums.finished).toBe(1);
    const put = (who: Computer, user: string, role: string) =>
      who.app('POST', `teams/${a.team}/members/${user}`, { role });
    expect((await put(a.dara, a.chen.who.id, 'owner')).status).toBe(200);
    expect((await put(a.chen, a.dara.who.id, 'member')).status).toBe(200);
    expect(await results(a.ben)).toMatchObject({ sums: { finished: 0 }, unseen: [a.api] });
  });
});

describe('who sees what (held)', () => {
  it('odd ways to ask, and people who are not in it', async () => {
    github();
    await checked('Say why an import failed', 'imports');
    await a.share('n_rule', 'Money is counted in cents', a.api, { type: 'convention' });
    const ask = async (who: Computer, query: string) => {
      const res = await who.app<TeamResults & Refusal>('GET', `teams/${a.team}/results${query}`);
      return { status: res.status, text: JSON.stringify(res.body) };
    };
    const seen: Record<string, number> = {};
    for (const query of [
      '',
      '?weeks=1',
      '?weeks=12',
      '?project=',
      `?project=${a.web}&project=${a.api}`,
      '?project=%00',
      `?project=${a.api.toUpperCase()}`,
      `?project[]=${a.api}`,
      '?weeks=4&weeks=12',
    ]) {
      const anns = await ask(a.ann, query);
      seen[query] = anns.status;
      expect(anns.text).not.toMatch(/import|cents|"name":"api"/);
      expect(anns.text).not.toContain(a.api);
    }
    const none = await ask(a.ann, '?project=p_none');
    const theirs = await ask(a.ann, `?project=${a.api}`);
    expect(theirs).toEqual(none);
    for (const who of [a.eve, a.gus]) expect((await ask(who, '')).status).toBe(404);
    // An owner of the project is taken out of it.
    server.ctx.db
      .prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'owner', 1)")
      .run(a.api, a.dara.who.id);
    await a.dara.v1('DELETE', `projects/${a.api}/members/${a.ben.who.id}`);
    const bens = await ask(a.ben, '');
    expect(bens.status).toBe(200);
    expect(bens.text).not.toMatch(/import|cents/);
  });
});
