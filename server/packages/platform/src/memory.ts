// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Your memory across your computers (0.22): each computer's topics, and what the dashboard's
// Memory pages read. Everything here is the caller's own: their projects, their `me:` project,
// their computers. Topic names and computer names are never shown to anyone else.
import { findSecret, LIMITS, type TopicsBody, type TopicsResult } from '@mypi/protocol';
import { fail, type Ctx, type Route } from './ctx.js';
import { memberProjects, now, role, transaction, type Db, type Row } from './db.js';
import { needRoom, ROOM } from './room.js';

const LIVE_NOTE =
  "r.kind = 'note' AND r.deleted = 0 AND json_extract(r.data, '$.status') IN ('active', 'pinned')";
const count = (db: Db, sql: string, ...args: (string | number)[]) =>
  Number((db.prepare(sql).get(...args) as Row | undefined)?.n ?? 0);

/** Each computer sends its topic names for notes in one project; they are kept per sign-in. */
export const TOPIC_ROUTES: Route[] = [
  {
    method: 'PUT',
    path: 'topics/:id',
    auth: 'device',
    scope: 'project',
    limit: 120,
    maxBody: 256_000,
    run(ctx, { user, params, body, token }): TopicsResult {
      const project = params.id!;
      if (!role(ctx.db, project, String(user.id)))
        fail(404, 'No such project, or you are not a member.');
      const list = (body as Partial<TopicsBody>).topics;
      if (!Array.isArray(list) || list.length > LIMITS.topicsPerCall)
        fail(400, `Send at most ${LIMITS.topicsPerCall} topics at once.`);
      needRoom(ctx, user, list!.filter((topic) => topic?.name).length * ROOM.row);
      const sign = String(token.id);
      transaction(ctx.db, () => {
        const live = ctx.db.prepare(
          "SELECT 1 FROM records WHERE project = ? AND kind = 'note' AND uid = ? AND deleted = 0",
        );
        const put = ctx.db.prepare(
          `INSERT INTO note_topics(token, project, uid, name, position, updated) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(token, project, uid) DO UPDATE SET name = excluded.name,
             position = excluded.position, updated = excluded.updated`,
        );
        const drop = ctx.db.prepare(
          'DELETE FROM note_topics WHERE token = ? AND project = ? AND uid = ?',
        );
        for (const t of list!) {
          const uid = typeof t?.uid === 'string' ? t.uid.slice(0, 200) : '';
          if (!uid) continue;
          const name = typeof t.name === 'string' ? t.name.trim().slice(0, LIMITS.topicName) : '';
          // Only notes the project holds, and never a name that looks like a secret.
          if (!name || findSecret(name) || !live.get(project, uid)) drop.run(sign, project, uid);
          else
            put.run(
              sign,
              project,
              uid,
              name,
              Number.isFinite(t.position) ? Math.trunc(t.position!) : null,
              now(),
            );
        }
      });
      return {
        stored: count(
          ctx.db,
          'SELECT COUNT(*) AS n FROM note_topics WHERE token = ? AND project = ?',
          sign,
          project,
        ),
      };
    },
  },
];

