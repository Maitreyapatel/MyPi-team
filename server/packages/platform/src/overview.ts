// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the dashboard's pages need in one call each: Today, Work's runs, what waits for you (the
// Memory page and dashboards before 0.28), and Account's computers with the memories on them.
import { listRuns } from './app-data.js';
import type { Ctx, Route } from './ctx.js';
import { memberProjects, now, type Row } from './db.js';
import { recordJudge } from './given-out.js';
import { todayFeed } from './today.js';

const DAY = 86_400_000;
const me = (call: { user: Row }) => String(call.user.id);
const data = (row: Row) => JSON.parse(String(row.data)) as Record<string, unknown>;
/** `?, ?, ?` for a list of values. */
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export const OVERVIEW_ROUTES: Route[] = [
  {
    // Today (0.28): what needs you, what runs and what ended since `since` (your last visit), from
    // what the server keeps. The page merges it with each online computer's own Today.
    method: 'GET',
    path: 'today',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) => todayFeed(ctx, me(call), Number(call.query.get('since'))),
  },
  {
    // The projects in the rail (0.28): each one you are in, the most recently changed first. With
    // its key (0.29), so the dashboard knows it among a computer's projects.
    method: 'GET',
    path: 'projects',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const projects = memberProjects(ctx.db, me(call));
      if (!projects.length) return { projects: [] };
      return {
        projects: (
          ctx.db
            .prepare(
              `SELECT p.id, p.name, p.remote, coalesce((SELECT MAX(r.updated) FROM records r WHERE r.project = p.id),
                 p.created) AS updated
               FROM projects p WHERE p.id IN (${marks(projects.length)})
                 AND p.remote != 'me:' AND p.remote NOT LIKE 'handbook:%'
               ORDER BY updated DESC`,
            )
            .all(...projects) as Row[]
        ).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          remote: String(r.remote),
          updated: Number(r.updated),
        })),
      };
    },
  },
  {
    // Work (0.29): the runs in every project you are in, a teammate's too. Results changed in the
    // last 30 days (at most 100) and runs at work now, each newest first, with its project's name
    // and whether that project is in your private workspace.
    method: 'GET',
    path: 'runs',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const mine = me(call);
      const projects = memberProjects(ctx.db, mine);
      if (!projects.length) return { runs: [], live: [] };
      const about = new Map(
        (
          ctx.db
            .prepare(
              `SELECT p.id, p.name, t.personal FROM projects p JOIN teams t ON t.id = p.team
               WHERE p.id IN (${marks(projects.length)})`,
            )
            .all(...projects) as Row[]
        ).map((r) => [String(r.id), { projectName: String(r.name), personal: !!r.personal }]),
      );
      const people = ctx.db.prepare('SELECT name FROM users WHERE id = ?');
      const where = (project: string) => about.get(project) ?? { projectName: '', personal: false };
      return {
        runs: listRuns(ctx.db, projects, mine, now() - 30 * DAY).map((run) => ({
          ...run,
          ...where(run.project),
        })),
        live: ctx.live
          .list(mine)
          .sort((a, b) => b.at - a.at)
          .map((card) => ({
            ...card,
            ...where(card.project),
            mine: card.author === mine,
            by: String((people.get(card.author) as Row | undefined)?.name ?? 'Former member'),
          })),
      };
    },
  },
  {
    // Notes waiting for your OK, notes with two versions, new comments on what you wrote,
    // research running, and recent changes, across the projects you are in.
    method: 'GET',
    path: 'inbox',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const mine = me(call);
      const projects = memberProjects(ctx.db, mine);
      const empty = { waiting: [], conflicts: [], comments: [], running: [], recent: [] };
      if (!projects.length) return empty;
      const names = new Map(
        (
          ctx.db
            .prepare(`SELECT id, name FROM projects WHERE id IN (${marks(projects.length)})`)
            .all(...projects) as Row[]
        ).map((r) => [String(r.id), String(r.name)]),
      );
      const where = `r.project IN (${marks(projects.length)})`;
      const notes = (extra: string, ...args: (string | number)[]) =>
        (
          ctx.db
            .prepare(
              `SELECT r.*, u.name AS author_name FROM records r LEFT JOIN users u ON u.id = r.author
               WHERE ${where} AND r.kind = 'note' AND r.deleted = 0 ${extra}
               ORDER BY r.updated DESC LIMIT 20`,
            )
            .all(...projects, ...args) as Row[]
        ).map((r) => ({
          project: String(r.project),
          projectName: names.get(String(r.project)) ?? '',
          uid: String(r.uid),
          text: String(data(r).text ?? ''),
          author: String(r.author_name ?? 'Former member'),
          updated: Number(r.updated),
        }));
      const judge = recordJudge(ctx.db);
      const live = "AND json_extract(r.data, '$.status') IN ('active', 'pinned')";
      return {
        // You can OK a teammate's note learned from research or the web (never your own).
        waiting: notes(`${live} AND json_extract(r.data, '$.held') = 1 AND r.author != ?`, mine),
        conflicts: notes(`${live} AND json_extract(r.data, '$.conflict') IS NOT NULL`),
        comments: (
          ctx.db
            .prepare(
              `SELECT c.project, c.data, c.updated, u.name AS author_name, t.kind AS on_kind,
                 t.uid AS on_uid, t.data AS on_data
               FROM records c
               JOIN records t ON t.project = c.project AND t.deleted = 0
                 AND json_extract(c.data, '$.on') = t.kind || ':' || t.uid
               LEFT JOIN users u ON u.id = c.author
               WHERE ${where.replace('r.project', 'c.project')} AND c.kind = 'comment'
                 AND c.deleted = 0 AND c.author != ? AND t.author = ? AND c.updated > ?
               ORDER BY c.updated DESC LIMIT 20`,
            )
            .all(...projects, mine, mine, now() - 14 * DAY) as Row[]
        ).map((r) => ({
          project: String(r.project),
          projectName: names.get(String(r.project)) ?? '',
          on: { kind: String(r.on_kind), uid: String(r.on_uid) },
          onText: String(data({ data: r.on_data }).text ?? data({ data: r.on_data }).name ?? ''),
          text: String(
            judge({ kind: 'comment', project: String(r.project), data: data(r) }).text ?? '',
          ),
          author: String(r.author_name ?? 'Former member'),
          at: Number(r.updated),
        })),
        running: ctx.live.list(mine).map((card) => ({
          ...card,
          projectName: names.get(card.project) ?? '',
        })),
        recent: (
          ctx.db
            .prepare(
              `SELECT a.seq, a.at, a.action, a.project, u.name AS actor FROM audit a
               LEFT JOIN users u ON u.id = a.actor
               WHERE a.project IN (${marks(projects.length)}) AND a.action NOT LIKE 'vote.%'
               ORDER BY a.seq DESC LIMIT 15`,
            )
            .all(...projects) as Row[]
        ).map((r) => ({
          at: Number(r.at),
          action: String(r.action),
          project: String(r.project),
          projectName: names.get(String(r.project)) ?? '',
          actor: r.actor ? String(r.actor) : null,
        })),
      };
    },
  },
  {
    // Account → Computers: each signed-in computer once, with the memories on it that can be used
    // from here (remote use), so one list says everything about a computer.
    method: 'GET',
    path: 'computers',
    auth: 'web',
    scope: 'self',
    run(ctx: Ctx, call) {
      const mine = me(call);
      const devices = ctx.db
        .prepare(
          "SELECT id, label, created, used, client FROM tokens WHERE user = ? AND kind = 'device' ORDER BY used DESC",
        )
        .all(mine) as Row[];
      const owner = new Map(
        (ctx.db.prepare('SELECT id, token FROM links WHERE user = ?').all(mine) as Row[]).map(
          (r) => [String(r.id), String(r.token)],
        ),
      );
      const views = ctx.remote ? ctx.links.views(mine) : [];
      return {
        remote: ctx.remote,
        computers: devices.map((d) => ({
          ...d,
          memories: views.filter((v) => owner.get(v.id) === d.id),
        })),
      };
    },
  },
];
