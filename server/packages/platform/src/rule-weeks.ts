// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The measure of "say it once" (0.34, STEP2 R12): for a team, how many team rules were made each
// week, and how many times a reviewer said a rule again, over the last 12 weeks. The team's page
// shows both lines beside Step 1's Evidence panel.
//
// Counts of work, never of people: no name, no author and no reviewer is read or answered. A
// rule is a convention in one of the team's projects or its handbook (STEP2 R1), counted in the
// week it reached the server (`records.created`); a deleted one is not counted, nor one that waits for a yes. "Said again" is
// a row of `github_said_again` (github-rules.ts), counted by its time. A person sees only the
// numbers of the projects they are a member of, and of the handbook when they read it.
import type { Route } from './ctx.js';
import { memberProjects, now, type Db, type Row } from './db.js';
import { weekOf } from './lib.js';
import { requireTeam } from './team-routes.js';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** How many weeks the lines cover, this one included. */
export const RULE_WEEKS = 12;

/** One week of a team's two lines. */
export interface RuleWeek {
  /** Its Monday at 00:00 UTC. The last week is the one under way. */
  from: number;
  /** Team rules made that week. */
  made: number;
  /** Times a reviewer said a rule again that week. */
  again: number;
}
/** `GET /app/api/teams/:team/rules`: the last 12 weeks, oldest first. */
export interface RuleWeeks {
  weeks: RuleWeek[];
}

/** The team's projects (its handbook too) whose notes this person reads. None in a private one. */
function teamProjects(db: Db, team: string, user: string): string[] {
  return (
    db
      .prepare(
        `SELECT p.id FROM projects p JOIN teams t ON t.id = p.team
         JOIN json_each(?) mine ON mine.value = p.id WHERE p.team = ? AND t.personal = 0`,
      )
      .all(JSON.stringify(memberProjects(db, user)), team) as Row[]
  ).map((row) => String(row.id));
}

/**
 * A team's two weekly lines for one person: rules made and rules said again, each of the last
 * 12 weeks, in the projects they see. A week with none reads 0.
 */
export function ruleWeeks(db: Db, team: string, user: string, at = now()): RuleWeeks {
  const start = weekOf(at) - (RULE_WEEKS - 1) * WEEK;
  const weeks: RuleWeek[] = Array.from({ length: RULE_WEEKS }, (_, i) => ({
    from: start + i * WEEK,
    made: 0,
    again: 0,
  }));
  const projects = JSON.stringify(teamProjects(db, team, user));
  const add = (rows: Row[], field: 'made' | 'again') => {
    for (const row of rows) {
      const week = weeks[Math.floor((Number(row.at) - start) / WEEK)];
      if (week) week[field]++;
    }
  };
  add(
    db
      .prepare(
        `SELECT r.created AS at FROM records r JOIN json_each(?) mine ON mine.value = r.project
         WHERE r.kind = 'note' AND r.deleted = 0 AND json_extract(r.data, '$.type') = 'convention'
           AND coalesce(json_extract(r.data, '$.held'), 0) = 0
           AND r.created >= ? AND r.created <= ?`,
      )
      .all(projects, start, at) as Row[],
    'made',
  );
  add(
    db
      .prepare(
        `SELECT s.at FROM github_said_again s JOIN json_each(?) mine ON mine.value = s.project
         WHERE s.at >= ? AND s.at <= ?`,
      )
      .all(projects, start, at) as Row[],
    'again',
  );
  return { weeks };
}

export const RULE_WEEK_ROUTES: Route[] = [
  {
    // A team's two weekly lines (STEP2 R12), on its Projects tab: numbers only, never a name.
    method: 'GET',
    path: 'teams/:team/rules',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me);
      return ruleWeeks(ctx.db, String(team.id), me);
    },
  },
];
