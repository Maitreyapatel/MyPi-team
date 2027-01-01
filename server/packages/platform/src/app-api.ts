// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The dashboard's API: /app/api/*, for a signed-in browser (session cookie plus a CSRF header).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { projectMark } from '@mypi/protocol';
import { matchRoute } from './api.js';
import {
  addComment,
  addNote,
  exportProjects,
  getNote,
  getRun,
  listComments,
  listNotes,
  listRuns,
  listTried,
  newestNotes,
  noteAction,
  searchNotes,
  vote,
  webPush,
} from './app-data.js';
import {
  checkToken,
  createCode,
  hashPassword,
  nameProblem,
  passwordIs,
  passwordProblem,
} from './auth.js';
import {
  baseUrl,
  dropToken,
  dropUser,
  fail,
  limited,
  offered,
  type Call,
  type Ctx,
  type Route,
} from './ctx.js';
import { DEFAULT_COMPUTER_ROUTES, defaultComputer, forgetGoneDefault } from './default-computer.js';
import { EVIDENCE_VIEW_ROUTES, runCard } from './evidence-view.js';
import { APP_EXPERT_ROUTES } from './experts.js';
import { RESULT_ROUTES } from './results.js';
import { RULE_WEEK_ROUTES } from './rule-weeks.js';
import { CONTACT_ROUTES } from './contacts.js';
import { GITHUB_ADMIN_ROUTES } from './github-admin.js';
import { forgetAuthorCards, forgetNameInCards, teamCards } from './github-cards.js';
import { GITHUB_CONNECT_ROUTES } from './github-connect.js';
import { GITHUB_LINK_ROUTES, githubOfMe } from './github-link.js';
import { GITHUB_SIGNIN_ROUTES } from './github-signin.js';
import {
  dropForgottenTokens,
  forgetConnector,
  forgetOwnAccounts,
  forgetUncounted,
  forgetUnusedInstallations,
  teamGithub,
} from './github-installations.js';
import { teamPulls } from './github-pulls.js';
import { teamStartingPoints } from './github-start.js';
import { INVITE_ROUTES } from './invites.js';
import {
  listSummaries,
  memoryOverview,
  ownSummary,
  projectSessions,
  projectTopics,
} from './memory.js';
import { APP_LINK_ROUTES } from './link-routes.js';
import { frontDoor, OPERATOR_ROUTES } from './operator-routes.js';
import { OVERVIEW_ROUTES } from './overview.js';
import { PEOPLE_ROUTES } from './people.js';
import { answersTeammates, progressOf, recordProgress } from './progress.js';
import { roomOf } from './room.js';
import { needShare, working } from './share.js';
import { SIGNUP_ROUTES } from './signup.js';
import { setSwitches } from './switches.js';
import {
  audit,
  memberProjects,
  now,
  role,
  settings,
  transaction,
  unnameTeam,
  type Row,
} from './db.js';
import { cookie, getMeta, readJson, sendJson } from './lib.js';
import type { BackupState } from './main.js';
import { projectInfo, MOVE_WHERE, MOVE_WHY, moveCommand } from './projects.js';
import { forgetAccountGoals, yourFiles } from './goal-store.js';
import { APP_GOAL_ROUTES } from './goals.js';
import { forgetNameInRuns, forgetProject, leftBehindBy, tellName } from './records.js';
import { OPEN_LINK, requireTeam, setTeamRole, teamDetail, teamInvite } from './team-routes.js';
import {
  createTeam,
  deleteTeam,
  ensurePersonal,
  findTeam,
  isPersonal,
  leaveTeam,
  teamOfProject,
  teamRole,
  teamsOf,
  teamView,
} from './teams.js';
import {
  exportThreads,
  forgetAccountThreads,
  tellThreads,
  yourSwitches,
  type Told,
} from './thread-store.js';
import { APP_THREAD_ROUTES } from './threads.js';
import { THREAD_WEEK_ROUTES } from './thread-weeks.js';
import { SERVER_VERSION } from './version.js';
import { WHO_RUNS_ROUTES } from './who-runs.js';

