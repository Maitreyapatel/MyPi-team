// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Work (0.29): the runs of every project you are in and the sessions of every computer this browser
// is paired with, as one list, newest activity first. The client's own rows and filters draw it,
// with the filters in the address. In a team, "Team" lists the runs in your teams' projects. A
// project's Work tab is the same list for one project.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import {
  agentsIn,
  filterRows,
  nameProjects,
  projectsIn,
  type WorkRow,
} from '../../../../vendor/mypi-client/apps/web/src/work/list.js';
import {
  filtered,
  WorkFilters,
  WorkRows,
} from '../../../../vendor/mypi-client/apps/web/src/work/parts.js';
import { api, part } from '../api.js';
import { plural, visibility } from '../format.js';
import { replace, useApp, useEvery, useLoad, useTitle } from '../hooks.js';
import { computerPage, to, type Route, type WorkChoice } from '../routes.js';
import { useFleet, type FleetRow } from '../sessions/fleet.js';
import { computerName } from '../shell.js';
import { useTodayState } from '../today/load.js';
import type { LiveCard, Me, ProjectDetail, RunView } from '../types.js';
import { ErrorNote, Waiting } from '../ui.js';
import {
  computerRows,
  computerScopes,
  localScope,
  scopesOf,
  serverRows,
  type Scopes,
  type ServerLive,
  type ServerRuns,
} from './rows.js';

const NONE: ServerRuns = { runs: [], live: [] };

/** A teammate's run that takes suggestions (0.26): one goes to its agents at once. */
function Suggest({ card }: { card: ServerLive }) {
  const [text, setText] = useState('');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    try {
      await api.post(`projects/${part(card.project)}/comments`, {
        on: `run:${card.uid}`,
        text: text.trim(),
        direction: true,
      });
      setText('');
      toast(`Sent to ${card.by}'s run as a direction.`);
    } catch (error) {
      toast((error as Error).message);
    }
  };
  return (
    <form aria-label={`Suggest a direction to ${card.by}'s run`} onSubmit={(e) => void send(e)}>
      <input
        type="text"
        value={text}
        maxLength={2000}
        onChange={(e) => setText(e.target.value)}
        placeholder="Suggest a direction for its agents"
        aria-label="Suggest a direction"
      />
      <button className="small" disabled={!text.trim()}>
        Suggest
      </button>
    </form>
  );
}
/** What can be done with a row: a teammate's run at work that takes suggestions takes one. */
const suggestions = (live: ServerLive[]) => {
  const cards = new Map(live.map((card) => [`team:${card.uid}`, card]));
  return (row: WorkRow) => {
    const card = cards.get(row.id);
    return card && !card.mine && card.card.steer === true ? <Suggest card={card} /> : null;
  };
};
/**
 * A run of yours at work has no page on the server. Its computer's page, when one of your
 * computers lists it on Today.
 */
function useLiveHref() {
  const running = useTodayState().merged?.feed.running ?? [];
  return (card: ServerLive) => {
    if (!card.mine) return undefined;
    const id = `run:${card.uid.slice(card.uid.indexOf(':') + 1)}`;
    return running.find((r) => r.id === id && r.href.startsWith('/app/computer/'))?.href;
  };
}
/**
 * The sessions of each computer that answered, as rows; with several, each says where it is. Each
 * computer's own ids for its projects win over the ids worked out here (`scopes`).
 */
function sessionRows(rows: FleetRow[] | null, scopes: Scopes): WorkRow[] {
  const several = (rows?.length ?? 0) > 1;
  return (rows ?? []).flatMap((row) =>
    row.state === 'ok'
      ? computerRows(
          row.view.id,
          [...row.live, ...row.recent],
          computerScopes(row.projects, scopes),
          several ? computerName(row.view) : null,
        )
      : [],
  );
}
/**
 * Your projects on the server by the id a computer gives them, worked out from each key: one
 * project, one filter choice. Only the fallback, for computers before 0.29 (they do not say) and
 * projects a computer does not sync. It misses projects merged on a computer.
 */
function useScopes(): Scopes {
  const projects = useLoad(
    () =>
      api
        .get<{ projects: { id: string; name: string; remote: string }[] }>('projects')
        .then((r) => r.projects),
    'work-projects',
  );
  const [scopes, setScopes] = useState<Scopes>(new Map());
  useEffect(() => {
    // Without a secure page there is no hash to work them out with: projects stay apart then.
    if (projects.data) void scopesOf(projects.data).then(setScopes, () => {});
  }, [projects.data]);
  return scopes;
}
/**
 * The id the computers give a project, worked out from its key; null until it is known. A computer
 * from 0.29 says its own id, which wins (see `useFleet`).
 */
export function useLocalScope(remote: string): string | null {
  const [scope, setScope] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void localScope(remote).then(
      (id) => current && setScope(id),
      // Without a secure page there is no hash: only a folder's key is its own id.
      () => current && setScope(remote),
    );
    return () => {
      current = false;
    };
  }, [remote]);
  return scope;
}

