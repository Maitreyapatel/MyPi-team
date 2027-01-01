// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Hash routes: the server answers every /app/... path with the same page, so the place inside the
// app lives after the #. Pure functions, tested in tests/dashboard.
import type { WorkFilter } from '../../../vendor/mypi-client/packages/shared/src/types.js';
import {
  AGENT_NAME,
  STATE_WORDS,
  WORK_KINDS,
} from '../../../vendor/mypi-client/apps/web/src/work/list.js';

/** Work's filters, as the client's Work has them (`work/parts.tsx`): what, whose and which project. */
export type WorkChoice = WorkFilter & { project?: string };
/** A project's page (0.29): Overview (no name in the address), Work, Knowledge and Settings. */
export type ProjectTab = 'overview' | 'work' | 'knowledge' | 'settings';
export type NoteFilter = 'active' | 'held' | 'retired' | 'all';
export const PROJECT_TABS: readonly ProjectTab[] = ['overview', 'work', 'knowledge', 'settings'];
/** A project's tabs until 0.29, and where each one's content is now. */
const PROJECT_TAB_WAS: Record<string, ProjectTab> = {
  notes: 'knowledge',
  sessions: 'work',
  research: 'work',
  people: 'settings',
  activity: 'overview',
};
/** `about`: notes about you, in your private workspace. `handbook`: a team's handbook. */
export type TeamTab = 'projects' | 'about' | 'handbook' | 'people' | 'invites' | 'settings';
export const TEAM_TABS: readonly TeamTab[] = [
  'projects',
  'about',
  'handbook',
  'people',
  'invites',
  'settings',
];
export type AccountTab = 'profile' | 'security' | 'computers' | 'invites' | 'data';
export const ACCOUNT_TABS: readonly AccountTab[] = [
  'profile',
  'security',
  'computers',
  'invites',
  'data',
];
export const NOTE_FILTERS: readonly NoteFilter[] = ['active', 'held', 'retired', 'all'];

/** Whose results, over which time: the last week that is over (1), or the last 4 or 12. One project, or all. */
export interface ResultsAsk {
  team?: string | undefined;
  weeks: 1 | 4 | 12;
  project?: string | undefined;
}

export type Route =
  | { page: 'home' }
  | {
      page: 'project';
      id: string;
      tab: ProjectTab;
      /** Knowledge: which notes, and the words searched for. */
      status: NoteFilter;
      q: string;
      /** Knowledge (0.22): one topic ('' for the unsorted), as one of your computers groups them. */
      topic: string | null;
      computer: string;
      /** Knowledge (0.30): what the project's runs tried, in place of the notes (`?show=tried`). */
      tried: boolean;
      /** Work: its filters (the project is fixed), and the result that is open, if any. */
      work: WorkChoice;
      run: string | null;
      /** Knowledge (0.34): one note on a page of its own (`knowledge/<uid>`), if any. */
      note: string | null;
      /** Overview: every change, not only the latest. */
      activity: boolean;
    }
  | { page: 'projects' }
  /** Your memory across your computers (0.22): the overview, your session history, kept notes. */
  | { page: 'memory' }
  | { page: 'memory-history'; project: string; q: string }
  | { page: 'memory-kept' }
  | { page: 'teams' }
  | { page: 'team'; team: string; tab: TeamTab }
  /** People (0.35): who is in your teams, one of them, a thread with them, and your own MyPi. */
  | { page: 'people' }
  | { page: 'person'; person: string }
  | { page: 'thread'; thread: string }
  | { page: 'your-mypi' }
  /** Your experts (0.39), of all your computers; of one project when `project` names its key. */
  | { page: 'agents'; project: string | null }
  /** One expert that the server keeps, by its record's uid. */
  | { page: 'expert'; uid: string }
  | { page: 'search'; q: string }
  | { page: 'account'; tab: AccountTab }
  | { page: 'operator' }
  /**
   * The board of your teams (0.36), or what is not on it: goals set aside and done ones, and the runs that Work's Team
   * side had until then.
   */
  | { page: 'board'; show?: 'older' | 'results' }
  | { page: 'goal'; goal: string }
  /** What a team finished, and whether it was checked (0.37). Without a team, the one that was open last. */
  | ({ page: 'results' } & ResultsAsk)
  /** Work (0.29): the runs of every project and the sessions of every computer, filtered. */
  | ({ page: 'work' } & WorkChoice)
  /**
   * A run Today lists (0.28): `<project>/<record uid>` for a result on this server, or
   * `<computer link>:<task>` for a run on a computer. It opens the page that has the run.
   */
  | { page: 'research'; ref: string }
  | { page: 'missing' };

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
const MISSING: Route = { page: 'missing' };
// Watches (0.31) stay on their computer, so the list here has none, and no such filter.
const KINDS: readonly string[] = WORK_KINDS.map(([kind]) => kind).filter((k) => k !== 'watches');
const AGENTS: readonly string[] = Object.keys(AGENT_NAME);
const STATES: readonly string[] = STATE_WORDS;
/** Work's filters in an address, as the client reads them; what it does not know is left out. */
function workChoice(query: URLSearchParams, project: boolean): WorkChoice {
  const one = (name: string, known: readonly string[]) => {
    const value = query.get(name) ?? '';
    return known.includes(value) ? value : undefined;
  };
  const kind = one('kind', KINDS) as WorkChoice['kind'];
  const agent = one('agent', AGENTS) as WorkChoice['agent'];
  const state = one('state', STATES) as WorkChoice['state'];
  const where = project ? query.get('project') : null;
  return {
    ...(kind && { kind }),
    ...(agent && { agent }),
    ...(state && { state }),
    ...(where && { project: where }),
  };
}

