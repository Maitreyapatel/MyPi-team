// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The dashboard's pages of people (0.35, STEP3 A8): who is in your teams and whether their MyPi
// answers, one teammate, and your threads with them. What it says of a teammate is what you both can
// read already, by name and date. It counts nothing about a person and never says when they were
// last here. Whose threads these are is the gate's to say (thread-store.ts): the caller's own.
import type { TeamAgent } from '@mypi/protocol';
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import { memberProjects, type Db, type Row } from './db.js';
import { teamRole, teamsOf } from './teams.js';
import { openThreads, threadsWith, type ThreadHead } from './thread-store.js';
import { agentOf, agentsIn } from './threads.js';

interface Named {
  id: string;
  name: string;
}
/** One of the caller's teams, with its people and what the caller's own MyPi does there. */
export interface PeopleTeam {
  team: Named;
  people: TeamAgent[];
  yours: { on: boolean; answers: boolean; code: boolean; work: boolean };
}
/** `GET people`: your teams, and your threads that go on or have news. */
export interface PeopleView {
  teams: PeopleTeam[];
  threads: ThreadHead[];
}
/** A note a teammate shared, word for word. `uid` is its page's, in its project. */
export interface SharedNote {
  uid: string;
  text: string;
  at: number;
  project: Named;
}
/** `GET people/:person`: a teammate, as far as you both can read. */
export interface PersonView extends Named {
  /** It is the caller: Your MyPi has a page of its own, so the rest is empty. */
  you: boolean;
  teams: (Pick<TeamAgent, 'on' | 'answers' | 'work'> & {
    team: Named;
    /** The projects of the team that you are both in, by name. */
    projects: { key: string; name: string }[];
  })[];
  /** The newest notes they shared in projects you both read. `more`: there are others. */
  shared: SharedNote[];
  more: boolean;
  /** Your threads with them, in any team. */
  threads: ThreadHead[];
}

/** How many of a teammate's notes their page shows. A project's Knowledge has the rest. */
const NOTES = 8;
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
/** The caller's teams. A private workspace has one person, so there is nobody to ask. */
const teamsWithPeople = (db: Db, me: string): Named[] =>
  teamsOf(db, me)
    .filter((team) => !team.personal)
    .map(({ id, name }) => ({ id, name }));

function people(ctx: Ctx, call: Call): PeopleView {
  const { db } = ctx;
  const me = String(call.user.id);
  return {
    teams: teamsWithPeople(db, me).map((team) => {
      const { on, answers, code, work } = agentOf(db, team.id, me)!;
      return { team, people: agentsIn(db, team.id), yours: { on, answers, code, work } };
    }),
    threads: openThreads(db, me),
  };
}
/**
 * The projects of these teams that both people read, their handbooks among them. A project that only
 * one of them is in is not named to the other.
 */
function readByBoth(db: Db, me: string, person: string, teams: Named[]) {
  const theirs = new Set(memberProjects(db, person));
  const both = memberProjects(db, me).filter((project) => theirs.has(project));
  return (
    db
      .prepare(
        `SELECT id, team, name, remote FROM projects WHERE id IN (${marks(both.length)})
           AND team IN (${marks(teams.length)}) ORDER BY name COLLATE NOCASE, id`,
      )
      .all(...both, ...teams.map((team) => team.id)) as Row[]
  ).map((p) => ({
    id: String(p.id),
    team: String(p.team),
    name: String(p.name),
    key: String(p.remote),
  }));
}
/** The newest live notes someone wrote in these projects. One that waits for an OK is none yet. */
function sharedNotes(db: Db, person: string, projects: Named[], limit: number): SharedNote[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const rows = db
    .prepare(
      `SELECT project, uid, json_extract(data, '$.text') AS text,
         coalesce(json_extract(data, '$.learned'), created) AS at
       FROM records WHERE project IN (${marks(projects.length)}) AND kind = 'note' AND author = ?
         AND deleted = 0 AND json_extract(data, '$.status') IN ('active', 'pinned')
         AND coalesce(json_extract(data, '$.held'), 0) != 1
       ORDER BY at DESC, uid LIMIT ?`,
    )
    .all(...projects.map((p) => p.id), person, limit) as Row[];
  return rows.map((row) => ({
    uid: String(row.uid),
    text: String(row.text ?? ''),
    at: Number(row.at),
    project: { id: String(row.project), name: names.get(String(row.project))! },
  }));
}
function person(ctx: Ctx, call: Call): PersonView {
  const { db } = ctx;
  const me = String(call.user.id);
  const id = call.params.person!;
  const teams = teamsWithPeople(db, me).filter((team) => teamRole(db, team.id, id));
  // The same words for someone in another team, for someone who left, and for nobody at all.
  if (!teams.length) fail(404, 'Nobody by this address is in your teams. They may have left.');
  const mypis = teams.map((team) => ({ team, ...agentOf(db, team.id, id)! }));
  const { name } = mypis[0]!;
  if (id === me) return { id, name, you: true, teams: [], shared: [], more: false, threads: [] };
  const both = readByBoth(db, me, id, teams);
  const shared = sharedNotes(db, id, both, NOTES + 1);
  return {
    id,
    name,
    you: false,
    teams: mypis.map(({ team, on, answers, work }) => ({
      team,
      on,
      answers,
      work,
      projects: both
        .filter((p) => p.team === team.id && !p.key.startsWith('handbook:'))
        .map((p) => ({ key: p.key, name: p.name })),
    })),
    shared: shared.slice(0, NOTES),
    more: shared.length > NOTES,
    threads: threadsWith(db, me, id),
  };
}

/** `/app/api`, for the dashboard alone: a computer builds these pages from what it has synced. */
export const PEOPLE_ROUTES: Route[] = [
  { method: 'GET', path: 'people', auth: 'web', scope: 'self', run: people },
  { method: 'GET', path: 'people/:person', auth: 'web', scope: 'team', run: person },
];
