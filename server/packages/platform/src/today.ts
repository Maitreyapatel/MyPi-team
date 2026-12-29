// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Today on MyPi Cloud (0.28; ADR 0008 in the client): what the server keeps that needs the person,
// what runs, and what ended since their last visit. The dashboard merges this with each online
// computer's own `today` and shows an item once, by its id. Team records keep the client's ids
// (`held:<uid>`, `conflict:<uid>`, `comment:<uid>`, `handoff:<uid>`), and so do threads (`ask:<thread>`,
// `answer:<thread>`) and the goals of a board (`goal:<what>:<goal>`), so the server's copy and a computer's
// are one item. A run's questions, approvals and notes to review live on the computers.
import { goalNeeds, RUN_KINDS } from '@mypi/protocol';
import { contactsWaiting } from './contacts.js';
import type { Ctx } from './ctx.js';
import { memberProjects, now, ORG, userById, type Db, type Row } from './db.js';
import { ASK, pastFree } from './free-people.js';
import { recordJudge } from './given-out.js';
import { boardOf } from './goals.js';
import { megabytes, roomOf } from './room.js';
import { lastAnswer, openThreads, type ThreadHead } from './thread-store.js';

// The client's Today types (packages/shared/src/types.ts), copied here because the platform imports
// only the protocol. tests/platform/overview.test.ts checks that their fields stay the same.
export type TodayKind =
  | 'question'
  | 'approval'
  | 'handoff'
  | 'held'
  | 'conflict'
  | 'comment'
  | 'failed'
  | 'review'
  // 0.31: a computer's watch that got worse or could not measure. Only a computer sends it.
  | 'watch'
  // 0.33: evidence on pull requests, as a computer says it: the one question for a project, a card
  // the server turned partial, a card ready for the person's yes, a card the server refused.
  | 'evidence-question'
  | 'evidence-partial'
  | 'evidence-ready'
  | 'evidence-refused'
  // 0.35: a teammate's question or request that waits for the person, and an answer they got.
  | 'ask'
  | 'answer'
  // 0.35: a rule that opens more came from another of the person's computers. It is only for the pages at
  // that computer (`here`): no server makes one, and a paired browser gets none.
  | 'opened'
  // 0.36: a goal that is offered to the person, that they are to look at, that is quiet, or that is done. A computer also
  // says so of one that an agent proposed there: no server knows of it.
  | 'goal';
/** A project as Today names it. On the server, `scope` is the project's id here. */
export interface TodayProject {
  name: string;
  scope?: string;
}
/** One thing to do from Today: a dashboard route (`/app/api/…`) and its body. */
export interface TodayAction {
  label: string;
  route: string;
  body: Record<string, unknown>;
  confirm?: string;
  done?: string;
}
export interface TodayItem {
  id: string;
  kind: TodayKind;
  project?: TodayProject;
  title: string;
  detail?: string;
  at: number;
  /** The dashboard page that has it (`#/…`). */
  href: string;
  actions: TodayAction[];
  /** 0.33, from a computer: a command to run there, shown to copy, and where. */
  command?: { line: string; where?: string };
  /** 0.33, from a computer: where its actions are taken when a page may take none of them. */
  atComputer?: string;
  /** 0.35: only for the pages at the computer itself. Never from a server. */
  here?: boolean;
  /** 0.36: words to change before they go, of a goal that an agent proposed on a computer. Never from a server. */
  words?: string;
}
/** A run as Today draws it (the client's `HomeRun`), from a live card or a synced result. */
export interface HomeRun {
  id: string;
  name: string;
  kind: 'optimize' | 'build' | 'explore';
  state: string;
  metricName: string | null;
  direction: 'minimize' | 'maximize' | null;
  baseline: number | null;
  best: number | null;
  experiments: number;
  kept: number;
  maxExperiments: number | null;
  openQuestions: number;
  verdict: string | null;
  focus: string | null;
  spark: number[];
  /**
   * The client's: a run paused by its provider's limit goes on by itself then (0.32). The server
   * never sets it; a synced run record does not say when its computer resumes it.
   */
  resumeAt?: number | null;
}
export interface TodayRunning {
  id: string;
  kind: 'run' | 'session';
  title: string;
  project?: TodayProject;
  state: string;
  at: number;
  href: string;
  run?: HomeRun;
  tool?: string;
  waiting?: { kind: string; title: string };
}
export interface TodaySince {
  at: number;
  summary: { text: string; at: number } | null;
  runs: HomeRun[];
  attempts?: { kept: number; deadEnds: number };
  findings: { task: string; name: string; text: string; created: number }[];
  memory: { added: number; changed: number; forgot: number; topics: number };
}
export interface TodayFeed {
  needs: TodayItem[];
  running: TodayRunning[];
  since: TodaySince;
  /**
   * Always null here: the dashboard words Get started from `GET setup` and the client's own steps,
   * which the platform does not import.
   */
  start: null;
  /** The person's computers that are offline, by name. */
  offline?: string[];
}
/** A change in one of the person's projects, from the activity log. */
export interface Activity {
  at: number;
  action: string;
  project: string;
  projectName: string;
  actor: string | null;
}
/** What `GET today` answers: Today, and what changed in the person's projects since then. */
export interface CloudToday extends TodayFeed {
  recent: Activity[];
}