const names = (list: string[]) =>
  list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
/**
 * The computers whose sessions are missing, and why, in one line as Today says it: offline, not
 * paired with this browser, remote use off, or an older MyPi.
 */
export function FleetNote({ rows }: { rows: FleetRow[] | null }) {
  if (!rows) return <p className="small muted">Asking your computers for their sessions…</p>;
  const of = (state: FleetRow['state']) =>
    rows.filter((r) => r.state === state).map((r) => computerName(r.view));
  const offline = of('offline');
  const off = of('off');
  const old = of('old');
  const unsorted = of('unsorted');
  const one = (n: string[]) => n.length === 1;
  const parts: ReactNode[] = [];
  if (offline.length)
    parts.push(
      `${names(offline)} ${one(offline) ? 'is' : 'are'} offline: ${one(offline) ? 'its' : 'their'} sessions show when ${one(offline) ? 'it is' : 'they are'} back.`,
    );
  for (const row of rows.filter((r) => r.state === 'unpaired'))
    parts.push(
      <span key={row.view.id}>
        To see the sessions of {computerName(row.view)},{' '}
        <a href={`/app/pair?for=${encodeURIComponent(row.view.id)}`}>pair this browser</a> with it.
      </span>,
    );
  if (off.length) parts.push(`Remote use is off on ${names(off)}.`);
  if (old.length)
    parts.push(
      <span key="old">
        Update MyPi on {names(old)} to see {one(old) ? 'its' : 'their'} sessions:{' '}
        <code>mypi upgrade</code>
      </span>,
    );
  if (unsorted.length)
    parts.push(
      <span key="unsorted">
        Update MyPi on {names(unsorted)} to see {one(unsorted) ? 'its' : 'their'} sessions by
        project: <code>mypi upgrade</code>
      </span>,
    );
  for (const row of rows)
    if (row.state === 'error') parts.push(`${computerName(row.view)}: ${row.message}`);
  if (!parts.length) return null;
  return (
    <p className="small muted fleet-note">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && ' '}
          {part}
        </span>
      ))}
    </p>
  );
}
/** Start a run or a session on a computer that offers it from here; with several, each names it. */
function StartLinks({ rows }: { rows: FleetRow[] | null }) {
  const ready = (rows ?? []).filter((r) => r.state === 'ok');
  const links = ready.flatMap((r) => [
    ...(r.view.ops.includes('sessions/new')
      ? [{ label: 'New session', hash: '#/sessions/new', run: false, r }]
      : []),
    ...(r.view.ops.includes('research/launch')
      ? [{ label: 'New run', hash: '#/research/new', run: true, r }]
      : []),
  ]);
  if (!links.length) return null;
  return (
    <span className="work-start">
      {links.map((link) => (
        <a
          key={`${link.r.view.id}${link.hash}`}
          className={link.run ? 'button primary' : 'button'}
          href={computerPage(link.r.view.id, link.hash)}
        >
          {ready.length > 1 ? `${link.label} on ${computerName(link.r.view)}` : link.label}
        </a>
      ))}
    </span>
  );
}
/** The list and its filters, with what is said when it is empty. */
function List({
  all,
  choice,
  onChoice,
  more,
  fixed = false,
  projects,
  team = false,
  empty,
}: {
  all: WorkRow[];
  choice: WorkChoice;
  onChoice: (next: WorkChoice) => void;
  more: (row: WorkRow) => ReactNode;
  fixed?: boolean;
  projects?: { scope: string; name: string }[];
  team?: boolean;
  empty: ReactNode;
}) {
  const theirs = team && choice.who === 'team';
  // The team's runs name projects of every kind: the project filter is for your own list.
  const { project: _project, ...rest } = choice;
  const rows = filterRows(all, theirs ? rest : choice);
  return (
    <>
      {/* With nothing to filter, and nothing chosen, there are no filters to show. */}
      {(all.length > 0 || filtered(choice) || team) && (
        <WorkFilters
          choice={choice}
          onChange={onChoice}
          agents={agentsIn(all)}
          {...(projects && { projects })}
          team={team}
        />
      )}
      {rows.length > 0 ? (
        <WorkRows rows={rows} fixed={fixed} more={more} />
      ) : all.length > 0 && filtered(choice) ? (
        <p className="muted">Nothing matches these filters.</p>
      ) : (
        empty
      )}
    </>
  );
}
const HOW = (
  <p className="small">
    In a repository: <code>mypi research setup &quot;make the tests faster&quot;</code>{' '}
    <a href="/docs/research">How runs work</a>
  </p>
);
/** Whether this server can ask computers for their sessions. Else the page would wait for ever. */
const asksComputers = (me: Me) => me.server.remote !== false;
/** What the page is called with one kind chosen: as the rail calls it. */
const HEAD: Partial<Record<string, string>> = { runs: 'Research runs', sessions: 'Sessions' };
export function WorkPage({ route }: { route: Extract<Route, { page: 'work' }> }) {
  const { me } = useApp();
  const asks = asksComputers(me);
  const { page: _page, ...choice } = route;
  const head = HEAD[choice.kind ?? ''] ?? 'Work';
  useTitle(head);
  const runs = useLoad(() => api.get<ServerRuns>('runs'), 'work-runs');
  // Runs at work live in the server's memory; ask again now and then while the page is open.
  useEvery(20_000, () => void runs.reload());
  const fleet = useFleet();
  const scopes = useScopes();
  const liveHref = useLiveHref();
  const inTeam = me.teams.some((team) => !team.personal);
  const theirs = inTeam && choice.who === 'team';
  const data = runs.data ?? NONE;
  const mine = nameProjects([
    ...serverRows(data, 'mine', liveHref),
    ...sessionRows(fleet.rows, scopes),
  ]);
  return (
    <section className="work">
      {/* The client's markup, but not its `.row`: here that is a list's row, with a line under it. */}
      <header className="work-head">
        <h1>{head}</h1>
        <StartLinks rows={fleet.rows} />
      </header>
      {!runs.data ? (
        <Waiting error={runs.error} retry={() => void runs.reload()} />
      ) : (
        <>
          <ErrorNote text={runs.error} />
          <List
            all={theirs ? serverRows(data, 'team', liveHref) : mine}
            choice={choice}
            onChoice={(next) => replace(to.work(next))}
            more={suggestions(data.live)}
            projects={projectsIn(mine)}
            team={inTeam}
            empty={
              theirs ? (
                <p className="muted">Nobody on your team has a run going or a shared result yet.</p>
              ) : (
                <div className="empty">
                  <p>No runs or sessions yet.</p>
                  <p>
                    Give MyPi a goal and a check, and agents work on it in private worktrees. Or
                    open a session and work with an agent yourself.
                  </p>
                  {HOW}
                </div>
              )
            }
          />
          {!theirs && asks && <FleetNote rows={fleet.rows} />}
          <p className="small muted">
            {theirs
              ? 'The runs in your teams’ projects: those at work now, and results from the last 30 days.'
              : 'Your runs that synced here, from the last 30 days, and the sessions on each computer this browser is paired with.'}
          </p>
        </>
      )}
    </section>
  );
}

