// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Work on the dashboard (0.29): the client's Work rows, built from what the server keeps (`GET runs`
// or a project's runs) and what each paired computer says (`sessions/list`). The rows, filters and
// words are the client's own (`work/list.ts`). Pure; tests/dashboard/work.test.ts covers it.
import type { SessionView } from '../../../../vendor/mypi-protocol/src/sessions.js';
import { keyKind, RUN_KINDS } from '../../../../vendor/mypi-protocol/src/records.js';
import {
  sessionRow,
  teamRows,
  type TeamWork,
  type WorkRow,
} from '../../../../vendor/mypi-client/apps/web/src/work/list.js';
import { computerPage, to } from '../routes.js';
import type { LiveCard, RunView } from '../types.js';

/** A result as `GET runs` lists it: with its project's name, and whether that is private. */
export type ServerRun = RunView & { projectName: string; personal: boolean };
/** A run at work as `GET runs` lists it: with whose it is, by name. */
export type ServerLive = LiveCard & {
  projectName: string;
  personal: boolean;
  mine: boolean;
  by: string;
};
export interface ServerRuns {
  runs: ServerRun[];
  live: ServerLive[];
}
/**
 * Whose runs the list shows: yours, the runs in your teams' projects (yours among them), or all
 * of them (a project's own list).
 */
export type Whose = 'mine' | 'team' | 'all';

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
/** A count a card keeps as a number and a result as a list (its kept changes). */
const count = (value: unknown) =>
  Array.isArray(value) ? value.length : typeof value === 'number' ? value : 0;
/**
 * Improve, build or investigate, as a result or a card says it (0.29). A run from an older
 * computer does not say, and stays a "Run".
 */
const kindOf = (value: unknown): WorkRow['kind'] =>
  (RUN_KINDS as readonly unknown[]).includes(value) ? (value as WorkRow['kind']) : 'run';

/**
 * The server's runs as Work rows: those at work first, then the results, each once. A result
 * opens its page here. A run at work has no page on the server: `liveHref` gives its computer's
 * page when one of yours lists it, and otherwise the row is not a link.
 */
export function serverRows(
  data: ServerRuns,
  whose: Whose,
  liveHref: (card: ServerLive) => string | undefined = () => undefined,
  now = Date.now(),
): WorkRow[] {
  // Yours: what you ran, wherever it is. Your teams': every run in a project you share.
  const shown = (x: { mine: boolean; personal: boolean }) =>
    whose === 'mine' ? x.mine : whose === 'team' ? !x.personal : true;
  const live = data.live.filter(shown);
  const runs = data.runs.filter(shown);
  const view: TeamWork = {
    live: live.map((c) => ({
      uid: c.uid,
      by: c.mine ? 'You' : c.by,
      project: c.project,
      card: {
        name: text(c.card.name) ?? text(c.card.goal) ?? 'A run',
        state: text(c.card.state) ?? 'running',
        metric: text(c.card.metric),
        baseline: num(c.card.baseline),
        best: num(c.card.best),
        experiments: count(c.card.experiments),
      },
    })),
    runs: runs.map((r) => ({
      uid: r.uid,
      by: r.author.name,
      team: r.project,
      mine: r.mine,
      at: r.updated,
      name: text(r.data.name) ?? text(r.data.goal) ?? 'A run',
      state: text(r.data.state) ?? 'done',
      metric: text(r.data.metric),
      baseline: num(r.data.baseline),
      best: num(r.data.best),
      experiments: count(r.data.experiments),
      ...(text(r.data.agent) && { agent: text(r.data.agent)! }),
      ...(num(r.data.finished) !== null && { finished: num(r.data.finished)! }),
    })),
    projects: [...live, ...runs].map((x) => ({ id: x.project, name: x.projectName })),
  };
  const cards = new Map(live.map((c) => [`team:${c.uid}`, c]));
  const results = new Map(runs.map((r) => [`team:${r.uid}`, r]));
  return teamRows(view, now).map((row) => {
    const card = cards.get(row.id);
    const result = results.get(row.id);
    const project = (card ?? result)!.project;
    const href = card ? liveHref(card) : to.run(project, result!.uid);
    const { href: _client, by, ...rest } = row;
    return {
      ...rest,
      kind: kindOf(card ? card.card.kind : result!.data.kind),
      // Only the team's list says "You": elsewhere a run with no name beside it is yours.
      ...(by && (whose === 'team' || by !== 'You') && { by }),
      ...(href && { href }),
      ...(row.project && { project: { ...row.project, scope: project } }),
    };
  });
}

/** A project of yours on the server, as a computer knows it: its local id, the server's id and name. */
export type Scopes = ReadonlyMap<string, { id: string; name: string }>;
/** A project as a computer's `cloud/status` lists it. `scope`, its id there, from 0.29. */
export interface ComputerProject {
  id: string;
  name: string;
  scope?: string;
}
/**
 * One computer's projects by the id it gives each. A computer from 0.29 says it (`scope` in its
 * `cloud/status`), merged projects included. The ids worked out in the browser (`derived`) are
 * only the fallback: for an older computer, and for projects a computer does not sync.
 */
export function computerScopes(projects: ComputerProject[] | undefined, derived: Scopes): Scopes {
  const said = (projects ?? []).filter((p) => p.scope);
  if (!said.length) return derived;
  // One name for one project: the server's, as the rest of the page says it.
  const names = new Map([...derived.values()].map((p) => [p.id, p.name]));
  return new Map([
    ...derived,
    ...said.map((p) => [p.scope!, { id: p.id, name: names.get(p.id) ?? p.name }] as const),
  ]);
}
/**
 * One computer's sessions as Work rows. Each opens on that computer's page. A session in a project
 * the server knows takes the server's id and name, so one project is one choice in the filter.
 * `where` names the computer when the person has several.
 */
export function computerRows(
  link: string,
  sessions: SessionView[],
  scopes: Scopes,
  where: string | null = null,
): WorkRow[] {
  return sessions.map((s) => {
    const row = sessionRow(s);
    const known = s.scope ? scopes.get(s.scope) : undefined;
    return {
      ...row,
      id: `session:${link}:${s.id}`,
      href: computerPage(link, row.href),
      ...(row.project && {
        project: known ? { ...row.project, name: known.name, scope: known.id } : row.project,
      }),
      ...(where && { progress: [row.progress, `on ${where}`].filter(Boolean).join(' · ') }),
    };
  });
}

const hex = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
/**
 * The id a computer gives a project with this key: the client's `localProjectId`. `git:<hash>` for
 * a git address, `root:<hash>` for a first commit, and the key itself for the rest.
 */
export async function localScope(key: string): Promise<string> {
  const kind = keyKind(key);
  if (kind === 'gitroot') return `root:${(await hex(key)).slice(0, 16)}`;
  if (kind && kind !== 'address') return key;
  return `git:${(await hex(key)).slice(0, 16)}`;
}
/** Your projects on the server by the id a computer gives each. */
export async function scopesOf(
  projects: { id: string; name: string; remote: string }[],
): Promise<Scopes> {
  const pairs = await Promise.all(
    projects.map(async (p) => [await localScope(p.remote), { id: p.id, name: p.name }] as const),
  );
  return new Map(pairs);
}
