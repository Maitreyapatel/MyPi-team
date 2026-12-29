// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A board for the tests (0.36, STEP4): goals of the team in threads.ts, and pull requests as GitHub tells of them.
import { randomBytes } from 'node:crypto';
import type { ActBody, GoalBody, GoalDetail, GoalsAnswer, ToldBody } from '@mypi/protocol';
import { pullChanged, savePull } from '../../packages/platform/src/github-pulls.js';
import type { Cloud } from './cloud.js';
import type { Computer, Refusal } from './threads.js';

export const goalId = () => `g_${randomBytes(18).toString('base64url')}`;
export const TESTS = { kind: 'command', command: 'pnpm test imports' } as const;
type Answer = Promise<{ status: number; body: GoalDetail & Refusal }>;
/** What a person does with goals from their computer. */
export const board = (who: Computer) => ({
  add: (project: string, text: string, more: Partial<GoalBody> = {}): Answer =>
    who.v1('POST', `projects/${project}/goals`, { id: goalId(), text, check: TESTS, ...more }),
  act: (goal: string, act: ActBody['act'], more: Partial<ActBody> = {}): Answer =>
    who.v1('POST', `goals/${goal}/act`, { act, ...more }),
  told: (goal: string, body: ToldBody): Answer => who.v1('PUT', `goals/${goal}/told`, body),
  read: (goal: string): Answer => who.v1('GET', `goals/${goal}`),
  since: async (cursor = 0, reads = '') =>
    (await who.v1<GoalsAnswer>('GET', `goals?since=${cursor}&reads=${reads}`)).body,
});
const REPO = '880011';
const INSTALLATION = '7001';
/** The team counts the repository of one of its projects: `github.com/acme/api`. */
export function countRepository(server: Cloud, team: string, by: string, repo = 'acme/api') {
  const { db } = server.ctx;
  db.prepare(
    `INSERT INTO github_installations(id, account, kind, repos, created) VALUES (?, 'acme', 'Organization', 'all', 1)`,
  ).run(INSTALLATION);
  db.prepare('INSERT INTO team_github(team, installation, "by", created) VALUES (?, ?, ?, 1)').run(
    team,
    INSTALLATION,
    by,
  );
  db.prepare(
    'INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved) VALUES (?, ?, ?, ?, ?, 1)',
  ).run(team, INSTALLATION, repo, REPO, by);
}
const sha = (word: string) => Buffer.from(word.padEnd(20, '.')).toString('hex').slice(0, 40);
export const COMMIT = { one: sha('one'), two: sha('two'), three: sha('three') };
/** GitHub says something of a pull request. Each time is a little later than the one before. */
let later = 0;
export function githubSays(
  server: Cloud,
  action: 'opened' | 'synchronize' | 'closed' | 'reopened',
  /** `over`: when it was closed or merged, for one that GitHub tells of again. */
  pull: {
    number: number;
    branch: string;
    head: string;
    merged?: boolean;
    fork?: boolean;
    over?: number;
  },
  repo = 'github.com/acme/api',
) {
  const at = Date.now() + ++later;
  const over = pull.over ?? at;
  savePull(
    server.ctx.db,
    { repoId: REPO, repo },
    {
      number: pull.number,
      opened: at,
      merged: pull.merged ? over : null,
      closed: action === 'closed' ? over : null,
      head: pull.head,
      branch: pull.branch,
      fork: !!pull.fork,
      draft: false,
      updated: at,
      private: true,
    },
  );
  pullChanged(server.ctx, {
    repoId: REPO,
    repo,
    number: pull.number,
    head: pull.head,
    branch: pull.branch,
    action,
    installation: INSTALLATION,
  });
}