const DAY = 86_400_000;
const data = (row: Row, field = 'data') =>
  JSON.parse(String(row[field] ?? '{}')) as Record<string, unknown>;
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
const seg = encodeURIComponent;
const text = (value: unknown) => (typeof value === 'string' ? value : null);
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
/** A count a record keeps as a number or as the list itself. */
const count = (value: unknown) => (Array.isArray(value) ? value.length : (num(value) ?? 0));

/** Since when: the last visit, or a day ago when that was later; never more than 30 days back. */
export function todaySince(lastVisit: number, at = now()): number {
  if (!Number.isFinite(lastVisit) || lastVisit <= 0) return at - DAY;
  return Math.max(at - 30 * DAY, Math.min(lastVisit, at - DAY));
}
/** A computer as people call it: its sign-in label without "(mypi)", and its memory if not the usual one. */
const computerName = (computer: string, memory: string) => {
  const name = computer.replace(/\s*\(mypi\)$/, '') || 'A computer';
  return memory && memory !== 'Personal' ? `${name} · ${memory}` : name;
};
/** A run, in the words Today uses, from a live card or a synced result. */
export function homeRun(id: string, run: Record<string, unknown>): HomeRun {
  const direction =
    run.direction === 'minimize' || run.direction === 'maximize' ? run.direction : null;
  return {
    id,
    name: text(run.name) ?? text(run.goal) ?? 'A run',
    // Its kind, as a card or a result from 0.29 says it. A computer before that does not say: a
    // run with a metric improves a number.
    kind: RUN_KINDS.find((kind) => kind === run.kind) ?? (run.metric ? 'optimize' : 'build'),
    state: text(run.state) ?? 'running',
    metricName: text(run.metric),
    direction,
    baseline: num(run.baseline),
    best: num(run.best),
    experiments: count(run.experiments),
    kept: count(run.kept),
    maxExperiments: null,
    openQuestions: 0,
    verdict: text(run.verdict),
    focus: null,
    spark: [],
  };
}
/** A run's task id from its record or card uid (`<author>:<task>`). */
const taskOf = (uid: string, author: string) =>
  uid.startsWith(`${author}:`) ? uid.slice(author.length + 1) : uid;

/** What Today shows of an answer, at most. */
const SHOWN = 600;
/** News of a thread other than an answer, in the client's words (`threadWords` in its words.ts). */
const threadNews = ({ state, ownerName }: ThreadHead) =>
  state === 'proposed'
    ? `${ownerName}'s MyPi opened a pull request for you.`
    : state === 'declined'
      ? `${ownerName} said: not now.`
      : 'The work did not pass its check.';