/** The caller's own `me:` project (in their private workspace), or null. */
export function ownProject(db: Db, me: string): string | null {
  const row = db
    .prepare(
      `SELECT p.id FROM projects p JOIN members m ON m.project = p.id AND m.user = ?
       JOIN teams t ON t.id = p.team AND t.personal = 1 WHERE p.remote = 'me:'`,
    )
    .get(me) as Row | undefined;
  return row ? String(row.id) : null;
}
/** Counts of what your `me:` project holds: notes about you, kept notes, session summaries. */
export function ownCounts(db: Db, id: string) {
  const scoped = (empty: boolean) =>
    `SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'note' AND deleted = 0 AND coalesce(json_extract(data, '$.scope'), '') ${empty ? '=' : '!='} '' AND json_extract(data, '$.status') IN ('active', 'pinned')`;
  return {
    id,
    aboutYou: count(db, scoped(true), id),
    kept: count(db, scoped(false), id),
    summaries: count(
      db,
      "SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'summary' AND deleted = 0",
      id,
    ),
  };
}
/** The caller's computers that sent topics for a project, the most recent first. */
export function topicComputers(db: Db, me: string, project: string) {
  return (
    db
      .prepare(
        `SELECT nt.token AS id, t.label AS name, MAX(nt.updated) AS updated, COUNT(*) AS notes
         FROM note_topics nt JOIN tokens t ON t.id = nt.token AND t.user = ?
         WHERE nt.project = ? GROUP BY nt.token ORDER BY updated DESC`,
      )
      .all(me, project) as Row[]
  ).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    updated: Number(r.updated),
    notes: Number(r.notes),
  }));
}
/** The computer whose topics to show: the one asked for, if it is yours, else the latest. */
export function topicComputer(db: Db, me: string, project: string, wanted: string | null) {
  const list = topicComputers(db, me, project);
  return (list.find((c) => c.id === wanted) ?? list[0])?.id ?? null;
}
/** A project's topics as one of your computers groups its notes, with how many notes each has. */
export function projectTopics(db: Db, me: string, project: string, wanted: string | null) {
  const computers = topicComputers(db, me, project);
  const computer = computers.find((c) => c.id === wanted) ?? computers[0] ?? null;
  const topics = computer
    ? (
        db
          .prepare(
            `SELECT nt.name AS name, COUNT(*) AS count, MIN(nt.position) AS position
             FROM note_topics nt JOIN records r ON r.project = nt.project AND r.uid = nt.uid AND ${LIVE_NOTE}
             WHERE nt.token = ? AND nt.project = ? GROUP BY nt.name
             ORDER BY position IS NULL, position, nt.name COLLATE NOCASE`,
          )
          .all(computer.id, project) as Row[]
      ).map((t) => ({
        name: String(t.name),
        count: Number(t.count),
        position: t.position == null ? null : Number(t.position),
      }))
    : [];
  const total = count(
    db,
    `SELECT COUNT(*) AS n FROM records r WHERE r.project = ? AND ${LIVE_NOTE}`,
    project,
  );
  return {
    computers,
    computer: computer?.id ?? null,
    topics,
    unsorted: total - topics.reduce((a, t) => a + t.count, 0),
  };
}

export interface SummaryView {
  uid: string;
  goal: string;
  summary: string;
  decisions: string[];
  openThreads: string[];
  nextStep: string | null;
  started: number | null;
  ended: number | null;
  /** When it happened: the session's end, else its start, else when it arrived. */
  at: number;
  source: string;
  scope: string;
  scopeName: string | null;
  /** The project of yours it is about, when you still have it. */
  project: { id: string; name: string } | null;
  /** The computer it came from (its sign-in's label), when known. */
  device: string | null;
  /** The agent it was in (0.23, from its session id): Claude Code or Codex; null for Pi. */
  agent: 'claude-code' | 'codex' | null;
}
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/**
 * The caller's projects by the key a summary names: a team project first (its summaries are
 * yours too), and by name as a fallback for summaries written before a project's key changed.
 */
