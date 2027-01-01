// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import {
  computerPage,
  href,
  movedTo,
  parseRoute,
  researchTarget,
  to,
  type Route,
} from '../../apps/dashboard/src/routes.js';

const project = (extra: Partial<Extract<Route, { page: 'project' }>> = {}): Route => ({
  page: 'project',
  id: 'p_1',
  tab: 'overview',
  status: 'active',
  q: '',
  topic: null,
  computer: '',
  tried: false,
  work: {},
  run: null,
  note: null,
  activity: false,
  ...extra,
});
const knowledge = (extra: Partial<Extract<Route, { page: 'project' }>> = {}) =>
  project({ tab: 'knowledge', ...extra });

describe('dashboard routes', () => {
  it('reads each place in the app from the hash', () => {
    expect(parseRoute('')).toEqual({ page: 'home' });
    expect(parseRoute('#')).toEqual({ page: 'home' });
    expect(parseRoute('#/')).toEqual({ page: 'home' });
    expect(parseRoute('#/p/p_1')).toEqual(project());
    expect(parseRoute('#/p/p_1/knowledge?status=held')).toEqual(knowledge({ status: 'held' }));
    expect(parseRoute('#/p/p_1/knowledge?q=pnpm%20install&status=all')).toEqual(
      knowledge({ status: 'all', q: 'pnpm install' }),
    );
    expect(parseRoute('#/p/p_1/work')).toEqual(project({ tab: 'work' }));
    expect(parseRoute('#/p/p_1/work?kind=sessions&agent=codex&state=running')).toEqual(
      project({ tab: 'work', work: { kind: 'sessions', agent: 'codex', state: 'running' } }),
    );
    expect(parseRoute('#/p/p_1/settings')).toEqual(project({ tab: 'settings' }));
    // 0.30: what the runs tried, at the client's address; the notes' filters do not apply there.
    expect(parseRoute('#/p/p_1/knowledge?show=tried')).toEqual(knowledge({ tried: true }));
    expect(parseRoute('#/p/p_1/knowledge?show=tried&status=held&q=x')).toEqual(
      knowledge({ tried: true }),
    );
    expect(parseRoute('#/p/p_1/knowledge?show=how')).toEqual(knowledge());
    expect(parseRoute('#/p/p_1/work?show=tried')).toEqual(project({ tab: 'work' }));
    expect(parseRoute('#/p/p_1/activity')).toEqual(project({ activity: true }));
    expect(parseRoute('#/t/lighthouse')).toEqual({
      page: 'team',
      team: 'lighthouse',
      tab: 'projects',
    });
    expect(parseRoute('#/t/lighthouse/invites')).toEqual({
      page: 'team',
      team: 'lighthouse',
      tab: 'invites',
    });
    // 0.20: notes about you in your private workspace, and a team's handbook.
    expect(parseRoute('#/t/me/about')).toEqual({ page: 'team', team: 'me', tab: 'about' });
    expect(parseRoute(to.team('lighthouse', 'handbook'))).toEqual({
      page: 'team',
      team: 'lighthouse',
      tab: 'handbook',
    });
    expect(parseRoute('#/t/lighthouse/nope')).toEqual({ page: 'missing' });
    expect(parseRoute('#/projects')).toEqual({ page: 'projects' });
    expect(parseRoute('#/teams')).toEqual({ page: 'teams' });
    expect(parseRoute('#/account/invites')).toEqual({ page: 'account', tab: 'invites' });
    expect(parseRoute('#/search?q=port')).toEqual({ page: 'search', q: 'port' });
    expect(parseRoute('#/search')).toEqual({ page: 'search', q: '' });
    expect(parseRoute('#/account')).toEqual({ page: 'account', tab: 'profile' });
    expect(parseRoute('#/operator')).toEqual({ page: 'operator' });
  });

  it('0.39: Agents, one project’s experts and one expert, at the client’s addresses', () => {
    expect(parseRoute('#/agents')).toEqual({ page: 'agents', project: null });
    expect(parseRoute('#/agents?project=p_1')).toEqual({ page: 'agents', project: 'p_1' });
    expect(parseRoute('#/agents/x_0a1b2c3d4e5f6a7b')).toEqual({
      page: 'expert',
      uid: 'x_0a1b2c3d4e5f6a7b',
    });
    // A number is one computer's own: it opens on that computer's page, never here.
    for (const hash of ['#/agents/12', '#/agents/x_1/more'])
      expect(parseRoute(hash)).toEqual({ page: 'missing' });
    for (const route of [
      { page: 'agents', project: null },
      { page: 'agents', project: 'p_1/2' },
      { page: 'expert', uid: 'x_1' },
    ] as const)
      expect(parseRoute(href(route))).toEqual(route);
  });

  it('0.35: People, a teammate, a thread and Your MyPi, at the client’s addresses', () => {
    expect(parseRoute('#/people')).toEqual({ page: 'people' });
    expect(parseRoute('#/people/u_ben')).toEqual({ page: 'person', person: 'u_ben' });
    expect(parseRoute('#/threads/th_1')).toEqual({ page: 'thread', thread: 'th_1' });
    // A thread's address without the thread, as the client reads it.
    expect(parseRoute('#/threads')).toEqual({ page: 'people' });
    // Your MyPi has tabs on a computer, and one page here.
    for (const hash of ['#/you/agent', '#/you/agent/team', '#/you/agent/did'])
      expect(parseRoute(hash)).toEqual({ page: 'your-mypi' });
    for (const hash of ['#/people/u_ben/more', '#/threads/th_1/more', '#/you'])
      expect(parseRoute(hash)).toEqual({ page: 'missing' });
    for (const route of [
      { page: 'people' },
      { page: 'person', person: 'u_a/b' },
      { page: 'thread', thread: 'th_1' },
      { page: 'your-mypi' },
    ] as const)
      expect(parseRoute(href(route))).toEqual(route);
    expect(computerPage('L1', to.thread('th_1'))).toBe('/app/computer/L1#/threads/th_1');
  });

  it('0.22: Memory, your session history and kept notes, and notes by topic', () => {
    expect(parseRoute('#/memory')).toEqual({ page: 'memory' });
    expect(parseRoute('#/memory/kept')).toEqual({ page: 'memory-kept' });
    expect(parseRoute('#/memory/history?project=p_1&q=gripper')).toEqual({
      page: 'memory-history',
      project: 'p_1',
      q: 'gripper',
    });
    expect(parseRoute('#/memory/nope')).toEqual({ page: 'missing' });
    // A topic, the unsorted ('' is kept), and one computer's topics.
    for (const route of [
      knowledge({ topic: 'Build and release' }),
      knowledge({ topic: '' }),
      knowledge({ topic: 'Tests', computer: 't_1' }),
      knowledge({ computer: 't_1' }),
      knowledge({ topic: 'Tests', status: 'all', q: 'x' }),
      { page: 'memory-history', project: '', q: '' } as Route,
      { page: 'memory-history', project: 'p_1', q: 'gripper' } as Route,
      { page: 'memory-kept' } as Route,
    ])
      expect(parseRoute(href(route))).toEqual(route);
    expect(to.notes('p_1', 'active', '', '')).toBe('#/p/p_1/knowledge?topic=');
  });

  it('opens a run result whose id holds a colon, under Work', () => {
    const uid = 'u_Ab-9:r_imports';
    const link = to.run('p_1', uid);
    expect(link).toBe('#/p/p_1/research/u_Ab-9%3Ar_imports');
    expect(parseRoute(link)).toEqual(project({ tab: 'work', run: uid }));
    expect(movedTo(link)).toBeNull();
  });

  it('0.34: opens one note on a page of its own, under Knowledge', () => {
    const uid = 'rule-800-1-AbC_9-xYz0';
    const link = to.note('p_1', uid);
    expect(link).toBe('#/p/p_1/knowledge/rule-800-1-AbC_9-xYz0');
    expect(parseRoute(link)).toEqual(knowledge({ note: uid }));
    expect(href(parseRoute(link))).toBe(link);
    expect(movedTo(link)).toBeNull();
    // A note's id may hold a colon; the page has no filters.
    expect(parseRoute('#/p/p_1/knowledge/a%3Ab?status=held&q=x')).toEqual(
      knowledge({ note: 'a:b' }),
    );
  });

  it('treats an unknown filter as the default and keeps filters off other tabs', () => {
    expect(parseRoute('#/p/p_1/knowledge?status=everything')).toEqual(knowledge());
    expect(parseRoute('#/p/p_1/settings?status=held&q=x&kind=runs')).toEqual(
      project({ tab: 'settings' }),
    );
    expect(parseRoute('#/work?kind=everything&agent=robot&state=asleep&who=all')).toEqual({
      page: 'work',
    });
    // A project's Work has its project already: no other project, and no team switch.
    expect(parseRoute('#/p/p_1/work?project=p_2&who=team')).toEqual(project({ tab: 'work' }));
    // A computer's watches (0.31) stay there: Work here has no such kind.
    expect(parseRoute('#/work?kind=watches')).toEqual({ page: 'work' });
    expect(parseRoute('#/p/p_1/work?kind=watches')).toEqual(project({ tab: 'work' }));
  });

  it('0.29: Work, with the filters in the address as the client has them', () => {
    expect(parseRoute('#/work')).toEqual({ page: 'work' });
    expect(
      parseRoute('#/work?kind=optimize&agent=claude-code&state=needs+you&project=p_1'),
    ).toEqual({
      page: 'work',
      kind: 'optimize',
      agent: 'claude-code',
      state: 'needs you',
      project: 'p_1',
    });
    expect(to.projectWork('p_1', { kind: 'sessions' })).toBe('#/p/p_1/work?kind=sessions');
  });

  it('0.37: the results of a team, over the last 4 weeks unless it says otherwise', () => {
    expect(parseRoute('#/results')).toEqual({ page: 'results', weeks: 4 });
    expect(parseRoute('#/results/acme?weeks=1&project=p_1')).toEqual({
      page: 'results',
      team: 'acme',
      weeks: 1,
      project: 'p_1',
    });
    expect(parseRoute('#/results/acme?weeks=7')).toMatchObject({ weeks: 4 });
    expect(parseRoute('#/results/acme/more')).toEqual({ page: 'missing' });
    // The runs of a team keep their address on the board.
    expect(parseRoute('#/board/results')).toEqual({ page: 'board', show: 'results' });
  });
  it("0.36: the board, a goal on it, and what is not on it; Work's Team side leads to the board", () => {
    expect(parseRoute('#/board')).toEqual({ page: 'board' });
    expect(parseRoute('#/board/older')).toEqual({ page: 'board', show: 'older' });
    expect(parseRoute('#/board/results')).toEqual({ page: 'board', show: 'results' });
    expect(parseRoute('#/board/g_0-Zz')).toEqual({ page: 'goal', goal: 'g_0-Zz' });
    expect(parseRoute('#/board/g_1/more')).toEqual({ page: 'missing' });
    for (const old of ['#/work?who=team', '#/work?kind=runs&who=team&state=done']) {
      expect(parseRoute(old), old).toEqual({ page: 'board' });
      expect(movedTo(old), old).toBe('#/board');
    }
    for (const own of ['#/work', '#/work?kind=runs', '#/work?who=me', '#/board', '#/board/g_1'])
      expect(movedTo(own), own).toBeNull();
    // Only the list of everything had that side.
    expect(movedTo('#/p/p_1/work?who=team')).toBeNull();
  });

  it('opens every address from before 0.29 where its content is now, and says where', () => {
    const moved: [string, Route, string][] = [
      ['#/p/p_1/notes', knowledge(), '#/p/p_1/knowledge'],
      ['#/p/p_1/notes?status=held', knowledge({ status: 'held' }), '#/p/p_1/knowledge?status=held'],
      [
        '#/p/p_1/notes?topic=Tests&computer=t_1',
        knowledge({ topic: 'Tests', computer: 't_1' }),
        '#/p/p_1/knowledge?computer=t_1&topic=Tests',
      ],
      [
        '#/p/p_1/research',
        project({ tab: 'work', work: { kind: 'runs' } }),
        '#/p/p_1/work?kind=runs',
      ],
      [
        '#/p/p_1/sessions',
        project({ tab: 'work', work: { kind: 'sessions' } }),
        '#/p/p_1/work?kind=sessions',
      ],
      ['#/p/p_1/people', project({ tab: 'settings' }), '#/p/p_1/settings'],
      ['#/sessions', { page: 'work', kind: 'sessions' }, '#/work?kind=sessions'],
      ['#/p', { page: 'projects' }, '#/projects'],
    ];
    for (const [old, route, now] of moved) {
      expect(parseRoute(old), old).toEqual(route);
      expect(movedTo(old), old).toBe(now);
    }
    // Places that did not move stay as they are.
    for (const hash of ['#/', '#/p/p_1', '#/p/p_1/activity', '#/work?kind=runs', '#/projects'])
      expect(movedTo(hash), hash).toBeNull();
    // The addresses a computer's page builds for the dashboard (0.29) open here.
    expect(parseRoute('#/p/p_9')).toEqual(project({ id: 'p_9' }));
    expect(parseRoute('#/teams')).toEqual({ page: 'teams' });
  });

  it('says "missing" for places that do not exist', () => {
    for (const hash of [
      '#/nothing',
      '#/p/p_1/overview',
      '#/p/p_1/nope',
      '#/p/p_1/constructor',
      '#/p/p_1/notes/extra',
      '#/p/p_1/work/extra',
      '#/p/p_1/research/a/b',
      '#/p/p_1/knowledge/a/b',
      '#/p/p_1/settings/a',
      '#/work/runs',
      '#/t',
      '#/t/a/b',
      '#/account/extra',
      '#/memories/note/12',
    ])
      expect(parseRoute(hash), hash).toEqual({ page: 'missing' });
  });

  it('does not throw on a badly encoded address', () => {
    expect(parseRoute('#/t/%E0%A4%A')).toEqual({ page: 'team', team: '%E0%A4%A', tab: 'projects' });
  });

  it('builds links that lead back to the same route', () => {
    const routes: Route[] = [
      { page: 'home' },
      project(),
      knowledge(),
      knowledge({ status: 'retired' }),
      knowledge({ q: 'two words & more' }),
      knowledge({ status: 'held', q: 'x' }),
      knowledge({ tried: true }),
      project({ tab: 'work' }),
      project({ tab: 'work', work: { kind: 'build', agent: 'pi', state: 'done' } }),
      project({ tab: 'work', run: 'u_1:task/7' }),
      project({ tab: 'settings' }),
      project({ activity: true }),
      project({ id: 'odd id/with?marks' }),
      { page: 'work' },
      { page: 'work', kind: 'sessions', agent: 'codex', state: 'stopped', project: 'git:ab/c' },
      { page: 'work', state: 'running' },
      { page: 'board' },
      { page: 'board', show: 'older' },
      { page: 'board', show: 'results' },
      { page: 'goal', goal: 'g_a/b' },
      { page: 'results', weeks: 4 },
      { page: 'results', team: 'a/b', weeks: 12, project: 'p_1' },
      { page: 'team', team: 'harbour-crew', tab: 'projects' },
      { page: 'search', q: 'a b?c=d' },
      { page: 'account', tab: 'profile' },
      { page: 'operator' },
      { page: 'research', ref: 'L1:t_1' },
      { page: 'research', ref: 'p_1/u_1:t/7' },
    ];
    for (const route of routes) expect(parseRoute(href(route)), href(route)).toEqual(route);
  });

  it('keeps the default links short', () => {
    expect(to.project('p_1')).toBe('#/p/p_1');
    expect(to.notes('p_1')).toBe('#/p/p_1/knowledge');
    expect(to.notes('p_1', 'held')).toBe('#/p/p_1/knowledge?status=held');
    expect(to.notes('p_1', 'active', 'port')).toBe('#/p/p_1/knowledge?q=port');
    expect(to.tried('p_1')).toBe('#/p/p_1/knowledge?show=tried');
    expect(to.work()).toBe('#/work');
    expect(to.projectWork('p_1')).toBe('#/p/p_1/work');
    expect(to.search('')).toBe('#/search');
  });

  it("leads from a run on Today to its result here, or to its computer's page (0.28)", () => {
    expect(parseRoute('#/research/L1%3At_1')).toEqual({ page: 'research', ref: 'L1:t_1' });
    expect(parseRoute(to.research('p_1/u_1:t_1'))).toEqual({
      page: 'research',
      ref: 'p_1/u_1:t_1',
    });
    expect(parseRoute('#/research')).toEqual({ page: 'missing' });
    expect(researchTarget('p_1/u_1:t_1')).toBe(to.run('p_1', 'u_1:t_1'));
    expect(researchTarget('L1:t_1')).toBe('/app/computer/L1#/research/t_1');
    expect(computerPage('a b')).toBe('/app/computer/a%20b#/');
  });
});
