// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Evidence on the dashboard (0.33, STEP1 E9 and E10): a run's card on its page, and a team's
// Evidence panel. Everything comes from what the server keeps: GitHub is not asked, and nothing
// here posts anything.
//
// The panel shows, for each repository the team counts (by GitHub's number on the team's own
// list, `teamRepos`), what `measure` works out: pull requests opened, how many carry a card and
// how long they waited for a first approval, then the same before MyPi (the starting point).
// A person sees only the repositories of their own projects, and a card's sign-in never leaves.
import type { Evidence } from '@mypi/protocol';
import type { RunView } from './app-data.js';
import { fail, type Ctx, type Route } from './ctx.js';
import { now, role, type Row } from './db.js';
import { measure, type Measure, type MeasuredPull, type Median } from './evidence-measure.js';
import { cardOfBranch, cardState } from './github-cards.js';
import { nameOf, plainKey } from './github-installations.js';
import { teamPulls, teamRepos } from './github-pulls.js';
import {
  startingPointAgain,
  startLimits,
  teamStartingPoints,
  type StartingPoint,
} from './github-start.js';
import { requireTeam } from './team-routes.js';

const DAY = 86_400_000;
/** The days the panel counts, and the days before connecting that the starting point holds. */
export const EVIDENCE_DAYS = 30;

/** A run's posted card, for its page: the pull request's number and the comment's address. */
export interface RunCard {
  pr: number;
  /** Null when the address cannot be made (no App, and no name for the repository). */
  url: string | null;
}
/**
 * The card posted for a run's evidence, or null: the run's author's card for the record's
 * branch, in this project only, when it holds this run's record. A card that waits for its pull
 * request is not shown here.
 */
export function runCard(ctx: Ctx, project: string, run: RunView): RunCard | null {
  const e = run.data.evidence as Evidence | undefined;
  if (!e?.branch) return null;
  const card = cardOfBranch(ctx.db, project, run.author.id, e.branch);
  if (!card || card.evidence?.source !== 'run' || card.evidence.ref !== e.ref) return null;
  const { state, pr, url } = cardState(ctx, card);
  return state === 'posted' && pr !== null ? { pr, url } : null;
}

/** The starting point of one repository, as the panel shows it. */
export interface StartView {
  /** `none`: never begun. `reading`: under way or waiting. `done`: read. `failed`: see `failed`. */
  state: 'none' | StartingPoint['state'];
  /** The 30 days it holds: from `from` up to `to`, when the repository began to count. */
  from: number | null;
  to: number | null;
  /** When read: how many were opened then, and the median of all approved ones. */
  opened: number | null;
  median: Median | null;
  /** Why the last reading did not finish, in the server's own words. */
  failed: string | null;
  /**
   * When a new reading may begin, while that is later than now: a repository is read at most
   * once a day. Null when it may begin now.
   */
  again: number | null;
}
/** One repository a team counts, as its Evidence panel shows it (`GET teams/:team/evidence`). */
export interface RepoEvidence {
  /** The project's key, `github.com/acme/api`, and its `owner/name`. */
  repo: string;
  name: string;
  /** The person's projects that are this repository. */
  projects: string[];
  /** The window counted: the last 30 days, from when the repository began to count at most. */
  from: number;
  to: number;
  numbers: Omit<Measure, 'all'>;
  start: StartView;
}
export interface TeamEvidence {
  /** Whether this server has a GitHub App. */
  app: boolean;
  /** Whether the team has a GitHub connection at all. */
  connected: boolean;
  days: number;
  repos: RepoEvidence[];
}

/**
 * The posted cards of a team in a person's projects: each pull request's newest word, and when
 * its first card was posted (a posted card's `created`).
 */
function cardWords(ctx: Ctx, team: string, user: string) {
  const words = new Map<string, Pick<MeasuredPull, 'card' | 'cardAt'>>();
  const rows = ctx.db
    .prepare(
      `SELECT c.project, c.repo_id, c.number, c.status, c.created FROM github_cards c
       JOIN projects p ON p.id = c.project
       WHERE p.team = ? AND c.number IS NOT NULL AND c.comment IS NOT NULL
       ORDER BY c.changed, c.id`,
    )
    .all(team) as Row[];
  const mine = new Map<string, boolean>();
  for (const row of rows) {
    const project = String(row.project);
    if (!mine.has(project)) mine.set(project, !!role(ctx.db, project, user));
    if (!mine.get(project)) continue;
    const status = row.status;
    const key = `${String(row.repo_id)}#${Number(row.number)}`;
    const first = words.get(key)?.cardAt ?? null;
    const created = Number(row.created);
    words.set(key, {
      card: status === 'complete' || status === 'partial' || status === 'none' ? status : 'none',
      cardAt: first === null ? created : Math.min(first, created),
    });
  }
  return words;
}
/**
 * A team's Evidence panel for one person: each repository of their projects that the team counts.
 * Over the last 30 days, or since the repository began to count when that is later, so no pull
 * request is in both the window and the starting point.
 */