const me = (call: Call) => String(call.user.id);
/** The caller's role in a project, or "not found" when they cannot see it. */
function member(ctx: Ctx, call: Call, need: 'member' | 'owner' = 'member') {
  const project = call.params.id!;
  const mine = role(ctx.db, project, me(call));
  if (!mine) return fail(404, 'No such project, or you are not a member.');
  if (need === 'owner' && mine !== 'owner') fail(403, 'Only a project owner can do this.');
  return { project, mine };
}
const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
/** Downloads a minute for one person: each is all that they can read, made in one go. */
const DOWNLOADS = {
  limit: 6,
  limitKey: ({ user }: { user: Row }) => `download:${String(user.id)}`,
};
const download = (res: ServerResponse, name: string, value: unknown) => {
  res.writeHead(200, {
    'content-type': 'application/json',
    'content-disposition': `attachment; filename="${name}"`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(value, null, 2));
};
const count = (ctx: Ctx, sql: string, ...args: (string | number)[]) =>
  Number((ctx.db.prepare(sql).get(...args) as Row).n);

/** Delete an account: its private workspace goes, its team notes stay as "Former member". */
function deleteAccount(ctx: Ctx, user: Row) {
  const id = String(user.id);
  const teams = teamsOf(ctx.db, id);
  for (const team of teams.filter((t) => !t.personal && t.role === 'owner')) {
    const people = count(ctx, 'SELECT COUNT(*) AS n FROM team_members WHERE team = ?', team.id);
    const owners = count(
      ctx,
      "SELECT COUNT(*) AS n FROM team_members WHERE team = ? AND role = 'owner'",
      team.id,
    );
    if (people > 1 && owners < 2)
      fail(409, `Make someone else an owner of ${team.name} first, or delete that team.`);
  }
  let told: string[] = [];
  let threads: Told = [];
  transaction(ctx.db, () => {
    // Its threads go for both people, in every team (0.35).
    threads = forgetAccountThreads(ctx.db, id);
    // What it had on a board is free again (0.36), and the names of files it sent go.
    forgetAccountGoals(ctx.db, id);
    // Its name leaves the evidence its teams keep, while it is in them: on cards (0.33), and in
    // research results (0.34), which teammates' computers then get again.
    forgetNameInCards(ctx.db, id);
    told = forgetNameInRuns(ctx.db, id);
    for (const team of teams) {
      const people = count(ctx, 'SELECT COUNT(*) AS n FROM team_members WHERE team = ?', team.id);
      if (team.personal || people === 1) {
        for (const p of ctx.db
          .prepare('SELECT id FROM projects WHERE team = ?')
          .all(team.id) as Row[])
          forgetProject(ctx.db, String(p.id));
        unnameTeam(ctx.db, team.id);
        ctx.db.prepare('DELETE FROM teams WHERE id = ?').run(team.id);
      } else leaveTeam(ctx.db, team.id, id, id);
    }
    ctx.db.prepare('DELETE FROM members WHERE user = ?').run(id);
    for (const table of ['tokens', 'identities', 'applied', 'left_behind', 'switches'])
      ctx.db.prepare(`DELETE FROM ${table} WHERE user = ?`).run(id);
    // GitHub connections (0.33): those of the teams that went are gone with them. Those of this
    // person's own GitHub accounts go from every team, so no login of theirs stays. Teams keep
    // the others, no longer naming this person as the one who connected, and without the
    // repositories this person showed.
    forgetOwnAccounts(ctx.db, id);
    forgetConnector(ctx.db, id);
    forgetUnusedInstallations(ctx.db);
    // Evidence cards (0.33): posted ones stay with their teams, as notes do; waiting ones go.
    forgetAuthorCards(ctx.db, id);
    // Pull request times of repositories no team counts any more go too. They name nobody, so
    // what a team that stays keeps is unchanged.
    forgetUncounted(ctx.db);
    // The activity log keeps who did what, not the name they had.
    ctx.db
      .prepare(
        `UPDATE audit SET detail = NULL
         WHERE (actor = ? AND (action LIKE 'user.%' OR action LIKE 'device.%'))
           OR (target = ? AND action LIKE 'member.%')`,
      )
      .run(id, id);
    ctx.db
      .prepare(
        "UPDATE users SET name = 'Former member', email = ?, password = NULL, disabled = 1, default_link = NULL WHERE id = ?",
      )
      .run(`deleted-${id}`, id);
    told = [...new Set([...told, ...tellName(ctx.db, id)])];
    audit(ctx.db, null, 'user.delete', { target: id });
  });
  // The installations of the teams that went are forgotten: their tokens go from memory too.
  dropForgottenTokens(ctx);
  dropUser(ctx, id);
  for (const project of told) ctx.live.send(project, 'nudge');
  tellThreads(ctx, threads);
}

export const APP_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'me',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      if (ctx.mode === 'cloud') ensurePersonal(ctx.db, call.user);
      const { user } = call;
      return {
        user: {
          id: String(user.id),
          name: String(user.name),
          email: String(user.email),
          operator: !!user.operator,
          password: !!user.password,
        },
        teams: teamsOf(ctx.db, me(call)),
        server: {
          name: settings(ctx.db).name,
          mode: ctx.mode,
          version: SERVER_VERSION,
          url: baseUrl(ctx, call.req),
          // Where the client's one-line installer is, when this server offers one.
          install: ctx.install,
          // Whether a computer can be used from here (off on a team's own server unless it says so).
          remote: ctx.remote,
        },
        // Sign-in with GitHub (`enabled`, MyPi Cloud only), and the GitHub account this person
        // linked: whether linking is offered here, and the account's login once known (0.34).
        github: githubOfMe(ctx, me(call)),
        // Where the dashboard starts work (0.39): one of this person's links, or null.
        defaultComputer: defaultComputer(ctx.db, me(call)),
      };
    },
  },
  {
    method: 'POST',
    path: 'signout',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      ctx.db.prepare('DELETE FROM tokens WHERE id = ?').run(String(call.token.id));
      dropToken(ctx, String(call.token.id));
      return { ok: true };
    },
  },
  {
    method: 'POST',
    path: 'teams',
    auth: 'web',
    scope: 'self',
    modes: ['cloud'],
    run: (ctx, call) =>
      teamView(createTeam(ctx.db, me(call), String(call.body.name ?? '')), 'owner'),
  },
  {
    method: 'GET',
    path: 'teams/:team',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team, mine } = requireTeam(ctx, call.params.team!, me(call));
      return teamDetail(ctx, team, mine, me(call));
    },
  },
  {
    method: 'POST',
    path: 'teams/:team/invites',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team } = requireTeam(ctx, call.params.team!, me(call), 'admin');
      if (team.personal) fail(409, 'A private workspace has one person. Create a team to invite.');
      return teamInvite(ctx, baseUrl(ctx, call.req), String(team.id), me(call), call.body);
    },
  },
  {
    method: 'DELETE',
    path: 'teams/:team/invites/:invite',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team } = requireTeam(ctx, call.params.team!, me(call), 'admin');
      const changed = ctx.db
        .prepare(
          `UPDATE invites AS i SET revoked = 1 WHERE ${OPEN_LINK} AND i.id = ?2 AND i.used IS NULL`,
        )
        .run(String(team.id), call.params.invite!).changes;
      if (!Number(changed)) fail(404, 'No such open invite.');
      return { ok: true };
    },
  },
  {
    method: 'POST',
    path: 'teams/:team/members/:user',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team } = requireTeam(ctx, call.params.team!, me(call), 'owner');
      return setTeamRole(ctx, String(team.id), me(call), call.params.user!, call.body.role);
    },
  },
  {
    method: 'DELETE',
    path: 'teams/:team/members/:user',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const target = call.params.user === 'me' ? me(call) : call.params.user!;
      const need = target === me(call) ? 'member' : 'admin';
      const { team } = requireTeam(ctx, call.params.team!, me(call), need);
      tellThreads(ctx, leaveTeam(ctx.db, String(team.id), target, me(call)));
      ctx.live.drop(target);
      return { ok: true };
    },
  },
  {
    method: 'DELETE',
    path: 'teams/:team',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team } = requireTeam(ctx, call.params.team!, me(call), 'owner');
      tellThreads(ctx, deleteTeam(ctx.db, String(team.id), me(call)));
      // An installation only this team used is forgotten: its token goes from memory too.
      dropForgottenTokens(ctx);
      return { ok: true };
    },
  },
  {
    ...DOWNLOADS,
    method: 'GET',
    path: 'teams/:team/export',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team, mine } = requireTeam(ctx, call.params.team!, me(call));
      // A member exports what they can see; in an invite-only team that may be some projects.
      const visible = new Set(memberProjects(ctx.db, me(call)));
      const projects = (
        ctx.db.prepare('SELECT id FROM projects WHERE team = ?').all(String(team.id)) as Row[]
      )
        .map((p) => String(p.id))
        .filter((id) => visible.has(id));
      download(call.res, `mypi-${String(team.slug)}.json`, {
        workspace: teamView(team, mine),
        exported: new Date().toISOString(),
        projects: exportProjects(ctx.db, projects),
        // The GitHub accounts connected to it (0.33): names and times, as its Settings show.
        github: teamGithub(ctx, String(team.id), me(call)).connections.map(
          ({ manage: _, ...connection }) => connection,
        ),
        // What GitHub told the server about those projects' pull requests (0.33): times, the
        // newest commit and the branch. Only for the projects this person is a member of.
        pulls: teamPulls(ctx, String(team.id), { user: me(call) }),
        startingPoints: teamStartingPoints(ctx, String(team.id), { user: me(call) }),
        // Evidence cards (0.33): posted ones in those projects, and this person's waiting ones.
        cards: teamCards(ctx, String(team.id), me(call)),
      });
      return undefined;
    },
  },
  {
    method: 'GET',
    path: 'projects/:id',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      const team = teamOfProject(ctx.db, project)!;
      const members = ctx.db
        .prepare(
          `SELECT u.id, u.name, m.role, m.joined FROM members m JOIN users u ON u.id = m.user
           WHERE m.project = ? ORDER BY m.joined`,
        )
        .all(project) as Row[];
      const counts = ctx.db
        .prepare(
          `SELECT
             sum(kind = 'note' AND deleted = 0 AND json_extract(data, '$.status') IN ('active', 'pinned')) AS notes,
             sum(kind = 'note' AND deleted = 0 AND json_extract(data, '$.held') = 1) AS held,
             sum(kind = 'run' AND deleted = 0) AS runs
           FROM records WHERE project = ?`,
        )
        .get(project) as Row;
      return {
        project: projectInfo(ctx, project, me(call)),
        team: teamView(team, teamRole(ctx.db, String(team.id), me(call)) ?? 'member'),
        members,
        counts: {
          notes: Number(counts.notes ?? 0),
          held: Number(counts.held ?? 0),
          runs: Number(counts.runs ?? 0),
          // Your session summaries about this project (0.22): its Sessions tab.
          sessions: projectSessions(ctx.db, me(call), project),
        },
      };
    },
  },
  {
    method: 'GET',
    path: 'projects/:id/notes',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      const q = call.query.get('q') ?? '';
      return {
        notes: q.trim()
          ? searchNotes(ctx.db, me(call), q, project)
          : listNotes(ctx.db, project, me(call), call.query),
      };
    },
  },
  {
    // A project's topics as one of your computers groups its notes (0.22).
    method: 'GET',
    path: 'projects/:id/topics',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      return projectTopics(ctx.db, me(call), project, call.query.get('computer'));
    },
  },
  {
    method: 'POST',
    path: 'projects/:id/notes',
    auth: 'web',
    scope: 'project',
    run: (ctx, call) => addNote(ctx, member(ctx, call).project, me(call), call.body),
  },
  {
    // One note, on a page of its own (0.34): a rule from a review links to it. A note's id is
    // one project's, so the page names the project too.
    method: 'GET',
    path: 'projects/:id/notes/:uid',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      const note = getNote(ctx.db, project, call.params.uid!, me(call));
      return { note: note ?? fail(404, 'No such note. It may have been deleted.') };
    },
  },
  {
    method: 'POST',
    path: 'projects/:id/notes/:uid',
    auth: 'web',
    scope: 'project',
    run: (ctx, call) =>
      noteAction(ctx, member(ctx, call).project, call.params.uid!, me(call), call.body),
  },
  {
    method: 'POST',
    path: 'projects/:id/notes/:uid/vote',
    auth: 'web',
    scope: 'project',
    run: (ctx, call) =>
      vote(ctx, member(ctx, call).project, call.params.uid!, me(call), call.body.value),
  },
  {
    method: 'GET',
    path: 'projects/:id/runs',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      return {
        runs: listRuns(ctx.db, project, me(call)),
        live: ctx.live.list(me(call)).filter((card) => card.project === project),
      };
    },
  },
  {
    // What was tried (0.30): the measured attempts the project's run records carry, newest first.
    method: 'GET',
    path: 'projects/:id/tried',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      return { tried: listTried(ctx.db, project, me(call)) };
    },
  },
  {
    method: 'GET',
    path: 'projects/:id/runs/:uid',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      const run = getRun(ctx.db, project, call.params.uid!, me(call));
      if (!run) return fail(404, 'No such research result.');
      return {
        run,
        comments: listComments(ctx.db, project, `run:${run.uid}`, me(call)),
        // The card posted for its evidence (0.33): the pull request's number and the comment.
        card: runCard(ctx, project, run),
      };
    },
  },
  {
    method: 'GET',
    path: 'projects/:id/comments',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      return { comments: listComments(ctx.db, project, call.query.get('on') ?? '', me(call)) };
    },
  },
  {
    method: 'POST',
    path: 'projects/:id/comments',
    auth: 'web',
    scope: 'project',
    run: (ctx, call) => addComment(ctx, member(ctx, call).project, me(call), call.body),
  },
  {
    method: 'GET',
    path: 'projects/:id/activity',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call);
      return {
        activity: (
          ctx.db
            .prepare(
              `SELECT a.seq, a.at, a.action, a.target, u.name AS actor FROM audit a
               LEFT JOIN users u ON u.id = a.actor WHERE a.project = ? AND a.action NOT LIKE 'vote.%'
               ORDER BY a.seq DESC LIMIT 100`,
            )
            .all(project) as Row[]
        ).map((r) => ({ ...r, at: Number(r.at) })),
      };
    },
  },
  {
    method: 'DELETE',
    path: 'projects/:id',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call, 'owner');
      const remote = String(
        (ctx.db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as Row).remote,
      );
      if (remote === 'me:' || remote.startsWith('handbook:'))
        fail(409, 'This one stays: your own project and team handbooks are not deleted by hand.');
      // Your private one: it is off from now on, or the next session on any of your computers would bring it
      // back (0.35.8).
      if (isPersonal(ctx.db, project)) {
        const mark = projectMark(me(call), remote);
        setSwitches(ctx, me(call), { words: [{ mark, off: true, ago: 0 }] });
        return { ok: true };
      }
      ctx.live.send(project, 'member');
      transaction(ctx.db, () => {
        audit(ctx.db, me(call), 'project.delete', { project });
        forgetProject(ctx.db, project);
      });
      return { ok: true };
    },
  },
  {
    // Not from a browser (0.34.2): a note its person keeps to themselves stands in a project of the
    // private workspace like any other, so a move from here would show it to the team. Their computer
    // keeps such notes out. The page says these words, and an older page shows this answer.
    method: 'POST',
    path: 'projects/:id/move',
    auth: 'web',
    scope: 'project',
    run(ctx, call) {
      const { project } = member(ctx, call, 'owner');
      const team = findTeam(ctx.db, String(call.body.team ?? ''));
      if (!team || !teamRole(ctx.db, String(team.id), me(call)))
        return fail(404, 'No such team, or you are not in it.');
      const remote = String(
        (ctx.db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as Row).remote,
      );
      if (
        remote === 'me:' ||
        remote === 'home:' ||
        remote.startsWith('legacy:') ||
        remote.startsWith('handbook:')
      )
        return fail(409, 'This project stays in your private workspace.');
      return fail(409, `${MOVE_WHY} ${MOVE_WHERE}, run \`${moveCommand(String(team.slug))}\`.`);
    },
  },
  {
    method: 'GET',
    path: 'search',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) => {
      const q = call.query.get('q') ?? '';
      const words = new URLSearchParams({ q, limit: '20' });
      return {
        notes: searchNotes(ctx.db, me(call), q),
        // Your session summaries too (0.22), when the words are there.
        summaries: q.trim() ? listSummaries(ctx.db, me(call), words).summaries : [],
      };
    },
  },
  {
    // Your memory across your computers (0.22): where you left off, what you learned lately,
    // your projects and your computers.
    method: 'GET',
    path: 'memory',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) =>
      memoryOverview(ctx, me(call), (project, limit) =>
        newestNotes(ctx.db, project, me(call), limit),
      ),
  },
  {
    method: 'GET',
    path: 'memory/summaries',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) => listSummaries(ctx.db, me(call), call.query),
  },
  {
    // Forget one of your session summaries: every computer of yours deletes its copy.
    method: 'POST',
    path: 'memory/summaries/:uid',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const own = ownSummary(ctx.db, me(call), call.params.uid!);
      if (!own) fail(404, 'No such session summary.');
      if (call.body.action !== 'delete') fail(400, 'Unknown action.');
      webPush(ctx, me(call), [
        { kind: 'summary', uid: call.params.uid!, project: own!.project, deleted: true },
      ]);
      return { ok: true };
    },
  },
  {
    // Get started on Home: the same ticks each of your computers shows (progress.ts).
    method: 'GET',
    path: 'setup',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) => ({
      ...progressOf(ctx, me(call)),
      answers: answersTeammates(ctx, me(call)),
    }),
  },
  {
    // Hide Get started everywhere (`hidden: true`), or show it again.
    method: 'POST',
    path: 'setup',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const user = me(call);
      recordProgress(ctx, user, { hidden: call.body.hidden === true });
      return { ...progressOf(ctx, user), answers: answersTeammates(ctx, user) };
    },
  },
  {
    method: 'GET',
    path: 'devices',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) => ({
      devices: ctx.db
        .prepare(
          "SELECT id, label, created, used, client FROM tokens WHERE user = ? AND kind = 'device' ORDER BY used DESC",
        )
        .all(me(call)),
    }),
  },
  {
    method: 'DELETE',
    path: 'devices/:device',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const changed = ctx.db
        .prepare("DELETE FROM tokens WHERE user = ? AND id = ? AND kind = 'device'")
        .run(me(call), call.params.device!).changes;
      if (!Number(changed)) fail(404, 'No such computer.');
      dropToken(ctx, call.params.device!);
      // Its links went with it, and a default that named one of them.
      forgetGoneDefault(ctx.db, me(call));
      return { ok: true };
    },
  },
  {
    // How much of what an account may store is used (0.35.1). `room: null`: there is no such limit here.
    method: 'GET',
    path: 'account/room',
    auth: 'web',
    scope: 'self',
    run: (ctx, call) => ({ room: roomOf(ctx, call.user) }),
  },
  {
    ...DOWNLOADS,
    method: 'GET',
    path: 'account/export',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      download(call.res, 'mypi-account.json', {
        user: { name: call.user.name, email: call.user.email },
        exported: new Date().toISOString(),
        workspaces: teamsOf(ctx.db, me(call)),
        projects: exportProjects(ctx.db, memberProjects(ctx.db, me(call))),
        // Notes that stayed yours when their project went to a team (0.35.7): for your computers, for 30 days.
        leftBehind: leftBehindBy(ctx.db, me(call)),
        // Your threads with teammates (0.35), and your MyPi's switch in each team. No team's
        // download has them.
        threads: exportThreads(ctx.db, me(call)),
        yourMyPi: yourSwitches(ctx.db, me(call)),
        // Names of files that your computers sent for the heads-up (0.36). They go after three days.
        files: yourFiles(ctx.db, me(call)),
        getStarted: progressOf(ctx, me(call)),
      });
      return undefined;
    },
  },
  {
    // Change the name teammates see next to your notes.
    method: 'POST',
    path: 'account/name',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const name = String(call.body.name ?? '').trim();
      const problem = nameProblem(name);
      if (problem) fail(400, problem);
      const told = transaction(ctx.db, () => {
        ctx.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, me(call));
        audit(ctx.db, me(call), 'user.rename');
        return tellName(ctx.db, me(call));
      });
      for (const project of told) ctx.live.send(project, 'nudge');
      return { ok: true, name };
    },
  },
  {
    // Change your password (or set one, after signing up with GitHub). Other browsers are signed out.
    method: 'POST',
    path: 'account/password',
    auth: 'web',
    scope: 'self',
    async run(ctx, call) {
      const { user, body, token } = call;
      if (limited(ctx, `password:${me(call)}`, 5, true))
        fail(429, 'Too many tries. Wait a minute.');
      if (user.password && !(await passwordIs(user, String(body.current ?? ''))))
        fail(400, 'The current password is wrong.');
      const problem = passwordProblem(String(body.next ?? ''));
      if (problem) fail(400, problem);
      const next = await hashPassword(String(body.next));
      // Only in place of the one that was just checked: a new password set meanwhile, by a reset link, stays.
      const { changes } = ctx.db
        .prepare(
          'UPDATE users SET password = ?, failures = 0, locked_until = 0 WHERE id = ? AND password IS ?',
        )
        .run(next, me(call), (user.password ?? null) as string | null);
      if (!Number(changes)) fail(409, 'Your password was changed meanwhile. Sign in again.');
      ctx.db
        .prepare("DELETE FROM tokens WHERE user = ? AND kind = 'web' AND id != ?")
        .run(me(call), String(token.id));
      // Nor does a computer come in that only waited to be let in (0.35.4).
      for (const table of ['grants', 'devices'])
        ctx.db.prepare(`DELETE FROM ${table} WHERE user = ?`).run(me(call));
      audit(ctx.db, me(call), 'user.password');
      return { ok: true };
    },
  },
  {
    method: 'POST',
    path: 'account/delete',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      if (String(call.body.confirm ?? '').toLowerCase() !== String(call.user.email).toLowerCase())
        fail(400, 'Type your email address to confirm.');
      deleteAccount(ctx, call.user);
      return { ok: true };
    },
  },
  {
    method: 'GET',
    path: 'admin/overview',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      operator(call);
      const n = (sql: string, ...args: number[]) => count(ctx, sql, ...args);
      const week = now() - 7 * 86_400_000;
      return {
        accounts: n('SELECT COUNT(*) AS n FROM users WHERE disabled = 0'),
        newAccounts: n('SELECT COUNT(*) AS n FROM users WHERE created > ?', week),
        teams: n('SELECT COUNT(*) AS n FROM teams WHERE personal = 0'),
        projects: n('SELECT COUNT(*) AS n FROM projects'),
        notes: n("SELECT COUNT(*) AS n FROM records WHERE kind = 'note' AND deleted = 0"),
        runs: n("SELECT COUNT(*) AS n FROM records WHERE kind = 'run' AND deleted = 0"),
        activeComputers: n(
          "SELECT COUNT(*) AS n FROM tokens WHERE kind = 'device' AND used > ?",
          week,
        ),
        // Which MyPi the computers used this week run: when an old version is gone, its API can go.
        clients: ctx.db
          .prepare(
            "SELECT coalesce(client, 'before 0.16') AS client, COUNT(*) AS computers FROM tokens WHERE kind = 'device' AND used > ? GROUP BY 1 ORDER BY 2 DESC",
          )
          .all(week),
        codes: ctx.db
          .prepare(
            'SELECT label, max_uses AS uses, uses AS used, created, expires FROM codes ORDER BY created DESC LIMIT 100',
          )
          .all(),
        // The daily copies: each folder's last copy, or why it failed (main.ts).
        backups: getMeta<BackupState[]>(ctx.db, 'backups') ?? [],
        // Who runs it; and on MyPi Cloud who may sign up, how full the disk is, and teams' own sizes.
        ...frontDoor(ctx),
      };
    },
  },
  {
    method: 'POST',
    path: 'admin/codes',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      operator(call);
      const { uses, label, days } = call.body;
      return {
        code: createCode(ctx.db, {
          uses: Number(uses ?? 1),
          label: String(label ?? ''),
          ...(days ? { days: Number(days) } : {}),
        }),
      };
    },
  },
  // Who may sign up, the keys for signing in with GitHub, who runs this server, a team's own size, and
  // what people wrote through Reach out (0.35.1). For operators only.
  ...SIGNUP_ROUTES,
  ...GITHUB_SIGNIN_ROUTES,
  ...WHO_RUNS_ROUTES,
  ...OPERATOR_ROUTES,
  ...CONTACT_ROUTES,
  ...GITHUB_ADMIN_ROUTES,
  ...GITHUB_CONNECT_ROUTES,
  ...GITHUB_LINK_ROUTES,
  ...EVIDENCE_VIEW_ROUTES,
  // A team's two weekly lines (0.34): rules made, rules said again.
  ...RESULT_ROUTES,
  ...RULE_WEEK_ROUTES,
  ...INVITE_ROUTES,
  ...OVERVIEW_ROUTES,
  ...APP_LINK_ROUTES,
  // Threads between two people of a team, through their MyPis, and the pages of people (0.35).
  ...APP_THREAD_ROUTES,
  // A team's board (0.36).
  ...APP_GOAL_ROUTES,
  // Your experts, and your default computer (0.39).
  ...APP_EXPERT_ROUTES,
  ...DEFAULT_COMPUTER_ROUTES,
  ...PEOPLE_ROUTES,
  // A team's measure of them (0.35): sums nobody can find a person in.
  ...THREAD_WEEK_ROUTES,
];

