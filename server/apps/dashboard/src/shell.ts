// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// MyPi Cloud's shell (ADR 0008 in the client): the client's own Shell, vendored, drawn from what
// the cloud knows. The person (`me`), their computers (`links`, online or not), their projects,
// and Today's count. Pages without a computer have no Ask MyPi (decision S9). On a computer's page
// the client draws the shell itself, with the cloud's places and computers from `cloudFrame`.
import type {
  ShellComputer,
  ShellCurrent,
  ShellFrame,
  ShellLink,
  ShellModel,
  ShellProject,
} from '../../../vendor/mypi-client/apps/web/src/shell/model.js';
import type { LinkView } from '../../../vendor/mypi-protocol/src/remote.js';
import { computerPage, to, type Route } from './routes.js';
import type { Me } from './types.js';

/** A computer's sign-in label without the "(mypi)" the command adds to it. */
export const deviceName = (label: string) => label.replace(/\s*\(mypi\)$/, '') || 'A computer';
/**
 * What this server is called: MyPi Cloud, or the name a team gave its own (0.35.5). People must see at once
 * where their notes are. Before anything is known of it: MyPi.
 */
export const serverName = (me: Pick<Me, 'server'> | null | undefined) =>
  !me ? 'MyPi' : me.server.mode === 'cloud' ? 'MyPi Cloud' : me.server.name || 'MyPi';
/** A computer as people call it: its name, and the memory when it is not the usual one. */
export function computerName(view: Pick<LinkView, 'computer' | 'memory'>) {
  const name = deviceName(view.computer);
  return view.memory && view.memory !== 'Personal' ? `${name} · ${view.memory}` : name;
}
/** The person's computers at the foot of the rail, each with its dot; `here` is the one open. */
export function shellComputers(views: LinkView[], here?: string): ShellComputer[] {
  const names = new Map<string, number>();
  return views.map((view) => {
    const name = computerName(view);
    const n = (names.get(name) ?? 0) + 1;
    names.set(name, n);
    return {
      label: n > 1 ? `${name} (${n})` : name,
      href: computerPage(view.id),
      online: view.online,
      ...(view.id === here ? { current: true } : {}),
    };
  });
}
const link = (label: string, href: string, current = false): ShellLink => ({
  label,
  href,
  ...(current ? { current: true } : {}),
});
/** The dashboard's own address of a place, from another document (a computer's page). */
const app = (hash: string) => `/app${hash}`;
/**
 * What a computer's page adds to the client's shell: the cloud's computers and account, and where
 * the cloud keeps teams and guides. No place of its own: since 0.29 the client's rail lists that
 * computer's projects, each with a page, and the brand leads to the dashboard.
 */
export function cloudFrame(me: Me | null, views: LinkView[], here: string): ShellFrame {
  return {
    // The dashboard's Today, with every computer's items, is where the brand leads.
    brand: { label: serverName(me), href: app(to.home()) },
    footer: {
      computers: shellComputers(views, here),
      ...(me?.user.operator ? { other: [link('Operator', app(to.operator()))] } : {}),
      ...(me ? { account: link(me.user.name, app(to.account())) } : {}),
    },
    // People open here too: one page for every computer, also one from before threads (0.35).
    people: app(to.people()),
    // And so is the board (0.36). A goal that an agent proposed on that computer is on its own page of it.
    board: app(to.board()),
    // And your experts, of all your computers (0.39).
    agents: app(to.agents()),
    team: app(to.teams()),
    docs: '/docs',
  };
}

