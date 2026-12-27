// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Words and small decisions the screens share. Pure functions, tested in tests/dashboard.
import { fmt } from '../../../vendor/mypi-client/apps/web/src/util.js';
import { keyKind } from '../../../vendor/mypi-protocol/src/records.js';
import type { NoteView, RunData } from './types.js';

/**
 * Who did a run's experiments, or ran a session (0.23): `claude-code/opus` → `Claude Code · opus`,
 * `codex/default` → `Codex`; a Pi model as it is. Null: not said (runs from before 0.23).
 */
export function agentLabel(ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref) return null;
  const [who, ...rest] = ref.split('/');
  const model = rest.join('/');
  const name =
    who === 'claude-code' ? 'Claude Code' : who === 'codex' ? 'Codex' : who === 'pi' ? 'Pi' : null;
  if (!name) return ref;
  return model && model !== 'default' ? `${name} · ${model}` : name;
}
/** The agent of a session id or summary's session (`claude:…`, `codex:…`; else Pi). */
export const sessionAgent = (session: unknown) =>
  typeof session === 'string' && session.startsWith('claude:')
    ? 'Claude Code'
    : typeof session === 'string' && session.startsWith('codex:')
      ? 'Codex'
      : null;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/**
 * A computer as the dashboard names it: its sign-in label without "(mypi)" and ".local". A change
 * made in the browser was made on the dashboard.
 */
export const deviceLabel = (label: string) =>
  label === 'web'
    ? 'the dashboard'
    : label === 'github'
      ? 'a GitHub review'
      : label.replace(/\s*\(mypi\)$/, '').replace(/\.local$/, '') || 'a computer';