/**
 * Threads with teammates (0.35): a question or request that waits for the person, and an answer they
 * have not seen, on whichever computer or page. The words are a computer's own for a thread without
 * a draft. They are the same when there is one: only that computer knows, and its item says so.
 */
function threadItems(db: Db, me: string): TodayItem[] {
  return openThreads(db, me)
    .filter((t) => t.needsYou || t.unread)
    .map((t): TodayItem => {
      const about = t.place && { project: { name: t.place.name, scope: t.place.id } };
      const where = { ...about, at: t.updated, href: `#/threads/${seg(t.id)}` };
      if (t.needsYou)
        return {
          id: `ask:${t.id}`,
          kind: 'ask',
          title: `${t.askerName} ${t.kind === 'work' ? 'requests work' : 'asks'}: ${t.title}`,
          detail: 'Open it to answer in your own words.',
          actions: [],
          ...where,
        };
      const last = lastAnswer(db, t);
      const answer = t.state === 'answered' ? (last?.text ?? '') : null;
      const line = answer?.replace(/\s+/g, ' ').trim();
      // Whose word it is: their MyPi's, or their own (0.35.1). News of your request names it as yours.
      const by = answer === null ? null : last?.byMyPi ? `${t.ownerName}'s MyPi` : t.ownerName;
      const reason = t.state === 'declined' && last && !last.byMyPi ? ` “${last.text}”` : '';
      return {
        id: `answer:${t.id}`,
        kind: 'answer',
        title: by ? `${by} answered: ${t.title}` : `You asked ${t.ownerName}: ${t.title}`,
        detail:
          line === undefined
            ? `${threadNews(t)}${reason.replace(/\s+/g, ' ')}`.slice(0, SHOWN)
            : line.length > SHOWN
              ? `${line.slice(0, SHOWN - 1)}…`
              : line,
        actions: [
          {
            label: 'Dismiss',
            route: `threads/${seg(t.id)}/seen`,
            body: { seq: t.seq },
            done: 'Dismissed.',
          },
        ],
        ...where,
      };
    });
}
/** A team's board (0.36, STEP4): the goals that need the person. What they say is the protocol's, as on a computer. */
function goalItems(ctx: Ctx, me: string): TodayItem[] {
  const board = boardOf(ctx, me);
  const names = new Map(board.places.map(({ id, name }) => [id, name]));
  return goalNeeds(board).map(
    ({ id, title, detail, at, goal, acts }): TodayItem => ({
      id,
      kind: 'goal',
      project: { name: names.get(goal.project) ?? 'A project', scope: goal.project },
      title,
      detail,
      at,
      href: `#/board/${seg(goal.id)}`,
      actions: acts.map(({ act, saw, ...action }) => ({
        ...action,
        ...(act === 'seen'
          ? { route: `goals/${seg(goal.id)}/follow`, body: { on: false } }
          : { route: `goals/${seg(goal.id)}/act`, body: { act, ...(saw ? { saw } : {}) } }),
      })),
    }),
  );
}
/**
 * Requests through Reach out that wait for an answer (0.35.1), as one item, for an operator. It says how
 * many, and nothing of what is in them: the Operator page has that. Its kind is one the client
 * knows, since both sides hold the same list of them.
 */
function contactItem(ctx: Ctx, me: string): TodayItem[] {
  if (ctx.mode !== 'cloud' || !userById(ctx.db, me)?.operator) return [];
  const { n, newest } = contactsWaiting(ctx.db);
  if (!n) return [];
  return [
    {
      id: 'contacts',
      kind: 'review',
      title: n === 1 ? 'One request waits for an answer' : `${n} requests wait for an answer`,
      detail: 'Someone wrote through Reach out. The Operator page has it, ready to answer.',
      at: newest,
      href: '#/operator',
      actions: [],
    },
  ];
}
/**
 * An account that is nearly full (0.35.1). A computer keeps what does not fit and says that it waits, not
 * why: the reason is here.
 */