/** A project's runs as the dashboard lists them, with whose each is. */
function projectRuns(
  detail: ProjectDetail,
  data: { runs: RunView[]; live: LiveCard[] },
  me: string,
): ServerRuns {
  const { project, team, members } = detail;
  const people = new Map(members.map((m) => [m.id, m.name]));
  const where = { projectName: project.name, personal: team.personal };
  return {
    runs: data.runs.map((run) => ({ ...run, ...where })),
    live: data.live.map((card) => ({
      ...card,
      ...where,
      mine: card.author === me,
      by: people.get(card.author) ?? 'A teammate',
    })),
  };
}
/** A project's runs (all of them), read again now and then: live cards come and go. */
export function useProjectRuns(detail: ProjectDetail) {
  const { me } = useApp();
  const id = detail.project.id;
  const runs = useLoad(
    () => api.get<{ runs: RunView[]; live: LiveCard[] }>(`projects/${part(id)}/runs`),
    `runs:${id}`,
  );
  useEvery(20_000, () => void runs.reload());
  return { ...runs, data: runs.data && projectRuns(detail, runs.data, me.user.id) };
}
/**
 * A project's Work tab: its runs on the server, and its sessions on each computer that has it
 * (asked by the id that computer gives the project).
 */
export function ProjectWork({ detail, choice }: { detail: ProjectDetail; choice: WorkChoice }) {
  const { project, team, counts } = detail;
  const asks = asksComputers(useApp().me);
  const runs = useProjectRuns(detail);
  const local = useLocalScope(project.remote);
  const fleet = useFleet(20_000, local, project.id);
  const liveHref = useLiveHref();
  if (!runs.data) return <Waiting error={runs.error} retry={() => void runs.reload()} />;
  const scopes: Scopes = new Map(local ? [[local, { id: project.id, name: project.name }]] : []);
  const all = [...serverRows(runs.data, 'all', liveHref), ...sessionRows(fleet.rows, scopes)];
  return (
    <section className="work" aria-label="Work">
      <ErrorNote text={runs.error} />
      <List
        all={all}
        choice={choice}
        onChoice={(next) => replace(to.projectWork(project.id, next))}
        more={suggestions(runs.data.live)}
        fixed
        empty={
          <div className="empty">
            <p>No runs or sessions in this project yet.</p>
            {HOW}
          </div>
        }
      />
      {asks && <FleetNote rows={fleet.rows} />}
      {(counts.sessions ?? 0) > 0 && (
        <p className="small">
          Summaries of your sessions here are in{' '}
          <a href={to.history(project.id)}>
            your session history ({plural(counts.sessions ?? 0, 'session')})
          </a>
          .
        </p>
      )}
      <p className="small muted">
        A run&apos;s result holds a summary and a report. A report can quote small pieces of code.{' '}
        {visibility(team)}
      </p>
    </section>
  );
}