function projectsByKey(db: Db, me: string) {
  const ids = memberProjects(db, me);
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.remote, t.personal FROM projects p JOIN teams t ON t.id = p.team
       JOIN json_each(?) mine ON mine.value = p.id
       WHERE p.remote != 'me:' AND p.remote NOT LIKE 'handbook:%'`,
    )
    .all(JSON.stringify(ids)) as Row[];
  const byKey = new Map<string, { id: string; name: string }>();
  const byName = new Map<string, { id: string; name: string }>();
  // Private projects first, so a team project of the same key wins.
  for (const r of [...rows].sort((a, b) => Number(b.personal) - Number(a.personal))) {
    const p = { id: String(r.id), name: String(r.name) };
    byKey.set(String(r.remote), p);
    byName.set(String(r.name).toLowerCase(), p);
  }
  return (scope: string, name: string | null) =>
    byKey.get(scope) ?? (name ? byName.get(name.toLowerCase()) : undefined) ?? null;
}
function summaryView(row: Row, find: ReturnType<typeof projectsByKey>): SummaryView {
  const d = JSON.parse(String(row.data)) as Record<string, unknown>;
  const scope = typeof d.scope === 'string' ? d.scope : '';
  const scopeName = typeof d.scopeName === 'string' ? d.scopeName : null;
  const ended = time(d.ended);
  const started = time(d.started);
  return {
    uid: String(row.uid),
    goal: typeof d.goal === 'string' ? d.goal : '',
    summary: typeof d.summary === 'string' ? d.summary : '',
    decisions: strings(d.decisions),
    openThreads: strings(d.openThreads),
    nextStep: typeof d.nextStep === 'string' && d.nextStep ? d.nextStep : null,
    started,
    ended,
    at: ended ?? started ?? Number(row.created),
    source: typeof d.source === 'string' ? d.source : 'extract',
    scope,
    scopeName,
    project: find(scope, scopeName),
    device: (row.device as string | null) ?? null,
    agent:
      typeof d.session === 'string' && d.session.startsWith('claude:')
        ? 'claude-code'
        : typeof d.session === 'string' && d.session.startsWith('codex:')
          ? 'codex'
          : null,
  };
}
/** The newest summaries to look at: a bound, so a full `me:` project stays quick to read. */
const RECENT = 5000;
const AT =
  "coalesce(json_extract(r.data, '$.ended'), json_extract(r.data, '$.started'), r.created)";
/**
 * Your session summaries, newest first (by when the session happened), with filters: `project`
 * (one of yours) or `scope` (a project key), `q` (words in the goal, summary, next step, decisions
 * or open threads) and `before` (paging by time).
 */
export function listSummaries(db: Db, me: string, query: URLSearchParams) {
  const own = ownProject(db, me);
  if (!own) return { summaries: [] as SummaryView[], more: false };
  const limit = Math.min(100, Math.max(1, Number(query.get('limit') ?? 30) || 30));
  const before = Number(query.get('before') ?? 0) || Number.MAX_SAFE_INTEGER;
  const find = projectsByKey(db, me);
  const project = query.get('project');
  let scope = query.get('scope');
  if (project) {
    if (!role(db, project, me)) fail(404, 'No such project, or you are not a member.');
    scope = String(
      (db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as Row).remote,
    );
  }
  const words =
    (query.get('q') ?? '')
      .toLowerCase()
      .match(/[\p{L}\p{N}_]{2,}/gu)
      ?.slice(0, 6) ?? [];
  const text = `lower(coalesce(json_extract(r.data, '$.goal'), '') || ' ' || coalesce(json_extract(r.data, '$.summary'), '') || ' ' || coalesce(json_extract(r.data, '$.nextStep'), '') || ' ' || coalesce(json_extract(r.data, '$.decisions'), '') || ' ' || coalesce(json_extract(r.data, '$.openThreads'), ''))`;
  const rows = db
    .prepare(
      `SELECT r.*, ${AT} AS at FROM (SELECT * FROM records WHERE project = ? AND kind = 'summary'
         ORDER BY seq DESC LIMIT ${RECENT}) r
       WHERE r.deleted = 0 AND ${AT} < ?
       ${scope !== null ? "AND coalesce(json_extract(r.data, '$.scope'), '') = ?" : ''}
       ${words.map(() => `AND instr(${text}, ?) > 0`).join(' ')}
       ORDER BY at DESC LIMIT ?`,
    )
    .all(own, before, ...(scope !== null ? [scope] : []), ...words, limit + 1) as Row[];
  return {
    summaries: rows.slice(0, limit).map((r) => summaryView(r, find)),
    more: rows.length > limit,
  };
}
/** The latest session per project: where you left off (at most 12 projects). */
function leftOff(db: Db, own: string, find: ReturnType<typeof projectsByKey>) {
  const rows = db
    .prepare(
      `SELECT * FROM (SELECT r.*, ${AT} AS at,
         row_number() OVER (PARTITION BY coalesce(json_extract(r.data, '$.scope'), '') ORDER BY ${AT} DESC) AS n
         FROM (SELECT * FROM records WHERE project = ? AND kind = 'summary' ORDER BY seq DESC LIMIT 2000) r
         WHERE r.deleted = 0)
       WHERE n = 1 ORDER BY at DESC LIMIT 12`,
    )
    .all(own) as Row[];
  return rows.map((r) => summaryView(r, find));
}
/**
 * The Memory page: where you left off in each project, what you learned lately (with project and
 * computer), your projects with their counts, your `me:` counts and your computers.
 */
export function memoryOverview(
  ctx: Ctx,
  me: string,
  notes: (project: string, limit: number) => { created: number }[],
) {
  const db = ctx.db;
  const own = ownProject(db, me);
  const find = projectsByKey(db, me);
  const ids = memberProjects(db, me);
  const projects = (
    db
      .prepare(
        `SELECT p.id, p.name, p.remote, p.team, t.name AS team_name, t.personal,
           (SELECT COUNT(*) FROM records r WHERE r.project = p.id AND ${LIVE_NOTE}) AS notes,
           (SELECT COUNT(*) FROM records r WHERE r.project = p.id AND r.kind = 'run' AND r.deleted = 0) AS runs,
           (SELECT MAX(updated) FROM records r WHERE r.project = p.id) AS updated
         FROM projects p JOIN teams t ON t.id = p.team JOIN json_each(?) mine ON mine.value = p.id
         WHERE p.remote != 'me:' AND p.remote NOT LIKE 'handbook:%'
         ORDER BY updated DESC`,
      )
      .all(JSON.stringify(ids)) as Row[]
  ).map((p) => ({
    id: String(p.id),
    name: String(p.name),
    remote: String(p.remote),
    team: { id: String(p.team), name: String(p.team_name), personal: !!p.personal },
    notes: Number(p.notes),
    runs: Number(p.runs),
    updated: p.updated == null ? null : Number(p.updated),
  }));
  // Sessions per project key, from your own `me:` project.
  const sessions = new Map<string, number>(
    own
      ? (
          db
            .prepare(
              `SELECT coalesce(json_extract(data, '$.scope'), '') AS scope, COUNT(*) AS n FROM records
               WHERE project = ? AND kind = 'summary' AND deleted = 0 GROUP BY scope`,
            )
            .all(own) as Row[]
        ).map((r) => [String(r.scope), Number(r.n)])
      : [],
  );
  const recent = ids
    .flatMap((id) => notes(id, 20))
    .sort((a, b) => b.created - a.created)
    .slice(0, 20);
  const computers = (
    db
      .prepare(
        "SELECT label, used, client FROM tokens WHERE user = ? AND kind = 'device' ORDER BY used DESC",
      )
      .all(me) as Row[]
  ).map((t) => ({
    name: String(t.label),
    used: Number(t.used),
    client: (t.client as string | null) ?? null,
  }));
  return {
    own: own ? ownCounts(db, own) : null,
    leftOff: own ? leftOff(db, own, find) : [],
    projects: projects.map((p) => ({ ...p, sessions: sessions.get(p.remote) ?? 0 })),
    recent,
    computers,
  };
}
/** How many of your sessions are about one project (its Sessions tab shows when there are some). */
export function projectSessions(db: Db, me: string, project: string): number {
  const own = ownProject(db, me);
  if (!own) return 0;
  const remote = (
    db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as Row | undefined
  )?.remote;
  return remote == null
    ? 0
    : count(
        db,
        "SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'summary' AND deleted = 0 AND json_extract(data, '$.scope') = ?",
        own,
        String(remote),
      );
}
/** One of your summaries, for forgetting it (null when it is not yours or gone). */
export function ownSummary(db: Db, me: string, uid: string): { project: string } | null {
  const own = ownProject(db, me);
  if (!own) return null;
  const row = db
    .prepare(
      "SELECT 1 FROM records WHERE project = ? AND kind = 'summary' AND uid = ? AND deleted = 0",
    )
    .get(own, uid);
  return row ? { project: own } : null;
}