function roomItem(ctx: Ctx, me: string): TodayItem[] {
  const user = userById(ctx.db, me);
  const room = user && roomOf(ctx, user, false);
  if (!room || room.used < room.most * 0.95) return [];
  return [
    {
      id: 'room',
      kind: 'review',
      title: room.used < room.most * 0.99 ? 'Your account is almost full' : 'Your account is full',
      detail: `It holds ${megabytes(room.used)} of ${megabytes(room.most)}. What does not fit waits on your computers. Delete notes or results you no longer need, or reach out to us.`,
      at: now(),
      href: '#/account/data',
      actions: [],
    },
  ];
}

/**
 * More people than a server of one's own is free for (0.35.5), for the organization's owners. MyPi Cloud has
 * limits of its own.
 */
function peopleItem(ctx: Ctx, me: string): TodayItem[] {
  if (ctx.mode !== 'team') return [];
  const owner = ctx.db
    .prepare("SELECT 1 FROM team_members WHERE team = ? AND user = ? AND role = 'owner'")
    .get(ORG, me);
  const line = owner ? pastFree(ctx.db) : null;
  return line ? [{ id: 'people', kind: 'review', ...line, at: now(), href: ASK, actions: [] }] : [];
}

/**
 * Today from what the server keeps, for one person and the projects they are in. A result that
 * ended has the id `<project>/<record uid>`, its place on this server.
 */