/** Which place a dashboard page belongs to. */
export function currentOf(route: Route): ShellCurrent {
  switch (route.page) {
    case 'home':
      return { place: 'today' };
    case 'work':
      // The list of both, or of the runs (of any kind) or the sessions alone.
      return {
        place: 'work',
        ...(route.kind && { work: route.kind === 'sessions' ? 'sessions' : 'runs' }),
      };
    case 'board':
    case 'goal':
      return { place: 'work', work: 'board' };
    case 'memory':
    case 'memory-history':
    case 'memory-kept':
      return { place: 'knowledge' };
    case 'project':
      // A project's page, at any of its tabs: its line in the rail is the open one.
      return { project: to.project(route.id) };
    default:
      // Every project, Search, Teams, the account and Operator are links of their own.
      return {};
  }
}
/** The pages about people: their place in the rail is People. */
const PEOPLE: readonly string[] = ['people', 'person', 'thread', 'your-mypi'];
/** The rail lists this many projects; ones that need the person or run, or are open, always. */
const MOST = 8;
export interface CloudParts {
  me: Me | null;
  views: LinkView[];
  /** The person's projects, most recently changed first; null until they load. */
  projects: { id: string; name: string }[] | null;
  /** Today's count, and the projects something needs the person in or runs in. */
  today: {
    needs: number;
    working: number;
    projects: { needs: Set<string>; running: Set<string> };
  } | null;
  route: Route;
  /** The computer whose page this is (its panels before the page opens). */
  here?: string;
}
/**
 * The dashboard's shell. Its links are the dashboard's own addresses; on a computer's page (its
 * panels) they lead to the dashboard, another document.
 */
export function cloudModel({ me, views, projects, today, route, here }: CloudParts): ShellModel {
  const at = (hash: string) => (here ? app(hash) : hash);
  const current = here ? {} : currentOf(route);
  const page = here ? '' : route.page;
  const all = (projects ?? []).map((p): ShellProject => {
    const href = to.project(p.id);
    const needs = today?.projects.needs;
    const running = today?.projects.running;
    const state =
      needs?.has(p.id) || needs?.has(p.name)
        ? ('needs you' as const)
        : running?.has(p.id) || running?.has(p.name)
          ? ('running' as const)
          : undefined;
    return { name: p.name, href: at(href), ...(state && { state }) };
  });
  const kept = (p: ShellProject) => !!p.state || p.href === current.project;
  const room = Math.max(0, MOST - all.filter(kept).length);
  const recent = new Set(all.filter((p) => !kept(p)).slice(0, room));
  const shown = all.filter((p) => kept(p) || recent.has(p));
  const inTeam = !!me?.teams.some((team) => !team.personal);
  return {
    brand: { label: serverName(me), href: at(to.home()) },
    places: {
      today: { href: at(to.home()), ...(today ? { needs: today.needs } : {}) },
      // One list of runs and sessions; sessions are on computers, so only with one.
      work: {
        href: at(to.work()),
        // A board is a team's (0.36): none for someone in no team.
        ...(inTeam ? { board: at(to.board()) } : {}),
        runs: at(to.work({ kind: 'runs' })),
        ...(views.length ? { sessions: at(to.work({ kind: 'sessions' })) } : {}),
      },
      knowledge: { href: at(to.memory()) },
      more: [
        // Your experts of all your computers (0.39), as Agents is on a computer's page.
        link('Agents', at(to.agents()), page === 'agents' || page === 'expert'),
        // What the team finished (0.37): none for someone in no team.
        ...(inTeam ? [link('Results', at(to.results()), page === 'results')] : []),
        link('Search', at(to.search()), page === 'search'),
      ],
    },
    projects: shown,
    ...(shown.length < all.length ? { allProjects: at(to.projects()) } : {}),
    footer: {
      ...(views.length ? { computers: shellComputers(views, here) } : {}),
      // The people of your teams and their MyPis (0.35): none for someone in no team.
      ...(inTeam || PEOPLE.includes(page)
        ? { people: link('People', at(to.people()), PEOPLE.includes(page)) }
        : {}),
      team: link('Teams', at(to.teams()), page === 'teams' || page === 'team'),
      docs: link('Help', '/docs'),
      ...(me?.user.operator
        ? { other: [link('Operator', at(to.operator()), page === 'operator')] }
        : {}),
      ...(me ? { account: link(me.user.name, at(to.account()), page === 'account') } : {}),
    },
    chips: today?.working ? { running: today.working } : {},
    current,
  };
}