export function teamEvidence(ctx: Ctx, team: string, user: string, at = now()): TeamEvidence {
  const connected = !!ctx.db.prepare('SELECT 1 FROM team_github WHERE team = ?').get(team);
  const repos = teamRepos(ctx.db, team, user);
  const starts = new Map(
    teamStartingPoints(ctx, team, { user }).map((start) => [start.repoId, start]),
  );
  const last = at - EVIDENCE_DAYS * DAY;
  // From the earliest day any window needs: a starting point can be long ago.
  const since = Math.min(
    last,
    ...[...starts.values()].map((start) => start.started - EVIDENCE_DAYS * DAY),
  );
  const words = cardWords(ctx, team, user);
  const pulls = teamPulls(ctx, team, { user, since });
  const names = new Map<string, string[]>();
  for (const project of ctx.db
    .prepare(
      `SELECT p.name, p.remote FROM projects p JOIN members m ON m.project = p.id AND m.user = ?
       WHERE p.team = ? AND p.merged_into IS NULL ORDER BY p.name COLLATE NOCASE`,
    )
    .all(user, team) as Row[]) {
    const key = plainKey(String(project.remote));
    names.set(key, [...(names.get(key) ?? []), String(project.name)]);
  }
  const againMs = startLimits(ctx).againMs;
  return {
    app: !!ctx.githubApp,
    connected,
    days: EVIDENCE_DAYS,
    repos: repos.map(({ repoId, repo }) => {
      const rows: MeasuredPull[] = pulls
        .filter((pull) => pull.repoId === repoId && pull.repo === repo)
        .map((pull) => {
          const word = words.get(`${repoId}#${pull.number}`);
          return { ...pull, card: word?.card ?? null, cardAt: word?.cardAt ?? null };
        });
      const start = starts.get(repoId) ?? null;
      const from = Math.max(last, start?.started ?? last);
      const { all: _, ...numbers } = measure(rows, { from, to: null });
      const reading = ctx.db
        .prepare('SELECT started FROM github_readings WHERE repo_id = ?')
        .get(repoId) as Row | undefined;
      const again = reading ? Number(reading.started) + againMs : 0;
      const before = start && { from: start.started - EVIDENCE_DAYS * DAY, to: start.started };
      const then = start?.state === 'done' ? measure(rows, before!) : null;
      return {
        repo,
        name: nameOf(repo) ?? repo,
        projects: names.get(repo) ?? [],
        from,
        to: at,
        numbers,
        start: {
          state: start?.state ?? 'none',
          from: before?.from ?? null,
          to: before?.to ?? null,
          opened: then?.opened ?? null,
          median: then?.all ?? null,
          failed: start?.failed ?? null,
          again: again > at ? again : null,
        },
      };
    }),
  };
}

export const EVIDENCE_VIEW_ROUTES: Route[] = [
  {
    // A team's Evidence panel: for each repository of the person's projects that the team counts,
    // the last 30 days and the starting point. GitHub is not asked.
    method: 'GET',
    path: 'teams/:team/evidence',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me);
      return teamEvidence(ctx, String(team.id), me);
    },
  },
  {
    // An owner reads a repository's starting point again after it failed (`startingPointAgain`).
    // The reading's own budget holds: a repository is read at most once a day.
    method: 'POST',
    path: 'teams/:team/evidence/again',
    auth: 'web',
    scope: 'team',
    // Ten presses a minute for one person, counted apart from their other calls.
    limit: 10,
    limitKey: ({ user }) => `evidence-again:${String(user.id)}`,
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me, 'owner');
      const id = String(team.id);
      const repo = typeof call.body.repo === 'string' ? plainKey(call.body.repo) : '';
      const filed = teamRepos(ctx.db, id, me).filter((one) => one.repo === repo);
      if (!repo || !filed.length) return fail(404, 'This team counts no such repository.');
      const shown = teamEvidence(ctx, id, me).repos.find((one) => one.repo === repo)!;
      if (shown.start.state === 'reading') return fail(409, 'It is being read from GitHub now.');
      if (shown.start.again !== null)
        return fail(
          409,
          'MyPi reads a repository from GitHub at most once a day. Try again later.',
        );
      if (!startingPointAgain(ctx, id, repo))
        return fail(409, 'No working GitHub connection covers this repository now.');
      return { ok: true };
    },
  },
];
