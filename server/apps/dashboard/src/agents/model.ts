// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Agents in the middle of MyPi Cloud (0.39, STEP2B): your experts of all your computers, in one list. Those the server keeps
// come from your own `me:` project; those only on a computer that is on come through the hub (`experts`), each once. Pure,
// tested in tests/dashboard/agents.test.ts; Agents.tsx draws it.
import type { ExpertView } from '../computer/shared-types.js';
import { deviceName } from '../shell.js';
import type { AgentRow } from '../types.js';
import type { Scopes } from '../work/rows.js';

export type AgentState = 'proposed' | 'used' | 'aside';
/** One expert on the page. */
export interface AgentItem {
  /** Its record's uid, or `LINK/ID` for one only on a computer. */
  key: string;
  /** Its record on the server: its person changes it there, with every computer off. */
  uid: string | null;
  /** The computer that has it alone, by its link and name, and its number there: changes go there. */
  on: { link: string; name: string; id: number } | null;
  /** Its project: the server's id when known, so one project is one choice; else what its computer calls it. */
  project: string;
  projectName: string;
  /** The project's key, by which a computer finds its folder; null where only the computer's own id is known. */
  projectKey: string | null;
  /** The computer's own id of the project, for one only on a computer. */
  localScope: string | null;
  name: string;
  /** Its `@name`, or null while MyPi names it again. */
  slug: string | null;
  state: AgentState;
  /** What agents see first: its person's own words, else MyPi's summary. */
  summary: string;
  notes: number;
  sessions: number;
  first: number | null;
  last: number | null;
  reason: string | null;
  /** The computer that made it, as it signed in. */
  madeOn: string | null;
  /** It rests on a note kept to the computer `on`, and stays there. */
  here: boolean;
  /** Its topic is gone from Knowledge on the computer that made it: it can only be set aside. */
  lost: boolean;
}
/** What one computer that is on says of its experts. */
export interface ComputerExperts {
  link: string;
  name: string;
  experts: ExpertView[];
  /** Its own ids of your projects on the server (`computerScopes`). */
  scopes: Scopes;
}

const STATES: readonly AgentState[] = ['proposed', 'used', 'aside'];
const RANK: Record<AgentState, number> = { used: 0, proposed: 1, aside: 2 };
/** The server's projects by their key: `remote` as the projects list says it. */
export type Keys = ReadonlyMap<string, { id: string; name: string }>;

/** One the server keeps. */
export function fromServer(row: AgentRow, keys: Keys): AgentItem {
  const d = row.data;
  const known = keys.get(d.scope);
  const name = d.name ?? d.topicName ?? 'An expert';
  const state = STATES.includes(d.state) ? d.state : 'proposed';
  return {
    key: row.uid,
    uid: row.uid,
    on: null,
    project: known?.id ?? d.scope,
    projectName: known?.name ?? d.scopeName ?? d.scope,
    projectKey: d.scope,
    localScope: null,
    name,
    // A proposal has none until its person takes it into use or names it.
    slug: d.slug ?? null,
    state,
    summary: d.own ?? d.summary ?? '',
    notes: d.size?.notes ?? 0,
    sessions: d.size?.sessions ?? 0,
    first: d.size?.first ?? null,
    last: d.size?.last ?? null,
    reason: d.reason ?? null,
    madeOn: row.computer ? deviceName(row.computer) : null,
    here: false,
    lost: d.lost === true,
  };
}
/** One only on a computer that is on. */
export function fromComputer(
  e: ExpertView,
  c: Pick<ComputerExperts, 'link' | 'name' | 'scopes'>,
): AgentItem {
  const known = c.scopes.get(e.scope);
  return {
    key: `${c.link}/${e.id}`,
    uid: null,
    on: { link: c.link, name: c.name, id: e.id },
    project: known?.id ?? `${c.link}:${e.scope}`,
    projectName: known?.name ?? e.projectName,
    projectKey: null,
    localScope: e.scope,
    name: e.name,
    slug: e.unnamed ? null : e.slug,
    state: e.state,
    summary: e.summary || e.topicSummary || '',
    notes: e.notes,
    sessions: e.sessions,
    first: e.first,
    last: e.last,
    reason: e.reason,
    madeOn: deviceName(c.name),
    here: !!e.here,
    lost: !!e.lost,
  };
}

/**
 * Every expert once. Those the server keeps first; then those of computers that are on and that the server has not: made
 * there (with no uid, or one the server lacks), never one received from another computer. A proposal that waits behind the
 * three shown on its computer is listed too.
 */
export function agentItems(
  server: AgentRow[],
  keys: Keys,
  computers: ComputerExperts[],
): AgentItem[] {
  const items = server.map((row) => fromServer(row, keys));
  const seen = new Set(server.map((row) => row.uid));
  for (const c of computers)
    for (const e of c.experts) {
      if (e.received || (e.uid && seen.has(e.uid))) continue;
      if (e.uid) seen.add(e.uid);
      items.push(fromComputer(e, c));
    }
  return items.sort(
    (a, b) => RANK[a.state] - RANK[b.state] || b.notes - a.notes || a.name.localeCompare(b.name),
  );
}
/** The projects that have experts, by name, for the choice at the top. */
export function projectsOf(items: Pick<AgentItem, 'project' | 'projectName'>[]) {
  const seen = new Map<string, string>();
  for (const i of items) if (!seen.has(i.project)) seen.set(i.project, i.projectName);
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
/** The page's three parts, for the project chosen (all when none). */
export function partsOf(items: AgentItem[], project: string | null) {
  const mine = project ? items.filter((i) => i.project === project) : items;
  return {
    proposed: mine.filter((i) => i.state === 'proposed'),
    used: mine.filter((i) => i.state === 'used'),
    aside: mine.filter((i) => i.state === 'aside'),
  };
}
/** Where it is, beside what it rests on: made on another computer, or only on one. */
export function whereOf(
  item: Pick<AgentItem, 'on' | 'here' | 'madeOn' | 'uid'>,
  several: boolean,
): string | null {
  if (item.on && item.here) return `Only on ${item.on.name}: it rests on a note kept there`;
  if (item.on) return `On ${item.on.name}`;
  return several && item.madeOn ? `Made on ${item.madeOn}` : null;
}
/** What a session started with it is first told: its `@name`, then the person's words. */
export const firstWords = (item: Pick<AgentItem, 'slug'>, words: string) =>
  [item.slug ? `@${item.slug}` : '', words.trim()].filter(Boolean).join(' ');
/**
 * The folder of a project on a computer, from that computer's `sessions/projects`. `ids` are the project's key and the
 * computer's own id for it; `local` gives that id for each folder's key, which is a team address or such an id.
 */
export function folderOf(
  ids: (string | null)[],
  projects: { root: string; key?: string }[],
  local: ReadonlyMap<string, string>,
): string | null {
  const want = new Set(ids.filter((id): id is string => !!id));
  const found = projects.find(
    (p) => !!p.key && (want.has(p.key) || want.has(local.get(p.key) ?? '')),
  );
  return found?.root ?? null;
}
