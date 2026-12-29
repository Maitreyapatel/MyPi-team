// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team that finished some work (0.37), written into a server's database, for the looks of its Results page
// (tests/e2e/dashboard-results.test.ts). All of it is made up. Times are days before now, so it is the same on any weekday.
import type { GoalCheck } from '@mypi/protocol';
import { goal } from './dashboard-board.js';
import { a, DAY, HOUR, server } from './dashboard-people.js';

const REPOS = { api: '880011', web: '880012' } as const;
type Place = keyof typeof REPOS;
const ago = (days: number) => Date.now() - Math.round(days * DAY);
const sha = (n: number) => (n * 7919 + 4099).toString(16).padStart(40, 'c');
const command = (line: string): GoalCheck => ({ kind: 'command', command: line });

/** The team connected GitHub 70 days ago, and it covers both repositories. */
export function connectGithub() {
  const { db } = server.ctx;
  const by = a.dara.who.id;
  db.prepare(
    `INSERT INTO github_installations(id, account, kind, repos, created) VALUES ('7001', 'acme', 'Organization', 'all', 1)`,
  ).run();
  db.prepare(
    `INSERT INTO team_github(team, installation, "by", created) VALUES (?, '7001', ?, 1)`,
  ).run(a.team, by);
  for (const [name, id] of Object.entries(REPOS)) {
    db.prepare(
      `INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved) VALUES (?, '7001', ?, ?, ?, 1)`,
    ).run(a.team, `acme/${name}`, id, by);
    db.prepare(
      'INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES (?, ?, ?, ?, 8)',
    ).run(id, `github.com/acme/${name}`, ago(70), ago(70));
  }
}
interface PullRow {
  opened: number;
  /** Hours to its first approval; none: nobody approved it. */
  approved?: number;
  merged?: number;
  /** Its evidence card, posted at once. */
  card?: 'complete' | 'partial';
  /** The card is about a commit before the newest one. */
  late?: boolean;
  before?: boolean;
}
export function pull(place: Place, number: number, branch: string, row: PullRow) {
  const { db } = server.ctx;
  const repo = `github.com/acme/${place}`;
  const opened = ago(row.opened);
  const merged = row.merged === undefined ? null : ago(row.merged);
  db.prepare(
    `INSERT INTO github_pulls(repo_id, repo, number, opened, ready, approved, merged, closed, head, branch, updated, "before", private)
     VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, 1)`,
  ).run(
    REPOS[place],
    repo,
    number,
    opened,
    row.approved === undefined ? null : opened + row.approved * HOUR,
    merged,
    sha(number),
    branch,
    merged ?? opened,
    row.before ? 1 : 0,
  );
  if (!row.card) return;
  db.prepare(
    `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, evidence, now, head, status, why, comment, created, changed)
     VALUES (?, ?, ?, ?, ?, ?, '{"source":"session"}', '{}', ?, ?, '[]', '1', ?, ?)`,
  ).run(
    a[place],
    repo,
    REPOS[place],
    number,
    branch,
    a.ben.who.id,
    sha(row.late ? number + 9000 : number),
    row.card,
    opened + 1000,
    opened + 1000,
  );
}
/** The pull request of a goal, as the goal knows it. */
const of = (number: number, state: 'open' | 'merged') => ({
  branch: `goal-${number}`,
  pull: { number, state, head: sha(number), headAt: ago(1) },
});
const passed = (days: number, number: number | null, more: object = {}) => ({
  how: 'fresh' as const,
  at: ago(days),
  ...(number === null ? {} : { commit: sha(number) }),
  ...more,
});
function run(uid: string, place: Place, days: number, data: object) {
  const { db } = server.ctx;
  const { n } = db.prepare('SELECT MAX(seq) + 1 AS n FROM records').get() as { n: number };
  db.prepare(
    `INSERT INTO records(kind, uid, project, author, updated_by, version, data, seq, created, updated)
     VALUES ('run', ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  ).run(
    `${a.ben.who.id}:${uid}`,
    a[place],
    a.ben.who.id,
    a.ben.who.id,
    JSON.stringify({ state: 'done', kind: 'optimize', kept: [], ...data }),
    n,
    ago(days),
    ago(days),
  );
}

/** Twelve pieces of work in the last three weeks, more in the weeks before, two that wait, and what was learned. */
export async function exampleResults() {
  const { ann, ben, chen, dara, api, web } = a;
  const { db } = server.ctx;
  connectGithub();
  const join = db.prepare(
    "INSERT OR IGNORE INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)",
  );
  for (const [project, who] of [
    [web, ben],
    [web, chen],
    [web, dara],
    [api, dara],
  ] as const)
    join.run(project, who.who.id);
  const done = (days: number) => ({ at: ago(days), how: 'merged' as const });
  const lower = (name: string, unit: string, now: number, target: number | null): GoalCheck => ({
    kind: 'number',
    name,
    unit,
    direction: 'lower',
    now,
    target,
    noise: 2,
  });
  // Got better: two numbers, one by a run.
  await goal(chen, api, 'One query for the order list', lower('Order list', 'ms', 1240, 400), {
    owner: chen,
    passed: passed(3, 209, { of: [3, 3], value: 310 }),
    ...of(209, 'merged'),
    run: { uid: `${ben.who.id}:orders`, ended: true },
    done: done(2),
    updated: ago(2),
  });
  run('orders', 'api', 3, {
    name: 'One query for the order list',
    verdict: 'confirmed',
    metric: 'latency (ms)',
    direction: 'minimize',
    baseline: 1240,
    best: 310,
    experiments: 14,
    evidence: { attempts: 14, kept: 3, covers: { commit: sha(209) } },
  });
  pull('api', 209, 'goal-209', { opened: 3, approved: 3, merged: 2, card: 'complete' });
  await goal(ann, web, 'Run the tests in half a minute', lower('Time of the tests', 's', 41, 30), {
    owner: ann,
    passed: passed(9, 118, { of: [3, 3], value: 28 }),
    ...of(118, 'merged'),
    done: done(8),
    updated: ago(8),
  });
  pull('web', 118, 'goal-118', { opened: 9, approved: 2, merged: 8, card: 'complete' });
  // Checked by a command, by a person, and with a card alone.
  await goal(ben, api, 'Retry failed uploads', command('pnpm test uploads'), {
    owner: ben,
    passed: passed(5, 212, { how: 'session' }),
    ...of(212, 'merged'),
    done: done(4),
    updated: ago(4),
  });
  pull('api', 212, 'goal-212', { opened: 5, approved: 4, merged: 4, card: 'complete' });
  const calmer = await goal(
    dara,
    web,
    'A calmer sign-in page',
    { kind: 'look', who: ann.who.id },
    {
      owner: dara,
      passed: { how: 'look', by: ann.who.id, at: ago(19) },
      done: { at: ago(18), how: 'said', by: dara.who.id },
      updated: ago(18),
    },
  );
  await goal(chen, api, 'Say why an import failed', command('pnpm test imports'), {
    owner: chen,
    passed: passed(14, 201, { of: [3, 3] }),
    ...of(201, 'merged'),
    done: done(13),
    updated: ago(13),
  });
  pull('api', 201, 'goal-201', { opened: 14, approved: 2, merged: 13 });
  for (const [number, branch, days] of [
    [203, 'feat/export-orders', 17],
    [206, 'fix/time-zones', 7],
    [208, 'docs/webhooks', 6],
    [211, 'feat/bulk-refund', 4.5],
  ] as const)
    pull('api', number, branch, {
      opened: days + 0.3,
      approved: 2.5,
      merged: days,
      card: 'complete',
    });
  // Changed after its check, never checked, and never checked and taken back.
  pull('web', 121, 'fix/focus-ring', {
    opened: 6,
    approved: 9,
    merged: 5,
    card: 'complete',
    late: true,
  });
  pull('api', 214, 'fix/invoice-sum', { opened: 3.6, approved: 11, merged: 3 });
  pull('web', 124, 'feat/currency-cache', { opened: 2.8, approved: 8, merged: 2.3 });
  pull('web', 126, 'revert-124-feat/currency-cache', { opened: 1.1, approved: 0.3, merged: 1 });
  // The weeks before.
  let n = 20;
  for (const [weeks, checked, other] of [
    [4, 4, 2],
    [5, 3, 2],
    [6, 4, 1],
    [7, 2, 3],
    [8, 2, 2],
    [9, 1, 2],
  ] as const)
    for (let i = 0; i < checked + other; i++) {
      const days = weeks * 7 + 1 + i / 10;
      const card = i < checked ? { card: 'complete' as const } : {};
      pull('api', n++, `fix/older-${n}`, {
        opened: days + 0.4,
        approved: 5 + i,
        merged: days,
        ...card,
      });
    }
  for (let i = 0; i < 8; i++)
    pull('web', 10 + i, `old-${i}`, {
      opened: 72 + i,
      approved: 9 + i,
      merged: 71.5 + i,
      before: true,
    });
  // Checked, and not used yet.
  await goal(dara, web, 'A smaller first page', lower('First page', 'KB', 412, 300), {
    owner: dara,
    passed: passed(6, 127, { of: [3, 3], value: 296 }),
    ...of(127, 'open'),
    updated: ago(6),
  });
  pull('web', 127, 'goal-127', { opened: 6, card: 'complete' });
  pull('api', 216, 'fix/quiet-logs', { opened: 2.7, approved: 5, card: 'complete' });
  // Learned.
  run('cache', 'api', 12, { name: 'A second cache for prices', verdict: 'worse', experiments: 11 });
  run('fonts', 'web', 6, {
    name: 'Load the fonts later',
    verdict: 'not confirmed',
    experiments: 9,
  });
  run('slow', 'api', 8, {
    name: 'Where the checkout spends its time',
    kind: 'explore',
    verdict: null,
  });
  await a.share('n_cents', 'Money is counted in cents, never as a fraction.', api, {
    type: 'convention',
  });
  await a.share('n_db', 'Tests never share a database.', api, { type: 'convention' });
  db.prepare('INSERT INTO github_said_again(uid, project, number, at) VALUES (?, ?, 212, ?)').run(
    'n_db',
    api,
    ago(4),
  );
  return { calmer };
}
