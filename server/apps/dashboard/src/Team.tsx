// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team (or your private workspace), in tabs: Projects (and its Evidence, 0.33), About you
// (private workspace), Handbook (a team's), People, Invites, Settings (GitHub, download, leave,
// delete).
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { day, plural, roleName, visibility } from './format.js';
import { go, useAction, useApp, useLoad, useTitle } from './hooks.js';
import { Invites } from './Invites.js';
import { to, type TeamTab } from './routes.js';
import { TeamEvidence } from './TeamEvidence.js';
import { TeamGithub } from './TeamGithub.js';
import type { Person, TeamDetail, TeamRole } from './types.js';
import {
  ConfirmButton,
  ErrorNote,
  ProjectCards,
  Section,
  TypeToConfirm,
  Unavailable,
  Waiting,
} from './ui.js';
import { AboutYou, Handbook } from './WorkspaceNotes.js';

const ROLES: TeamRole[] = ['owner', 'admin', 'member'];
/** On a team's own server the team is the server: nobody deletes it from here. */
const roleHelp = (cloud: boolean) =>
  `An owner can change roles${cloud ? ' and delete the team' : ''}. An admin can invite and remove people.`;

function Members({ detail, onChanged }: { detail: TeamDetail; onChanged: () => void }) {
  const { me } = useApp();
  const { team, members } = detail;
  const action = useAction();
  const base = `teams/${part(team.id)}/members`;
  const setRole = (person: Person, role: string) =>
    void action.run(async () => {
      await api.post(`${base}/${part(person.id)}`, { role });
      toast(`${person.name} is now ${role === 'member' ? 'a member' : `an ${role}`}.`);
      onChanged();
    });
  const remove = (person: Person) =>
    void action.run(async () => {
      await api.del(`${base}/${part(person.id)}`);
      toast(`${person.name} was removed from ${team.name}.`);
      onChanged();
    });
  const canRemove = team.role !== 'member';
  return (
    <Section title="People">
      <p className="small">
        <a href={to.people()}>Ask a teammate’s MyPi, or ask for work</a>
      </p>
      <ErrorNote text={action.error} />
      <ul className="rows">
        {members.map((person) => {
          const self = person.id === me.user.id;
          return (
            <li key={person.id} className="row">
              <span className="row-main">
                <span>
                  <a className="quiet" href={self ? to.yourMyPi() : to.person(person.id)}>
                    <strong>{person.name}</strong>
                  </a>
                  {self && <span className="muted"> (you)</span>}
                </span>
                <span className="small muted">Joined {day(person.joined)}</span>
              </span>
              <span className="row-side">
                {team.role === 'owner' ? (
                  <select
                    aria-label={`Role of ${person.name}`}
                    value={person.role}
                    aria-disabled={action.busy}
                    onChange={(event) => setRole(person, event.target.value)}
                  >
                    {ROLES.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className={person.role === 'member' ? 'badge' : 'badge pinned'}>
                    {person.role}
                  </span>
                )}
                {canRemove && !self && (
                  <ConfirmButton
                    label="Remove"
                    question={`Remove ${person.name}?`}
                    yes="Yes, remove"
                    small
                    danger
                    busy={action.busy}
                    onConfirm={() => remove(person)}
                  />
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="muted small">
        {roleHelp(me.server.mode === 'cloud')} A removed person no longer sees this team’s projects;
        their notes stay.
      </p>
    </Section>
  );
}
function Leave({ detail }: { detail: TeamDetail }) {
  const { reloadMe } = useApp();
  const { team } = detail;
  const action = useAction();
  const leave = () =>
    void action.run(async () => {
      await api.del(`teams/${part(team.id)}/members/me`);
      toast(`You left ${team.name}.`);
      await reloadMe();
      go(to.teams());
    });
  return (
    <Section title="Leave this team">
      <p>
        You will no longer see the projects of {team.name}. The projects you shared and the notes
        you wrote stay with the team.
      </p>
      <p>
        Your threads with its people are deleted, for them too. Your notes stay on your computers.
      </p>
      <div>
        <ConfirmButton
          label="Leave team"
          question={`Leave ${team.name}?`}
          yes="Yes, leave"
          danger
          busy={action.busy}
          onConfirm={leave}
        />
      </div>
      <ErrorNote text={action.error} />
    </Section>
  );
}
function DeleteTeam({ detail }: { detail: TeamDetail }) {
  const { reloadMe } = useApp();
  const { team, projects, members } = detail;
  const action = useAction();
  const remove = () =>
    void action.run(async () => {
      await api.del(`teams/${part(team.id)}`);
      toast(`Team ${team.name} deleted.`);
      await reloadMe();
      go(to.teams());
    });
  return (
    <Section title="Delete this team" danger>
      <p>
        This deletes {team.name} for all {plural(members.length, 'person', 'people')} in it, with
        its {plural(projects.length, 'project')} and every note, run result and comment in them.
      </p>
      <p className="muted small">
        Download an export first if you want to keep a copy. Notes already on a computer stay there.
      </p>
      <TypeToConfirm
        word={team.name}
        label={`Type the team name (${team.name}) to confirm`}
        button="Delete the team and everything in it"
        busy={action.busy}
        onConfirm={remove}
      />
      <ErrorNote text={action.error} />
    </Section>
  );
}
/** `about` and `handbook` show once the server has that project (`me`, `handbook` below). */
const TABS: { tab: TeamTab; label: string; team?: boolean; admin?: boolean }[] = [
  { tab: 'projects', label: 'Projects' },
  { tab: 'about', label: 'About you' },
  { tab: 'handbook', label: 'Handbook', team: true },
  { tab: 'people', label: 'People', team: true },
  { tab: 'invites', label: 'Invites', team: true, admin: true },
  { tab: 'settings', label: 'Settings' },
];
export function Team({ team: key, tab }: { team: string; tab: TeamTab }) {
  const { me } = useApp();
  const cloud = me.server.mode === 'cloud';
  const detail = useLoad(() => api.get<TeamDetail>(`teams/${part(key)}`), `team:${key}`);
  const name = detail.data ? (detail.data.team.personal ? 'Private' : detail.data.team.name) : '';
  const failed = !detail.data && !!detail.error;
  useTitle(failed ? 'Team not available' : name || 'Team');
  if (!detail.data)
    return failed ? (
      <Unavailable
        title="This team is not available"
        error={detail.error}
        retry={() => void detail.reload()}
      />
    ) : (
      <Waiting error="" />
    );
  const { team, projects, members, invites, me: own, handbook, size } = detail.data;
  const reload = () => void detail.reload();
  const tabs = TABS.filter(
    (t) =>
      (!t.team || !team.personal) &&
      (!t.admin || team.role !== 'member') &&
      (t.tab !== 'about' || !!own) &&
      (t.tab !== 'handbook' || !!handbook),
  );
  const counts: Partial<Record<TeamTab, number | undefined>> = {
    projects: projects.length,
    about: own?.aboutYou,
    handbook: handbook?.notes,
    people: members.length,
  };
  const shown = tabs.some((t) => t.tab === tab) ? tab : 'projects';
  return (
    <>
      <nav className="crumbs small" aria-label="Where you are">
        <a href={to.teams()}>Teams</a>
      </nav>
      <div className="page-head">
        <h1>{name}</h1>
        <p className="muted small">
          {team.personal
            ? 'Only you can see this.'
            : `${plural(members.length, 'person', 'people')} · you are ${roleName(team.role)} · ${visibility(team, 'team')}`}
        </p>
      </div>
      <nav className="tabs" aria-label="Team sections">
        {tabs.map((t) => (
          <a
            key={t.tab}
            href={to.team(team.slug, t.tab)}
            aria-current={shown === t.tab ? 'page' : undefined}
          >
            {t.label}
            {counts[t.tab] !== undefined && <span className="count">{counts[t.tab]}</span>}
          </a>
        ))}
      </nav>
      <div className="stack-lg">
        {shown === 'projects' && (
          <>
            {projects.length ? (
              <ProjectCards projects={projects} />
            ) : (
              <p className="muted hint">
                {team.personal
                  ? 'A repository or folder you use MyPi in shows up here by itself.'
                  : cloud
                    ? 'No projects yet. A private project’s Settings say how to move it here.'
                    : 'No projects yet.'}
              </p>
            )}
            {team.personal ? (
              <TeamEvidence team={team} />
            ) : (
              <Section title="Results">
                <p>
                  What this team finished, whether it was checked, what got better, and how long
                  reviews took: <a href={to.results({ team: team.slug })}>Results of {name}</a>
                </p>
              </Section>
            )}
          </>
        )}
        {shown === 'about' && own && <AboutYou own={own} onChanged={reload} />}
        {shown === 'handbook' && <Handbook detail={detail.data} onChanged={reload} />}
        {shown === 'people' && <Members detail={detail.data} onChanged={reload} />}
        {shown === 'invites' && (
          <Invites team={team} invites={invites} size={size} onChanged={reload} />
        )}
        {shown === 'settings' && (
          <>
            <TeamGithub team={team} />
            <Section title="Download">
              <p>
                {team.personal
                  ? 'One JSON file with everything here: projects, notes, notes about you, session summaries, runs, comments.'
                  : 'One JSON file with everything you can see here: projects, notes, runs, comments.'}
              </p>
              <div>
                <a className="button" href={api.file(`teams/${part(team.id)}/export`)} download>
                  Download
                </a>
              </div>
            </Section>
            {!team.personal && <Leave detail={detail.data} />}
            {!team.personal && team.role === 'owner' && cloud && (
              <DeleteTeam detail={detail.data} />
            )}
          </>
        )}
      </div>
    </>
  );
}