/** Items grouped by the day they happened, newest first ("Today", "Yesterday", then dates). */
export function byDay<T extends { at: number }>(items: T[], now = Date.now()) {
  const start = (at: number) => {
    const d = new Date(at);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const today = start(now);
  const label = (at: number) => {
    const s = start(at);
    if (s === today) return 'Today';
    if (s === today - 86_400_000) return 'Yesterday';
    const d = new Date(at);
    const year = d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric';
    return d.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year,
    });
  };
  const groups: { day: string; items: T[] }[] = [];
  for (const item of [...items].sort((a, b) => b.at - a.at)) {
    const day = label(item.at);
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

const KEY_WORDS = {
  gitroot: 'git, no remote',
  folder: 'folder',
  home: 'home folder',
  legacy: 'from an earlier MyPi',
  me: 'about you',
  handbook: 'team handbook',
} as const;
/**
 * Where a project comes from, for its card and page: a git address as it is, other keys (0.20)
 * in words. A key this dashboard does not know shows as it is.
 */
export function projectSource(remote: string): string {
  const kind = keyKind(remote);
  return kind && kind !== 'address' ? KEY_WORDS[kind] : remote;
}
/** Moving a project into a team is for a computer (0.34.2). The server's route says the same words. */
export const MOVE_WHY =
  'You may keep some of this project’s notes to yourself, and only your computers know which.';
export const MOVE_WHERE = 'In the project’s folder on one of them';
export const moveCommand = (slug: string) => `mypi team share --team ${slug}`;
/**
 * What the dashboard offers for a project, by its key. Your own project and handbooks stay where
 * they are; home and unsorted notes stay in your private workspace (the server refuses the rest).
 */
export function projectKeyAllows(remote: string) {
  const kind = keyKind(remote);
  const fixed = kind === 'me' || kind === 'handbook';
  return {
    move: !fixed && kind !== 'home' && kind !== 'legacy',
    stop: !fixed,
    // A new note in your own project needs a scope, which this dashboard does not write.
    add: kind !== 'me',
  };
}
/**
 * Whether a note in your own project is about you, not one kept from a project. The server's
 * `scope` says so; without it, a kept note's id ends in `.me` (see keptUid in the protocol).
 */
export const aboutYou = (note: Pick<NoteView, 'uid' | 'scope'>) =>
  typeof note.scope === 'string' ? note.scope === '' : !note.uid.endsWith('.me');
/** "an owner", "an admin", "a member". */
export const roleName = (role: string) => (/^[aeiou]/.test(role) ? `an ${role}` : `a ${role}`);

/**
 * Who can see a project (or, with `what: 'team'`, what is in a workspace; `'handbook'`, a team's
 * handbook), in one plain sentence. In an invite-only team (`open: false`) being in the team does
 * not show you a project, and the handbook goes to its owners, admins and people in its projects.
 */
export const visibility = (
  team: { name: string; personal: boolean; open?: boolean | undefined },
  what: 'project' | 'team' | 'handbook' = 'project',
) =>
  team.personal
    ? 'Only you can see this.'
    : team.open === false
      ? what === 'team'
        ? `People in ${team.name} see the projects they were invited to.`
        : what === 'handbook'
          ? `Owners, admins and people in any ${team.name} project can see this.`
          : 'Only people invited to this project can see this.'
      : `Everyone in ${team.name} can see this.`;

/**
 * The two lines that set up a computer: install MyPi, then sign it in. The install line is null
 * when the server names no installer, or names one that is not a plain https address: people paste
 * this into a terminal, so nothing else is ever shown.
 */
export function setupCommands(server: {
  mode: 'cloud' | 'team';
  url: string;
  install?: string | null | undefined;
}) {
  const plain = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(\/[A-Za-z0-9._-]+)*$/;
  return {
    install:
      server.install && plain.test(server.install) ? `curl -fsSL ${server.install} | sh` : null,
    signIn: `${server.mode === 'cloud' ? 'mypi login' : 'mypi team login'} ${server.url}`,
  };
}

export type NoteActionKey =
  | 'ok'
  | 'keep'
  | 'pin'
  | 'unpin'
  | 'retire'
  | 'restore'
  | 'edit'
  | 'correct'
  | 'delete';
/**
 * What one person may do with one note. The server decides in the end; this keeps buttons that
 * would be refused off the screen. `owner`: a project owner. `personal`: a private workspace.
 */
export function noteActions(
  note: Pick<NoteView, 'status' | 'held' | 'mine' | 'conflict'>,
  who: { owner: boolean; personal: boolean },
): NoteActionKey[] {
  const out: NoteActionKey[] = [];
  const live = note.status === 'active' || note.status === 'pinned';
  // A teammate OKs a held note; its author cannot (a private workspace has no teammates).
  if (note.held && (!note.mine || who.personal)) out.push('ok');
  if (note.conflict) out.push('keep');
  if (note.status === 'active') out.push('pin');
  if (note.status === 'pinned') out.push('unpin');
  if (live) out.push(note.mine ? 'edit' : 'correct', 'retire');
  else out.push('restore');
  if (note.mine || who.owner) out.push('delete');
  return out;
}
/** Whether a note belongs in a list filtered the way the server filters (`status=` on notes). */
export function matchesFilter(
  note: Pick<NoteView, 'status' | 'held'>,
  filter: 'active' | 'held' | 'retired' | 'all',
): boolean {
  if (filter === 'all') return true;
  if (filter === 'held') return note.held;
  const live = note.status === 'active' || note.status === 'pinned';
  return filter === 'active' ? live : !live;
}
export interface Badge {
  key: string;
  label: string;
  /** A class the theme colours (see components.css). */
  tone: string;
}
/**
 * A note's kind as the screen names it (0.34, STEP2 R1): a convention in a team's project or
 * handbook is a "team rule". The type keeps its name.
 */
export const noteLabel = (type: string, team: boolean) =>
  type === 'convention' && team ? 'team rule' : type;
/** The patterns someone typed for where a note applies, with commas or new lines between them. */
export const parsePaths = (text: string) =>
  text
    .split(/[,\n]/)
    .map((pattern) => pattern.trim())
    .filter(Boolean);
/** A note's patterns as one line to edit; empty for everywhere. */
export const pathsText = (paths?: readonly string[] | null) => (paths ?? []).join(', ');
/** Whether the typed patterns differ from the note's. */
export const pathsChanged = (paths: readonly string[] | null | undefined, typed: string) =>
  pathsText(parsePaths(typed)) !== pathsText(paths);
/**
 * Whether a note offers a field for where it applies: a convention, or a note that names places
 * already. Not in your own project (notes about you, and kept notes).
 */
export const takesPaths = (note: Pick<NoteView, 'type' | 'paths' | 'scope'>) =>
  note.scope === undefined && (note.type === 'convention' || !!note.paths?.length);
/** The small labels on a note, most important first. */
export function noteBadges(
  note: Pick<NoteView, 'status' | 'held' | 'conflict' | 'source'>,
): Badge[] {
  const out: Badge[] = [];
  if (note.held) out.push({ key: 'held', label: "waiting for a teammate's OK", tone: 'warn' });
  if (note.conflict) out.push({ key: 'conflict', label: 'two versions', tone: 'failed' });
  if (note.status === 'pinned') out.push({ key: 'pinned', label: 'pinned', tone: 'pinned' });
  if (note.status === 'retired') out.push({ key: 'retired', label: 'retired', tone: '' });
  if (note.status === 'superseded') out.push({ key: 'replaced', label: 'replaced', tone: '' });
  if (note.source === 'research') out.push({ key: 'source', label: 'from a run', tone: 'via' });
  if (note.source === 'web') out.push({ key: 'source', label: 'from the web', tone: 'via' });
  return out;
}

const ACTIVITY: Record<string, string> = {
  'note.create': 'added a note',
  'note.update': 'changed a note',
  'note.delete': 'deleted a note',
  'note.restore': 'brought back a note',
  'run.create': 'shared a run result',
  'run.update': 'updated a run result',
  'run.delete': 'deleted a run result',
  'run.restore': 'brought back a run result',
  'comment.create': 'wrote a comment',
  'comment.update': 'changed a comment',
  'comment.delete': 'deleted a comment',
  'comment.restore': 'brought back a comment',
  'handoff.create': 'handed off work',
  'handoff.update': 'changed a hand-off',
  'handoff.delete': 'took back a hand-off',
  // Your MyPi's page and rules (0.35), in your own project: only you see these.
  'agent.create': 'added a MyPi setting',
  'agent.update': 'changed a MyPi setting',
  'agent.delete': 'took back a MyPi setting',
  'agent.restore': 'brought back a MyPi setting',
  'project.create': 'started syncing this project',
  'project.move': 'moved this project to a team',
  'member.join': 'joined the project',
  'member.leave': 'left the project',
  'member.remove': 'removed someone from the project',
  'member.role': "changed someone's role",
  'invite.join': 'made an invite link',
  'invite.cancel': 'cancelled an invite link',
};
/** What an activity row says happened, for example "added a note" (or "added 3 notes"). */
export const activityText = (action: string, times = 1) => {
  const text = ACTIVITY[action] ?? action.replace(/[._]+/g, ' ').trim();
  if (times === 1) return text;
  const one = / a (.+)$/.exec(text);
  return one ? `${text.slice(0, one.index)} ${times} ${one[1]}s` : `${text} (${times} times)`;
};
/** Activity with the same person doing the same thing in a row, as one line with a count. */
export function groupActivity<T extends { actor: string | null; action: string; project?: string }>(
  rows: T[],
): (T & { times: number })[] {
  const out: (T & { times: number })[] = [];
  for (const row of rows) {
    const last = out.at(-1);
    if (
      last &&
      last.actor === row.actor &&
      last.action === row.action &&
      last.project === row.project
    )
      last.times++;
    else out.push({ ...row, times: 1 });
  }
  return out;
}

/** One row of a list in a run result (a string, a number or a small table row) as text. */
export function rowText(item: unknown): string {
  if (item === null || item === undefined) return '';
  if (typeof item !== 'object') return String(item);
  const row = item as Record<string, unknown>;
  if (typeof row.text === 'string') return row.text;
  return Object.entries(row)
    .filter(([, value]) => value !== null && value !== '')
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(', ');
}
/** A list field of a run result as lines of text; anything that is not a list is empty. */
export const rows = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(rowText).filter(Boolean) : [];
/** How many there are, when a field is a number or a list (experiments, kept). */
export const howMany = (value: unknown): number | null =>
  typeof value === 'number' ? value : Array.isArray(value) ? value.length : null;

/** The playbook's sections as the client's run page names and orders them. */
const SECTIONS: Record<string, string> = {
  avoid: 'Do not try',
  worked: 'What worked',
  failed: 'What did not work',
  env: 'Environment',
  note: 'Notes',
};
/** A playbook grouped by section, in the client's order, then any other section. */
export function playbookSections(value: unknown): { title: string; items: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const item of Array.isArray(value) ? value : []) {
    const text = rowText(item);
    const section =
      item && typeof item === 'object' ? String((item as { section?: unknown }).section ?? '') : '';
    if (text) groups.set(section, [...(groups.get(section) ?? []), text]);
  }
  const order = [...Object.keys(SECTIONS), ...[...groups.keys()].filter((k) => !SECTIONS[k])];
  return order
    .filter((key) => groups.has(key))
    .map((key) => ({
      title: SECTIONS[key] ?? (key ? key[0]!.toUpperCase() + key.slice(1) : 'Other'),
      items: groups.get(key)!,
    }));
}
/** A run's check, in the client's words ("How sure"); a word it does not know stays as it is. */
export const VERDICT: Record<string, string> = {
  confirmed: 'Confirmed',
  'not confirmed': 'Not confirmed',
  worse: 'Worse than baseline',
  skipped: 'Not checked',
  incomplete: 'Incomplete',
};
/** One figure at the top of a result, as the client's run page has them. */
export interface Tile {
  label: string;
  value: string;
  detail: string;
}
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
/**
 * A result's figures, as the top of the client's run page: where it started, the best it kept,
 * and how much it tried. A result that measured nothing has only its attempts.
 */
