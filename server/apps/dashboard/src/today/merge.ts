// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Today on the dashboard as one list: the server's items (GET today) and each online computer's
// own (its `today` route, through the relay). Pure; tests/dashboard/today.test.ts covers it.
//
// The rules, in order:
// - A computer's items come first, and an id already seen is left out (the client's `mergeNeeds`),
//   so a team record that two computers hold shows once, with the actions of the first.
// - Ids a computer makes up itself (`question:5`, `review:all`, `watch:w_1`…) get its link inside,
//   so two computers' questions stay two. Its `#/…` addresses become its page in the cloud, and
//   only the actions it offers this browser stay. Its team pages are the dashboard's own (0.29):
//   there, a computer's page only says "Teams are in MyPi Cloud".
// - Dismissals live on each computer. Once a computer answered, the server's copies of team
//   records (held, conflict, comment, hand-off) are left out: that computer's list is the one that
//   knows what was dismissed. With no computer answering, the server's copies show, marked so.
// - Goals on a board (0.36) are the server's: its copy always counts, and a computer's is left out, since it may not
//   have heard yet of what was done here. Only a goal that an agent proposed is on that computer alone.
// - Threads with teammates (0.35) are dismissed on the server, so its copies always count. A computer
//   that lists the same thread wins, since it may have a draft. Of two computers, the one that has it.
import type {
  TodayFeed,
  TodayItem,
  TodayKind,
  TodayProject,
  TodayRunning,
  TodaySince,
} from '../../../../vendor/mypi-client/packages/shared/src/types.js';
import { mergeNeeds } from '../../../../vendor/mypi-client/apps/web/src/today/feed.js';
import {
  runState,
  sessionState,
} from '../../../../vendor/mypi-client/packages/shared/src/words.js';
import type { SessionView } from '../../../../vendor/mypi-protocol/src/sessions.js';
import { computerPage, to } from '../routes.js';

/** What one online computer this browser is paired with said. */
export interface ComputerToday {
  link: string;
  name: string;
  /** Its own Today (0.28 on); null when it has no `today` route. */
  today: TodayFeed | null;
  /** A computer before 0.28: its live sessions (`sessions/list`), for what waits and what runs. */
  sessions?: SessionView[];
  /** Whether it offers this browser a route. An action it does not offer is left out. */
  can: (route: string) => boolean;
}
export interface MergeOptions {
  /** The person's id: a result of theirs on the server is a computer's run too. */
  me: string;
  /** How many computers the person has: with more than one, each item says which. */
  computers: number;
  /** Online computers that did not answer, by name: they count as offline here. */
  silent?: string[];
}
export interface MergedToday {
  feed: TodayFeed;
  /** Where each item's actions go: a computer's link, or null for the server. */
  from: Map<string, string | null>;
  /** The projects something needs the person in, or runs in: by server id and by name. */
  projects: { needs: Set<string>; running: Set<string> };
  /** Runs and sessions at work, for the count beside Work. */
  working: number;
}

/**
 * Kinds a computer names by ids of its own. A watch (0.31) stays on its computer (ADR 0010), and so
 * does evidence (0.33): each computer asks and posts for itself.
 */
const LOCAL = new Set<TodayKind>([
  'question',
  'approval',
  'failed',
  'review',
  'watch',
  'evidence-question',
  'evidence-partial',
  'evidence-ready',
  'evidence-refused',
]);
/** Team records: the server keeps them too, but only a computer knows what was dismissed there. */
const TEAM = new Set<TodayKind>(['held', 'conflict', 'comment', 'handoff']);
/**
 * A computer's `#/…` address, as its page in the cloud. A team's run opens its result here (the
 * server's copy of the item knows it), or else the list of them; the team's pages open Teams.
 */