/** A project's route at a tab, with nothing chosen. */
const projectRoute = (id: string, tab: ProjectTab): Extract<Route, { page: 'project' }> => ({
  page: 'project',
  id,
  tab,
  status: 'active',
  q: '',
  topic: null,
  computer: '',
  tried: false,
  work: {},
  run: null,
  note: null,
  activity: false,
});
/** The route for a location hash such as `#/p/p_1/knowledge?status=held`. */
export function parseRoute(hash: string): Route {
  const text = hash.replace(/^#/, '');
  const at = text.indexOf('?');
  const path = at < 0 ? text : text.slice(0, at);
  const query = new URLSearchParams(at < 0 ? '' : text.slice(at + 1));
  const parts = path.split('/').filter(Boolean).map(decode);
  const [first, second, third, fourth] = parts;
  if (!first) return { page: 'home' };
  // Every project: the client's address for its list (0.29) opens the dashboard's.
  if (first === 'p' && !second) return { page: 'projects' };
  if (first === 'p' && second) {
    // An old tab's name opens where its content is now; `research/<uid>` is still one result,
    // and `knowledge/<uid>` one note. Overview is the page itself: its name is in no address.
    const name = third ?? '';
    const tab: ProjectTab | undefined = !third
      ? 'overview'
      : name !== 'overview' && PROJECT_TABS.includes(name as ProjectTab)
        ? (name as ProjectTab)
        : Object.hasOwn(PROJECT_TAB_WAS, name)
          ? PROJECT_TAB_WAS[name]
          : undefined;
    if (!tab || parts.length > (name === 'research' || name === 'knowledge' ? 4 : 3))
      return MISSING;
    // One note: its address has nothing more.
    if (name === 'knowledge' && fourth) return { ...projectRoute(second, tab), note: fourth };
    // What was tried has the client's address, and none of the notes' filters.
    const tried = tab === 'knowledge' && query.get('show') === 'tried';
    const knowledge = tab === 'knowledge' && !tried;
    const status = (query.get('status') ?? 'active') as NoteFilter;
    const work: WorkChoice = tab === 'work' ? workChoice(query, false) : {};
    // The old Runs and Sessions tabs open Work with that kind chosen.
    if (name === 'research' && !fourth) work.kind ??= 'runs';
    if (name === 'sessions') work.kind ??= 'sessions';
    return {
      page: 'project',
      id: second,
      tab,
      status: knowledge && NOTE_FILTERS.includes(status) ? status : 'active',
      q: knowledge ? (query.get('q') ?? '').trim() : '',
      topic: knowledge ? query.get('topic') : null,
      computer: knowledge ? (query.get('computer') ?? '') : '',
      tried,
      work,
      run: name === 'research' && fourth ? fourth : null,
      note: null,
      activity: name === 'activity',
    };
  }
  if (first === 'memory' && parts.length <= 2) {
    if (!second) return { page: 'memory' };
    if (second === 'kept') return { page: 'memory-kept' };
    if (second === 'history')
      return {
        page: 'memory-history',
        project: query.get('project') ?? '',
        q: (query.get('q') ?? '').trim(),
      };
    return MISSING;
  }
  if (first === 't' && second && parts.length <= 3) {
    const tab = (third ?? 'projects') as TeamTab;
    return TEAM_TABS.includes(tab) ? { page: 'team', team: second, tab } : MISSING;
  }
  // People, threads and Your MyPi (0.35), at the client's addresses. Your MyPi has tabs there, and
  // one page here.
  if (first === 'people' && parts.length <= 2)
    return second ? { page: 'person', person: second } : { page: 'people' };
  if (first === 'threads' && parts.length <= 2)
    return second ? { page: 'thread', thread: second } : { page: 'people' };
  if (first === 'you' && second === 'agent' && parts.length <= 3) return { page: 'your-mypi' };
  // Agents (0.39), at the client's addresses: one expert by its record's uid, never a number of one computer.
  if (first === 'agents' && parts.length <= 2) {
    if (second) return /^x_/.test(second) ? { page: 'expert', uid: second } : MISSING;
    return { page: 'agents', project: query.get('project') || null };
  }
  // The board (0.36), at the client's addresses. A goal's id begins with `g_`, so it is neither of the two words.
  if (first === 'board' && parts.length <= 2) {
    if (!second) return { page: 'board' };
    return second === 'older' || second === 'results'
      ? { page: 'board', show: second }
      : { page: 'goal', goal: second };
  }
  if (first === 'results' && parts.length <= 2) {
    const weeks = Number(query.get('weeks'));
    const project = query.get('project');
    return {
      page: 'results',
      ...(second ? { team: second } : {}),
      weeks: weeks === 1 || weeks === 12 ? weeks : 4,
      ...(project ? { project } : {}),
    };
  }
  if (first === 'research' && second && parts.length === 2)
    return { page: 'research', ref: second };
  if (first === 'account' && parts.length <= 2) {
    const tab = (second ?? 'profile') as AccountTab;
    return ACCOUNT_TABS.includes(tab) ? { page: 'account', tab } : MISSING;
  }
  if (parts.length > 1) return MISSING;
  if (first === 'projects') return { page: 'projects' };
  if (first === 'teams') return { page: 'teams' };
  if (first === 'search') return { page: 'search', q: (query.get('q') ?? '').trim() };
  if (first === 'operator') return { page: 'operator' };
  // Until 0.36 the runs of your teams were a side of Work: the board has them.
  if (first === 'work')
    return query.get('who') === 'team'
      ? { page: 'board' }
      : { page: 'work', ...workChoice(query, true) };
  // Until 0.29 the sessions had a list of their own: Work has them.
  if (first === 'sessions') return { page: 'work', kind: 'sessions' };
  return MISSING;
}
/**
 * Where an older address leads now, for the address bar; null for one that did not move. A project's
 * old tabs, the Sessions list and the client's `#/p` (0.29), and Work's Team side (0.36).
 */
export function movedTo(hash: string): string | null {
  const [address = '', search] = hash.replace(/^#/, '').split('?');
  const path = address.replace(/\/+$/, '');
  const old =
    /^\/p\/[^/]+\/(notes|sessions|research|people)$/.test(path) ||
    path === '/sessions' ||
    path === '/p' ||
    (path === '/work' && new URLSearchParams(search).get('who') === 'team');
  return old ? href(parseRoute(hash)) : null;
}

const withQuery = (path: string, values: Record<string, string | undefined>) => {
  const query = new URLSearchParams(
    Object.entries(values).filter((entry): entry is [string, string] => !!entry[1]),
  );
  const text = query.toString();
  return text ? `${path}?${text}` : path;
};
const seg = encodeURIComponent;
/** Work's filters as the end of an address, in the client's order. */
const workQuery = (path: string, choice: WorkChoice) =>
  withQuery(path, {
    kind: choice.kind,
    agent: choice.agent,
    state: choice.state,
    project: choice.project,
  });

/** A computer's own page (another document), at one of its places: `computerPage(id, '#/…')`. */
export const computerPage = (link: string, hash = '#/') =>
  `/app/computer/${encodeURIComponent(link)}${hash}`;
/** Where this browser pairs with a computer (another document). */
export const pairPage = (link: string) => `/app/pair?for=${encodeURIComponent(link)}`;
/** Where a run that Today lists is: its result here, or its page on the computer that runs it. */
export function researchTarget(ref: string): string | null {
  const slash = ref.indexOf('/');
  if (slash > 0) return to.run(ref.slice(0, slash), ref.slice(slash + 1));
  const colon = ref.indexOf(':');
  if (colon > 0)
    return computerPage(
      ref.slice(0, colon),
      `#/research/${encodeURIComponent(ref.slice(colon + 1))}`,
    );
  return null;
}
/** Links to each place in the app. */
export const to = {
  home: () => '#/',
  /** A project's page, at a tab (its Overview without one). */
  project: (id: string, tab: ProjectTab = 'overview') =>
    tab === 'overview' ? `#/p/${seg(id)}` : `#/p/${seg(id)}/${tab}`,
  /** A project's Knowledge: its notes, with a filter, words, one topic and one computer's topics. */
  notes: (
    id: string,
    status: NoteFilter = 'active',
    q = '',
    topic: string | null = null,
    computer = '',
  ) => {
    const path = withQuery(`#/p/${seg(id)}/knowledge`, {
      status: status === 'active' ? '' : status,
      q,
      computer,
    });
    // A topic of '' (the unsorted) is kept in the address.
    return topic === null ? path : `${path}${path.includes('?') ? '&' : '?'}topic=${seg(topic)}`;
  },
  /** A project's Knowledge with what its runs tried (0.30), at the client's address for it. */
  tried: (id: string) => `#/p/${seg(id)}/knowledge?show=tried`,
  /** A project's Work tab, with its filters. */
  projectWork: (id: string, { project: _project, ...choice }: WorkChoice = {}) =>
    workQuery(`#/p/${seg(id)}/work`, choice),
  /** A project's Overview with every change, not only the latest. */
  activity: (id: string) => `#/p/${seg(id)}/activity`,
  memory: () => '#/memory',
  history: (project = '', q = '') => withQuery('#/memory/history', { project, q }),
  kept: () => '#/memory/kept',
  run: (id: string, uid: string) => `#/p/${seg(id)}/research/${seg(uid)}`,
  /** One note, on a page of its own (0.34): a rule from a review links here. */
  note: (id: string, uid: string) => `#/p/${seg(id)}/knowledge/${seg(uid)}`,
  projects: () => '#/projects',
  /** Work: runs and sessions, with the client's filters. */
  work: (choice: WorkChoice = {}) => workQuery('#/work', choice),
  /** The board of your teams (0.36), what is not on it, and one goal. */
  board: (show?: 'older' | 'results') => `#/board${show ? `/${show}` : ''}`,
  goal: (id: string) => `#/board/${seg(id)}`,
  /** A team's results (0.37), over the last 4 weeks unless it says otherwise. */
  results: ({ team, weeks = 4, project }: Partial<ResultsAsk> = {}) =>
    withQuery(`#/results${team ? `/${seg(team)}` : ''}`, {
      weeks: weeks === 4 ? '' : String(weeks),
      project,
    }),
  teams: () => '#/teams',
  team: (team: string, tab: TeamTab = 'projects') =>
    tab === 'projects' ? `#/t/${seg(team)}` : `#/t/${seg(team)}/${tab}`,
  people: () => '#/people',
  /** Your experts (0.39), of one project when given its key, and one of them. */
  agents: (project?: string | null) => withQuery('#/agents', { project: project ?? undefined }),
  expert: (uid: string) => `#/agents/${seg(uid)}`,
  person: (id: string) => `#/people/${seg(id)}`,
  thread: (id: string) => `#/threads/${seg(id)}`,
  yourMyPi: () => '#/you/agent',
  search: (q = '') => withQuery('#/search', { q }),
  account: (tab: AccountTab = 'profile') => (tab === 'profile' ? '#/account' : `#/account/${tab}`),
  operator: () => '#/operator',
  research: (ref: string) => `#/research/${seg(ref)}`,
};
/** The link that leads back to a route (parseRoute(href(route)) gives the same route). */
export function href(route: Route): string {
  switch (route.page) {
    case 'home':
    case 'missing':
      return to.home();
    case 'project':
      switch (route.tab) {
        case 'knowledge':
          if (route.note) return to.note(route.id, route.note);
          return route.tried
            ? to.tried(route.id)
            : to.notes(route.id, route.status, route.q, route.topic, route.computer);
        case 'work':
          return route.run ? to.run(route.id, route.run) : to.projectWork(route.id, route.work);
        case 'overview':
          return route.activity ? to.activity(route.id) : to.project(route.id);
        default:
          return to.project(route.id, route.tab);
      }
    case 'projects':
      return to.projects();
    case 'work': {
      const { page: _page, ...choice } = route;
      return to.work(choice);
    }
    case 'board':
      return to.board(route.show);
    case 'goal':
      return to.goal(route.goal);
    case 'results':
      return to.results(route);
    case 'memory':
      return to.memory();
    case 'memory-history':
      return to.history(route.project, route.q);
    case 'memory-kept':
      return to.kept();
    case 'teams':
      return to.teams();
    case 'team':
      return to.team(route.team, route.tab);
    case 'people':
      return to.people();
    case 'person':
      return to.person(route.person);
    case 'thread':
      return to.thread(route.thread);
    case 'your-mypi':
      return to.yourMyPi();
    case 'agents':
      return to.agents(route.project);
    case 'expert':
      return to.expert(route.uid);
    case 'search':
      return to.search(route.q);
    case 'account':
      return to.account(route.tab);
    case 'operator':
      return to.operator();
    case 'research':
      return to.research(route.ref);
  }
}