export function resultTiles(data: RunData): Tile[] {
  const baseline = num(data.baseline);
  const best = num(data.best);
  const kept = howMany(data.kept) ?? 0;
  const tried = howMany(data.experiments);
  const percent =
    baseline !== null && best !== null && baseline !== 0
      ? ((best - baseline) / Math.abs(baseline)) * 100
      : null;
  const tiles: Tile[] =
    baseline === null && best === null
      ? []
      : [
          {
            label: 'Started at',
            value: fmt(baseline),
            detail: baseline === null ? 'not measured' : (data.metric ?? 'the baseline'),
          },
          {
            label: 'Best kept',
            value: kept && best !== null ? fmt(best) : '—',
            detail:
              kept && best !== null
                ? percent === null
                  ? 'the best it kept'
                  : `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`
                : 'nothing kept',
          },
        ];
  if (tried !== null)
    tiles.push({ label: 'Attempts', value: String(tried), detail: `${kept} kept` });
  return tiles;
}
/**
 * A report as this dashboard can show it. `[m:12]` points at a note by its number on the author's
 * computer; there is no such page here, so it becomes plain text.
 */
export const reportText = (text: string) => text.replace(/\[m:(\d+)\]/g, '(note $1)');

/** "in 6 days", "in 3 hours", "soon" or "expired": how long something still lasts. */
export function until(at: number, now = Date.now()): string {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return 'expired';
  if (minutes < 60) return 'soon';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${plural(hours, 'hour')}`;
  return `in ${plural(Math.round(hours / 24), 'day')}`;
}
/** The same as a short statement: "expires in 6 days", "expires soon" or "expired". */
export function expiry(at: number, now = Date.now()): string {
  const left = until(at, now);
  return left === 'expired' ? left : `expires ${left}`;
}
/** A full date and time for hover text, in the reader's own format. */
export const when = (at: number | null | undefined) => (at ? new Date(at).toLocaleString() : '');
/** A date without the time. */
export const day = (at: number | null | undefined) =>
  at ? new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
/** A team as an operator names it: the part after `/t/` in its page's address, or that part alone. */
export const teamOf = (typed: string) => /\/t\/([^/?#\s]+)/.exec(typed.trim())?.[1] ?? typed.trim();