export function todayFeed(ctx: Ctx, me: string, lastVisit: number): CloudToday {
  const since = todaySince(lastVisit);
  const offline = ctx.remote
    ? ctx.links
        .views(me)
        .filter((v) => !v.online && v.mode !== 'off')
        .map((v) => computerName(v.computer, v.memory))
    : [];
  const projects = memberProjects(ctx.db, me);
  const empty = {
    at: since,
    summary: null,
    findings: [],
    memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
  };
  // Threads are between people of a team: someone in no project has them too.
  const needs = [
    ...contactItem(ctx, me),
    ...peopleItem(ctx, me),
    ...roomItem(ctx, me),
    ...threadItems(ctx.db, me),
    ...goalItems(ctx, me),
  ];
  if (!projects.length)
    return {
      needs: needs.sort((a, b) => b.at - a.at),
      running: [],
      since: { ...empty, runs: [] },
      start: null,
      offline,
      recent: [],
    };
  // Each online computer counts its new notes. A team's own server asks none, so it counts the projects' (0.35.5).
  const added = ctx.remote
    ? 0
    : Number(
        (
          ctx.db
            .prepare(
              `SELECT COUNT(*) AS n FROM records WHERE kind = 'note' AND deleted = 0 AND created > ?
                 AND project IN (${marks(projects.length)})`,
            )
            .get(since, ...projects) as Row
        ).n,
      );
  const names = new Map(
    (
      ctx.db
        .prepare(`SELECT id, name FROM projects WHERE id IN (${marks(projects.length)})`)
        .all(...projects) as Row[]
    ).map((r) => [String(r.id), String(r.name)]),
  );
  const where = (project: string): TodayProject => ({
    name: names.get(project) ?? 'A project',
    scope: project,
  });
  const people = ctx.db.prepare('SELECT name FROM users WHERE id = ?');
  const nameOf = (id: unknown) =>
    String((people.get(String(id)) as Row | undefined)?.name ?? 'A teammate');
  const records = (sql: string, ...args: (string | number)[]) =>
    ctx.db
      .prepare(
        `SELECT r.*, u.name AS author_name FROM records r LEFT JOIN users u ON u.id = r.author
         WHERE r.project IN (${marks(projects.length)}) AND r.deleted = 0 AND ${sql}`,
      )
      .all(...projects, ...args) as Row[];

  // A teammate's note learned from a run or the web waits for an OK (never your own).
  for (const r of records(
    `r.kind = 'note' AND json_extract(r.data, '$.status') IN ('active', 'pinned')
     AND json_extract(r.data, '$.held') = 1 AND r.author != ? ORDER BY r.updated DESC LIMIT 50`,
    me,
  )) {
    const project = String(r.project);
    const uid = String(r.uid);
    needs.push({
      id: `held:${uid}`,
      kind: 'held',
      project: where(project),
      title: String(data(r).text ?? ''),
      detail: `From ${String(r.author_name ?? 'a teammate')}, learned from a run or the web. It waits for a teammate's OK.`,
      at: Number(r.updated),
      href: `#/p/${seg(project)}/knowledge?status=held`,
      actions: [
        {
          label: 'OK it',
          route: `projects/${seg(project)}/notes/${seg(uid)}`,
          body: { action: 'ok' },
          confirm: 'Recall this note for everyone in the team?',
          done: 'Recalled for everyone now.',
        },
      ],
    });
  }
  // A note changed in two places at once: its author decides a text, anyone a replacement.
  const noteText = ctx.db.prepare(
    "SELECT data FROM records WHERE project = ? AND kind = 'note' AND uid = ? AND deleted = 0",
  );
  const textOf = (project: string, uid: unknown) => {
    const row = noteText.get(project, String(uid ?? '')) as Row | undefined;
    return row ? text(data(row).text) : null;
  };
  for (const r of records(
    `r.kind = 'note' AND json_extract(r.data, '$.conflict') IS NOT NULL ORDER BY r.updated DESC LIMIT 50`,
  )) {
    const note = data(r);
    const conflict = note.conflict as { field?: string; value?: unknown; by?: unknown };
    if (conflict.field === 'text' && String(r.author) !== me) continue;
    const project = String(r.project);
    const byText = conflict.field === 'text';
    const other = byText ? text(conflict.value) : textOf(project, conflict.value);
    const current = byText ? text(note.text) : textOf(project, note.supersededBy);
    needs.push({
      id: `conflict:${String(r.uid)}`,
      kind: 'conflict',
      project: where(project),
      title: current ?? 'A note changed in two places at once.',
      detail: `${nameOf(conflict.by)} changed it at the same time${other ? `: ${other}` : '.'}`,
      at: Number(r.updated),
      href: `#/p/${seg(project)}/knowledge`,
      actions: [],
    });
  }
  // Comments and suggestions on your notes and runs, from others, in the last two weeks.
  const judge = recordJudge(ctx.db);
  for (const r of ctx.db
    .prepare(
      `SELECT c.project, c.uid, c.data, c.created, u.name AS author_name, t.kind AS on_kind,
         t.uid AS on_uid, t.data AS on_data
       FROM records c
       JOIN records t ON t.project = c.project AND t.deleted = 0
         AND json_extract(c.data, '$.on') = t.kind || ':' || t.uid
       LEFT JOIN users u ON u.id = c.author
       WHERE c.project IN (${marks(projects.length)}) AND c.kind = 'comment' AND c.deleted = 0
         AND c.author != ? AND t.author = ? AND c.created > ?
       ORDER BY c.created DESC LIMIT 50`,
    )
    .all(...projects, me, me, now() - 14 * DAY) as Row[]) {
    const project = String(r.project);
    const comment = judge({ kind: 'comment', project, data: data(r) });
    const by = String(r.author_name ?? 'A teammate');
    const onNote = r.on_kind === 'note';
    needs.push({
      id: `comment:${String(r.uid)}`,
      kind: 'comment',
      project: where(project),
      title: String(comment.text ?? ''),
      detail: onNote
        ? `${by} ${comment.suggestion ? 'suggests a change to' : 'on'} your note: ${String(data(r, 'on_data').text ?? '')}`
        : `${by} on your run`,
      at: Number(r.created),
      href: onNote
        ? `#/p/${seg(project)}/knowledge`
        : `#/p/${seg(project)}/research/${seg(String(r.on_uid))}`,
      actions: [],
    });
  }
  // Work handed to you, or to everyone in a project of yours, in the last 30 days.
  for (const r of records(
    `r.kind = 'handoff' AND r.author != ? AND r.created > ? ORDER BY r.created DESC LIMIT 50`,
    me,
    now() - 30 * DAY,
  )) {
    const handoff = data(r);
    const to = handoff.to ?? null;
    if (to !== null && to !== me) continue;
    const next = text(handoff.nextStep);
    const project = String(r.project);
    needs.push({
      id: `handoff:${String(r.uid)}`,
      kind: 'handoff',
      project: where(project),
      title: text(handoff.goal) ?? String(handoff.done ?? ''),
      detail: `From ${String(r.author_name ?? 'A teammate')}${to ? '' : ' to the team'}${next ? `. Next: ${next}` : ''}`,
      at: Number(r.created),
      href: `#/p/${seg(project)}`,
      actions: [],
    });
  }
  // Results that synced since then: your runs that failed need you; the others ended.
  const finished = "coalesce(json_extract(r.data, '$.finished'), r.updated)";
  for (const r of records(
    `r.kind = 'run' AND r.author = ? AND json_extract(r.data, '$.state') = 'failed'
     AND ${finished} >= ? ORDER BY ${finished} DESC LIMIT 20`,
    me,
    since,
  )) {
    const run = data(r);
    const project = String(r.project);
    needs.push({
      id: `failed:${taskOf(String(r.uid), me)}`,
      kind: 'failed',
      project: where(project),
      title: text(run.name) ?? text(run.goal) ?? 'A run',
      detail: 'It stopped with an error.',
      at: num(run.finished) ?? Number(r.updated),
      href: `#/p/${seg(project)}/research/${seg(String(r.uid))}`,
      actions: [],
    });
  }
  const ended = records(
    `r.kind = 'run' AND json_extract(r.data, '$.state') IN ('done', 'stopped')
     AND ${finished} >= ? ORDER BY ${finished} DESC LIMIT 8`,
    since,
  ).map((r) => homeRun(`${String(r.project)}/${String(r.uid)}`, data(r)));
  // Runs at work now: your own as `run:<task>` (a computer lists them so), a teammate's apart.
  const running = ctx.live
    .list(me)
    .sort((a, b) => b.at - a.at)
    .map((card): TodayRunning => {
      const run = card.card as Record<string, unknown>;
      const project = String(card.project);
      return {
        id: `run:${card.author === me ? taskOf(card.uid, me) : card.uid}`,
        kind: 'run',
        title: text(run.name) ?? text(run.goal) ?? 'A run',
        project: where(project),
        state: text(run.state) ?? 'running',
        at: card.at,
        href: `#/p/${seg(project)}/work?kind=runs`,
        run: homeRun(card.uid, run),
      };
    });
  // What changed in your projects since then, newest first. Votes are left out, and so is your own
  // project (notes about you and session summaries): Since yesterday counts those.
  const recent = (
    ctx.db
      .prepare(
        `SELECT a.at, a.action, a.project, u.name AS actor FROM audit a
         JOIN projects p ON p.id = a.project LEFT JOIN users u ON u.id = a.actor
         WHERE a.project IN (${marks(projects.length)}) AND p.remote != 'me:'
           AND NOT (a.action = 'project.create' AND p.remote LIKE 'handbook:%')
           AND a.action NOT LIKE 'vote.%' AND a.at >= ?
         ORDER BY a.seq DESC LIMIT 15`,
      )
      .all(...projects, since) as Row[]
  ).map(
    (r): Activity => ({
      at: Number(r.at),
      action: String(r.action),
      project: String(r.project),
      projectName: names.get(String(r.project)) ?? '',
      actor: r.actor ? String(r.actor) : null,
    }),
  );
  return {
    needs: needs.sort((a, b) => b.at - a.at),
    running,
    since: { ...empty, memory: { ...empty.memory, added }, runs: ended },
    start: null,
    offline,
    recent,
  };
}