/** Answer one /app/api request. */
export async function appApi(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const method = req.method ?? 'GET';
  // An open dashboard compares this with the version it loaded with, and offers a reload.
  res.setHeader('x-mypi-version', SERVER_VERSION);
  const signedIn = () => {
    const token = cookie(req, 'mypi_s');
    const auth = token ? checkToken(ctx.db, token) : null;
    return !auth || auth.token.kind !== 'web' ? fail(401, 'Sign in again.') : auth;
  };
  const auth = signedIn();
  if (method !== 'GET') {
    // A change must come from this site's own pages: the browser adds Origin, the page adds the
    // header, and another site can do neither.
    let same = false;
    try {
      same = new URL(String(req.headers.origin)).origin === new URL(baseUrl(ctx, req)).origin;
    } catch {
      /* no or bad origin */
    }
    if (!same || !req.headers['x-mypi-csrf'])
      return fail(403, 'This request must come from the dashboard.');
  }
  const found = matchRoute(
    APP_ROUTES.filter(offered(ctx)),
    method,
    url.pathname.slice('/app/api/'.length),
  );
  const counter = found?.route.limitKey
    ? found.route.limitKey({ params: found.params, token: auth.token, user: auth.user })
    : `app:${String(auth.token.id)}`;
  if (limited(ctx, counter, found?.route.limit ?? 300, true))
    fail(429, 'Too many requests. Wait a minute.');
  if (!found) return fail(404, 'Not found.');
  needShare(ctx, auth.user, found.route, res);
  const body = method === 'GET' ? {} : await readJson(req, found.route.maxBody);
  // Again: this browser may have been signed out while the body was on its way.
  const still = signedIn();
  const call = { req, res, method, body, query: url.searchParams, params: found.params, ...still };
  const result = await working(ctx, still.user, () => found.route.run(ctx, call));
  if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
}