function onComputer(link: string, href: string, here?: string) {
  if (!href.startsWith('#')) return href;
  if (href.startsWith('#/team/run/')) return here ?? to.board('results');
  // A computer before 0.36 names the team's runs so.
  if (href === '#/work?who=team') return to.board();
  if (/^#\/team(\/|\?|$)/.test(href) || href.startsWith('#/memories/handbook')) return to.teams();
  return computerPage(link, href);
}
/** A goal on the board, as a computer says it: the server says it too. What an agent proposed there is no such goal. */
const onBoard = ({ kind, id }: TodayItem) => kind === 'goal' && !id.startsWith('goal:proposal:');
/** Whether a computer has a draft for the thread of this item: only then may it be dropped there. */
const hasDraft = (item: TodayItem) => item.actions.some((a) => a.route === 'threads/drop');
/** Say where an item is, after its project: "api · Laptop". */
function placed<T extends { project?: TodayProject }>(item: T, where: string | null): T {
  if (!where) return item;
  return {
    ...item,
    project: { ...item.project, name: item.project ? `${item.project.name} · ${where}` : where },
  };
}
const ZERO = { added: 0, changed: 0, forgot: 0, topics: 0 };
/** A computer's runs and findings, with its link in their ids (`#/research/<link>:<task>`). */
const rebase = (link: string, since: TodaySince): TodaySince => ({
  ...since,
  runs: since.runs.map((run) => ({ ...run, id: `${link}:${run.id}` })),
  findings: since.findings.map((f) => ({ ...f, task: `${link}:${f.task}` })),
});
/** A computer before 0.28: what waits and what runs, from its sessions. */
function fromSessions(link: string, sessions: SessionView[]) {
  const live = sessions.filter((s) => s.live);
  const needs = live
    .filter((s) => s.waiting)
    .map(
      (s): TodayItem => ({
        id: `approval:${link}:${s.id}`,
        kind: 'approval',
        ...(s.project && { project: { name: s.project.name } }),
        title: s.waiting!.title || 'A session waits for you.',
        detail: s.waiting!.kind === 'terminal' ? `${s.title} · answer it in its terminal` : s.title,
        at: s.activity,
        href: computerPage(link, `#/sessions/${encodeURIComponent(s.id)}`),
        actions: [],
      }),
    );
  const running = live.slice(0, 8).map(
    (s): TodayRunning => ({
      id: `session:${s.id}`,
      kind: 'session',
      title: s.title,
      ...(s.project && { project: { name: s.project.name } }),
      state: s.state,
      at: s.activity,
      href: computerPage(link, `#/sessions/${encodeURIComponent(s.id)}`),
      ...(s.tool && { tool: s.tool }),
      ...(s.waiting && { waiting: s.waiting }),
    }),
  );
  return { needs, running };
}
const atWork = (r: TodayRunning) =>
  r.kind === 'run'
    ? runState(r.run ?? { state: r.state }).label === 'running'
    : sessionState(r).label !== 'done' && r.state !== 'ended';

export function mergeToday(
  cloud: TodayFeed,
  computers: ComputerToday[],
  options: MergeOptions,
): MergedToday {
  const several = options.computers > 1;
  const answered = computers.some((c) => c.today);
  const projects = { needs: new Set<string>(), running: new Set<string>() };
  const mark = (set: Set<string>, project: TodayProject | undefined, scoped: boolean) => {
    if (!project) return;
    set.add(project.name);
    // A computer's scope is its own; the server's is the project's id here.
    if (scoped && project.scope) set.add(project.scope);
  };
  // The ids each computer gave, before its link went in: the server's copy of one is left out.
  const own = new Set<string>();
  const lists: { link: string; needs: TodayItem[]; running: TodayRunning[] }[] = [];
  const sinces: TodaySince[] = [];
  // The computer that has the draft for a thread, when several list it: it can be sent only there.
  const drafts = new Map<string, string>();
  for (const c of computers)
    for (const item of c.today?.needs ?? [])
      if (hasDraft(item) && !drafts.has(item.id)) drafts.set(item.id, c.link);
  // Where the server opens a team record: a comment on a team's run, at its result here.
  const hrefs = new Map(cloud.needs.map((item) => [item.id, item.href]));
  for (const c of computers) {
    const where = several ? c.name : null;
    if (c.today) {
      for (const item of c.today.needs) own.add(item.id);
      const mine = c.today.needs.filter(
        (item) => !onBoard(item) && (drafts.get(item.id) ?? c.link) === c.link,
      );
      const needs = mine.map((item) => {
        mark(projects.needs, item.project, false);
        // `review:teamwide:<team>:<text>` keeps its whole rest; an id without its kind, all of it.
        const rest = item.id.startsWith(`${item.kind}:`)
          ? item.id.slice(item.kind.length + 1)
          : item.id;
        const id = LOCAL.has(item.kind) ? `${item.kind}:${c.link}:${rest}` : item.id;
        return placed(
          {
            ...item,
            id,
            href: onComputer(c.link, item.href, hrefs.get(item.id)),
            actions: item.actions.filter((action) => c.can(action.route)),
          },
          where,
        );
      });
      const running = c.today.running.map((r) => {
        mark(projects.running, r.project, false);
        return placed({ ...r, href: onComputer(c.link, r.href) }, where);
      });
      lists.push({ link: c.link, needs, running });
      sinces.push(rebase(c.link, c.today.since));
    } else if (c.sessions) {
      const { needs, running } = fromSessions(c.link, c.sessions);
      for (const item of needs) mark(projects.needs, item.project, false);
      for (const r of running) mark(projects.running, r.project, false);
      lists.push({
        link: c.link,
        needs: needs.map((item) => placed(item, where)),
        running: running.map((r) => placed(r, where)),
      });
    }
  }
  // The server's own: without the team records a computer answered for, and without a failed run
  // a computer listed. Marked as the server's when the person has computers.
  const server = cloud.needs.filter(
    (item) => !(answered && TEAM.has(item.kind)) && !(item.kind === 'failed' && own.has(item.id)),
  );
  for (const item of server) mark(projects.needs, item.project, true);
  for (const r of cloud.running) mark(projects.running, r.project, true);
  const fromServer = options.computers > 0 ? 'from the server' : null;
  const from = new Map<string, string | null>();
  for (const list of lists)
    for (const item of list.needs) if (!from.has(item.id)) from.set(item.id, list.link);
  for (const item of server) if (!from.has(item.id)) from.set(item.id, null);
  const needs = mergeNeeds(
    ...lists.map((list) => list.needs),
    server.map((item) => (onBoard(item) ? item : placed(item, fromServer))),
  );
  // Runs at work: a computer's own entry wins over the server's card for the same run.
  const seen = new Set<string>();
  const running: TodayRunning[] = [];
  for (const r of [...lists.flatMap((list) => list.running), ...cloud.running])
    if (!seen.has(r.id)) {
      seen.add(r.id);
      running.push(r);
    }
  // What ended: the computers' runs, then the server's results that no computer listed.
  const listed = new Set(
    computers.flatMap((c) => c.today?.since.runs.map((run) => `${options.me}:${run.id}`) ?? []),
  );
  const results = cloud.since.runs.filter(
    (run) => !listed.has(run.id.slice(run.id.indexOf('/') + 1)),
  );
  const summaries = sinces
    .map((s) => s.summary)
    .filter((s): s is NonNullable<TodaySince['summary']> => !!s)
    .sort((a, b) => b.at - a.at);
  const counted = sinces.filter((s) => s.attempts);
  const memory = { ...ZERO };
  for (const s of [...sinces, cloud.since])
    for (const key of Object.keys(ZERO) as (keyof typeof ZERO)[]) memory[key] += s.memory[key];
  const since: TodaySince = {
    at: cloud.since.at,
    summary: summaries[0] ?? null,
    runs: [...sinces.flatMap((s) => s.runs), ...results].slice(0, 8),
    ...(counted.length
      ? {
          attempts: {
            kept: counted.reduce((n, s) => n + s.attempts!.kept, 0),
            deadEnds: counted.reduce((n, s) => n + s.attempts!.deadEnds, 0),
          },
        }
      : {}),
    findings: sinces.flatMap((s) => s.findings),
    memory,
  };
  const offline = [...(cloud.offline ?? []), ...(options.silent ?? [])];
  return {
    feed: { needs, running, since, start: null, ...(offline.length ? { offline } : {}) },
    from,
    projects,
    working: running.filter(atWork).length,
  };
}
