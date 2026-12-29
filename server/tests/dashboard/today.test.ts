// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import type {
  HomeRun,
  TodayFeed,
  TodayItem,
  TodayRunning,
} from '../../vendor/mypi-client/packages/shared/src/types.js';
import type { SessionView } from '../../vendor/mypi-protocol/src/sessions.js';
import { kindLabel } from '../../vendor/mypi-client/apps/web/src/today/feed.js';
import { mergeToday, type ComputerToday } from '../../apps/dashboard/src/today/merge.js';
import { researchTarget } from '../../apps/dashboard/src/routes.js';

// Today on the dashboard: the server's items and two computers' own, as one list.
const item = (id: string, extra: Partial<TodayItem> = {}): TodayItem => ({
  id,
  kind: id.split(':')[0] as TodayItem['kind'],
  title: `Item ${id}`,
  at: 1000,
  href: '#/memories/all',
  actions: [],
  ...extra,
});
const ok = (route: string) => ({ label: 'OK it', route, body: { id: 12 } });
const run = (id: string, extra: Partial<HomeRun> = {}): HomeRun => ({
  id,
  name: `Run ${id}`,
  kind: 'optimize',
  state: 'done',
  metricName: 'ms',
  direction: 'minimize',
  baseline: 10,
  best: 8,
  experiments: 4,
  kept: 1,
  maxExperiments: 10,
  openQuestions: 0,
  verdict: null,
  focus: null,
  spark: [],
  ...extra,
});
const working = (id: string, extra: Partial<TodayRunning> = {}): TodayRunning => ({
  id,
  kind: 'run',
  title: `Working ${id}`,
  state: 'running',
  at: 2000,
  href: `#/research/${id.slice(4)}`,
  ...extra,
});
const feed = (extra: Partial<TodayFeed> = {}): TodayFeed => ({
  needs: [],
  running: [],
  since: {
    at: 500,
    summary: null,
    runs: [],
    findings: [],
    memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
  },
  start: null,
  ...extra,
});
const computer = (link: string, today: TodayFeed | null, extra: Partial<ComputerToday> = {}) => ({
  link,
  name: `Computer ${link}`,
  today,
  can: () => true,
  ...extra,
});

// The server knows the teammate's note, one that was dismissed on the computers, a comment, a
// failed run a computer also lists and one it does not, Ann's run at work and a teammate's.
const cloud = feed({
  needs: [
    item('held:n1', {
      project: { name: 'api', scope: 'p_1' },
      href: '#/p/p_1/knowledge?status=held',
      actions: [ok('projects/p_1/notes/n1')],
    }),
    item('held:n_dismissed', { project: { name: 'api', scope: 'p_1' } }),
    item('comment:c1', { project: { name: 'web', scope: 'p_2' } }),
    item('failed:t_broke'),
    item('failed:t_elsewhere', { project: { name: 'docs', scope: 'p_3' } }),
  ],
  running: [
    working('run:t_live', { project: { name: 'api', scope: 'p_1' } }),
    working('run:u_bob:t_his'),
  ],
  since: {
    at: 500,
    summary: null,
    runs: [run('p_1/u_ann:t_fast'), run('p_1/u_bob:t_team')],
    findings: [],
    memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
  },
  offline: ['Desk'],
});
// Two computers: both hold the teammate's note; each has its own question 5.
const laptop = feed({
  needs: [
    item('held:n1', {
      project: { name: 'api', scope: '/home/ann/api' },
      href: '#/memories/note/12',
      actions: [ok('memory/ok')],
    }),
    item('question:5', { href: '#/research/t_a', actions: [ok('research/answer')] }),
    item('failed:t_broke'),
  ],
  running: [working('run:t_live', { href: '#/research/t_live' })],
  since: {
    at: 500,
    summary: { text: 'Older summary', at: 100 },
    runs: [run('t_fast')],
    attempts: { kept: 1, deadEnds: 2 },
    findings: [{ task: 't_fast', name: 'Run t_fast', text: 'Batching helps', created: 300 }],
    memory: { added: 2, changed: 1, forgot: 0, topics: 0 },
  },
});
const desktop = feed({
  needs: [
    item('held:n1', { href: '#/memories/note/40', actions: [ok('memory/ok')] }),
    item('question:5', { href: '#/research/t_b' }),
  ],
  since: {
    at: 500,
    summary: { text: 'Newer summary', at: 200 },
    runs: [],
    findings: [],
    memory: { added: 3, changed: 0, forgot: 1, topics: 1 },
  },
});
const merge = (computers: ComputerToday[], count = 2) =>
  mergeToday(cloud, computers, { me: 'u_ann', computers: count });

describe("Today on the dashboard: the server's items and each computer's, once", () => {
  const both = merge([computer('L1', laptop), computer('L2', desktop)]);
  const ids = both.feed.needs.map((n) => n.id).sort();

  it('shows an item that two computers and the server hold once, from the first computer', () => {
    expect(ids.filter((id) => id === 'held:n1')).toHaveLength(1);
    const note = both.feed.needs.find((n) => n.id === 'held:n1')!;
    expect(note.href).toBe('/app/computer/L1#/memories/note/12');
    expect(note.actions.map((a) => a.route)).toEqual(['memory/ok']);
    expect(both.from.get('held:n1')).toBe('L1');
    // With two computers, each item says which one it is on, after its project.
    expect(note.project?.name).toBe('api · Computer L1');
  });

  it("keeps each computer's own ids apart, with its link inside", () => {
    expect(ids).toContain('question:L1:5');
    expect(ids).toContain('question:L2:5');
    const second = both.feed.needs.find((n) => n.id === 'question:L2:5')!;
    expect(second.href).toBe('/app/computer/L2#/research/t_b');
    expect(both.from.get('question:L2:5')).toBe('L2');
  });

  it("leaves out the server's team records once a computer answered: it knows what was dismissed", () => {
    expect(ids).not.toContain('held:n_dismissed');
    expect(ids).not.toContain('comment:c1');
    // A failed run a computer lists shows once, as the computer's; one it does not list stays.
    expect(ids.filter((id) => id.startsWith('failed:'))).toEqual([
      'failed:L1:t_broke',
      'failed:t_elsewhere',
    ]);
    const elsewhere = both.feed.needs.find((n) => n.id === 'failed:t_elsewhere')!;
    expect(elsewhere.project?.name).toBe('docs · from the server');
    expect(both.from.get('failed:t_elsewhere')).toBeNull();
  });

  it("shows the server's copies, marked so, when no computer answered", () => {
    // A computer before 0.28 has no Today: its waiting session shows, the server's records too.
    const old = computer('L3', null, {
      sessions: [
        {
          id: 's1',
          title: 'Fix the build',
          project: { name: 'api', root: null },
          live: true,
          state: 'waiting',
          waiting: { kind: 'approval', title: 'Run npm publish?' },
          activity: 3000,
        } as SessionView,
      ],
    });
    for (const computers of [[], [old]]) {
      const alone = merge(computers, 1);
      const got = alone.feed.needs.map((n) => n.id).sort();
      expect(got).toEqual(
        expect.arrayContaining([
          'comment:c1',
          'failed:t_broke',
          'failed:t_elsewhere',
          'held:n1',
          'held:n_dismissed',
        ]),
      );
      const note = alone.feed.needs.find((n) => n.id === 'held:n1')!;
      expect(note).toMatchObject({
        href: '#/p/p_1/knowledge?status=held',
        project: { name: 'api · from the server' },
      });
      expect(alone.from.get('held:n1')).toBeNull();
    }
    const withOld = merge([old], 1);
    expect(withOld.feed.needs.find((n) => n.kind === 'approval')).toMatchObject({
      id: 'approval:L3:s1',
      title: 'Run npm publish?',
      href: '/app/computer/L3#/sessions/s1',
    });
    expect(withOld.feed.running.map((r) => r.id)).toContain('session:s1');
    // Without any computer there is nothing to tell apart: no mark.
    const nobody = mergeToday(cloud, [], { me: 'u_ann', computers: 0 });
    expect(nobody.feed.needs.find((n) => n.id === 'held:n1')!.project?.name).toBe('api');
  });

  it('offers only the actions the computer allows this browser', () => {
    const watching = merge([computer('L1', laptop, { can: () => false })]);
    expect(watching.feed.needs.find((n) => n.id === 'question:L1:5')!.actions).toEqual([]);
    expect(watching.feed.needs.find((n) => n.id === 'question:L1:5')!.href).toBe(
      '/app/computer/L1#/research/t_a',
    );
  });

  it("shows a run at work once, as the computer's, and a teammate's apart", () => {
    expect(both.feed.running.map((r) => r.id)).toEqual(['run:t_live', 'run:u_bob:t_his']);
    expect(both.feed.running[0]!.href).toBe('/app/computer/L1#/research/t_live');
    expect(both.working).toBe(2);
    expect([...both.projects.running]).toContain('api');
    expect([...both.projects.needs]).toEqual(expect.arrayContaining(['api', 'docs', 'p_3']));
  });

  it('adds up what happened since, and links each run to where it is', () => {
    const since = both.feed.since;
    expect(since.summary?.text).toBe('Newer summary');
    expect(since.attempts).toEqual({ kept: 1, deadEnds: 2 });
    expect(since.memory).toEqual({ added: 5, changed: 1, forgot: 1, topics: 1 });
    // Ann's result on the server is the laptop's run: once. Bob's shows too.
    expect(since.runs.map((r) => r.id)).toEqual(['L1:t_fast', 'p_1/u_bob:t_team']);
    expect(since.findings[0]!.task).toBe('L1:t_fast');
    expect(researchTarget('L1:t_fast')).toBe('/app/computer/L1#/research/t_fast');
    expect(researchTarget('p_1/u_bob:t_team')).toBe('#/p/p_1/research/u_bob%3At_team');
    expect(researchTarget('nothing')).toBeNull();
    expect(both.feed.offline).toEqual(['Desk']);
    expect(merge([], 2).feed.since.runs.map((r) => r.id)).toEqual([
      'p_1/u_ann:t_fast',
      'p_1/u_bob:t_team',
    ]);
  });
});

describe("0.29: a computer's addresses open where their pages are", () => {
  // Bob commented on Ann's shared run: the server knows its result, a computer only the team's page.
  const server = feed({
    needs: [
      item('comment:c_run', {
        project: { name: 'api', scope: 'p_1' },
        href: '#/p/p_1/research/u_ann%3At_fast',
      }),
    ],
  });
  const ann = feed({
    needs: [
      item('comment:c_run', { href: '#/team/run/u_ann%3At_fast' }),
      item('comment:c_gone', { href: '#/team/run/u_ann%3At_old' }),
      item('comment:c_none', { href: '#/work?who=team' }),
      item('handoff:h1', { href: '#/team' }),
      item('review:teamwide:w_1:the api listens on port 9090', {
        href: '#/memories/note/12',
      }),
      item('review:all', { href: '#/memories/all/review' }),
      item('question:7', { href: '#/research/t_a' }),
      item('held:n7', { href: '#/p/git%3A0123456789abcdef' }),
      item('approval:s1', { href: '#/sessions/s1' }),
    ],
  });
  const merged = mergeToday(server, [computer('L1', ann)], { me: 'u_ann', computers: 1 });
  const at = (id: string) => merged.feed.needs.find((n) => n.id === id)?.href;

  it("opens a team's run at its result here, or the list of them, and the team's pages at Teams", () => {
    expect(at('comment:c_run')).toBe('#/p/p_1/research/u_ann%3At_fast');
    expect(at('comment:c_gone')).toBe('#/board/results');
    // The team's runs were a side of Work until 0.36. A computer still names them so: the board has them.
    expect(at('comment:c_none')).toBe('#/board');
    expect(at('handoff:h1')).toBe('#/teams');
  });

  it("opens the rest on the computer's page, at the address it gave", () => {
    expect(at('review:L1:all')).toBe('/app/computer/L1#/memories/all/review');
    expect(at('question:L1:7')).toBe('/app/computer/L1#/research/t_a');
    expect(at('held:n7')).toBe('/app/computer/L1#/p/git%3A0123456789abcdef');
    expect(at('approval:L1:s1')).toBe('/app/computer/L1#/sessions/s1');
  });

  it('keeps the whole of a team-wide suggestion id, with the computer in it', () => {
    expect(at('review:L1:teamwide:w_1:the api listens on port 9090')).toBe(
      '/app/computer/L1#/memories/note/12',
    );
    // An id without its kind in front is kept whole, after the computer.
    const odd = mergeToday(
      feed(),
      [computer('L1', feed({ needs: [item('x', { kind: 'review' })] }))],
      {
        me: 'u_ann',
        computers: 1,
      },
    );
    expect(odd.feed.needs.map((n) => n.id)).toEqual(['review:L1:x']);
  });
});

describe("0.31: a computer's watch that got worse", () => {
  // The computer's item, as its Today gives it (daemon/home.ts): its own id and its own page.
  const body = { id: 'w_1' };
  const investigate = { label: 'Investigate it', route: 'research/watch/investigate', body };
  const fine = { label: "It's fine", route: 'research/watch/accept', body };
  const watch = feed({
    needs: [
      item('watch:w_1', {
        project: { name: 'api', scope: 'git:0123456789abcdef' },
        title: 'latency_ms got worse: 100 → 130 ms at abc1234',
        href: '#/watch/w_1',
        actions: [investigate, fine],
      }),
    ],
  });
  // What a computer offers a paired browser: with full use, its run and change routes too (the
  // two actions are class run and change); with view only, its read routes.
  const full = new Set(['today', 'research/watches', investigate.route, fine.route]);
  const viewOnly = new Set(['today', 'research/watches']);
  const merged = mergeToday(
    feed(),
    [
      computer('L1', watch, { can: (route) => full.has(route) }),
      computer('L2', watch, { can: (route) => viewOnly.has(route) }),
    ],
    { me: 'u_ann', computers: 2 },
  );
  const find = (id: string) => merged.feed.needs.find((n) => n.id === id);

  it("puts the computer's link in its id: two computers' watches stay two", () => {
    expect(merged.feed.needs.map((n) => n.id).sort()).toEqual(['watch:L1:w_1', 'watch:L2:w_1']);
    expect(merged.from.get('watch:L1:w_1')).toBe('L1');
    expect(merged.from.get('watch:L2:w_1')).toBe('L2');
    expect(find('watch:L1:w_1')).toMatchObject({
      kind: 'watch',
      project: { name: 'api · Computer L1' },
    });
    expect([...merged.projects.needs]).toContain('api');
  });

  it("opens on the computer's own page, at the watch", () => {
    expect(find('watch:L1:w_1')!.href).toBe('/app/computer/L1#/watch/w_1');
    expect(find('watch:L2:w_1')!.href).toBe('/app/computer/L2#/watch/w_1');
  });

  it('keeps the actions this browser may use there, and drops the others', () => {
    expect(find('watch:L1:w_1')!.actions).toEqual([investigate, fine]);
    expect(find('watch:L2:w_1')!.actions).toEqual([]);
    // A computer that offers one of them keeps that one.
    const one = mergeToday(
      feed(),
      [computer('L1', watch, { can: (route) => route === investigate.route })],
      { me: 'u_ann', computers: 1 },
    );
    expect(one.feed.needs[0]!.actions.map((a) => a.label)).toEqual(['Investigate it']);
  });

  it('is called a watch, and a kind the dashboard does not know yet is a thing to do', () => {
    expect(kindLabel('watch')).toBe('Watch');
    expect(kindLabel('question')).toBe('Question');
    expect(kindLabel('something-newer')).toBe('To do');
  });
});

describe("0.33: a computer's evidence items", () => {
  // As the computer's Today gives them (daemon/home.ts): the one question is answered only there.
  const question = item('evidence-question:git:0123456789abcdef', {
    kind: 'evidence-question',
    project: { name: 'api', scope: 'git:0123456789abcdef' },
    title: 'Post evidence on pull requests for api?',
    href: '#/settings',
    actions: [],
    atComputer: 'Answer it at that computer: mypi evidence choose',
  });
  const partial = item('evidence-partial:feat-x', {
    kind: 'evidence-partial',
    project: { name: 'api', scope: 'git:0123456789abcdef' },
    title: 'Evidence on pull request 12 is partial',
    href: '#/sessions/s_1',
    command: { line: 'mypi evidence', where: 'in api, on feat-x' },
  });
  const both = feed({ needs: [question, partial] });
  const merged = mergeToday(
    feed(),
    [computer('L1', both), computer('L2', feed({ needs: [question] }))],
    { me: 'u_ann', computers: 2 },
  );
  const find = (id: string) => merged.feed.needs.find((n) => n.id === id);

  it("puts the computer's link in their ids: each computer asks for itself", () => {
    expect(merged.feed.needs.map((n) => n.id).sort()).toEqual([
      'evidence-partial:L1:feat-x',
      'evidence-question:L1:git:0123456789abcdef',
      'evidence-question:L2:git:0123456789abcdef',
    ]);
    expect(merged.from.get('evidence-partial:L1:feat-x')).toBe('L1');
  });

  it('keeps the command to copy and where the question is answered', () => {
    expect(find('evidence-partial:L1:feat-x')).toMatchObject({
      command: { line: 'mypi evidence', where: 'in api, on feat-x' },
      href: '/app/computer/L1#/sessions/s_1',
    });
    expect(find('evidence-question:L2:git:0123456789abcdef')!.atComputer).toBe(
      'Answer it at that computer: mypi evidence choose',
    );
  });
});

describe('0.35: threads with teammates, on the server and on computers', () => {
  // The server's items, as `GET today` gives them: it never knows of a draft.
  const server = feed({
    needs: [
      item('ask:th_ann', {
        title: 'Ann asks: Which port?',
        detail: 'Open it to answer in your own words.',
        href: '#/threads/th_ann',
      }),
      item('answer:th_chen', {
        title: 'Chen answered: Who is on call?',
        href: '#/threads/th_chen',
        actions: [{ label: 'Dismiss', route: 'threads/th_chen/seen', body: { seq: 7 } }],
      }),
    ],
  });
  /** A computer's item for the same thread: with a draft it can be sent or dropped there. */
  const asks = (draft: boolean) =>
    item('ask:th_ann', {
      title: 'Ann asks: Which port?',
      detail: draft ? 'Only you see this draft: 8080.' : 'Open it to answer in your own words.',
      href: '#/threads/th_ann',
      actions: draft
        ? ['send', 'drop'].map((what) => ({
            label: what,
            route: `threads/${what}`,
            body: { id: 'th_ann' },
          }))
        : [],
    });
  const merged = (...computers: ComputerToday[]) => {
    const all = mergeToday(server, computers, { me: 'u_ben', computers: computers.length });
    const ask = all.feed.needs.filter((n) => n.id === 'ask:th_ann');
    return { all, ask: ask[0]!, asks: ask.length, from: all.from.get('ask:th_ann') };
  };

  it('shows the server’s with no computer: Open leads to the thread here', () => {
    const { ask, from, all } = merged();
    expect(ask).toMatchObject({ href: '#/threads/th_ann', actions: [] });
    expect(from).toBeNull();
    expect(kindLabel('ask')).toBe('A teammate asks');
    expect(all.feed.needs.map((n) => n.id).sort()).toEqual(['answer:th_chen', 'ask:th_ann']);
  });

  it('shows a computer’s in its place, once: it may have a draft, with Send and Drop', () => {
    const { ask, asks: times, from } = merged(computer('L1', feed({ needs: [asks(true)] })));
    expect(times).toBe(1);
    expect(from).toBe('L1');
    expect(ask.href).toBe('/app/computer/L1#/threads/th_ann');
    expect(ask.actions.map((action) => action.route)).toEqual(['threads/send', 'threads/drop']);
  });

  it('of two computers, shows the one that has the draft, whichever comes first', () => {
    const none = computer('L1', feed({ needs: [asks(false)] }));
    const has = computer('L2', feed({ needs: [asks(true)] }));
    for (const both of [merged(none, has), merged(has, none)]) {
      expect(both.asks).toBe(1);
      expect(both.from).toBe('L2');
      expect(both.ask.detail).toContain('8080');
    }
    // Also in a browser that may only watch there: Open shows the draft.
    const watching = merged(none, { ...has, can: () => false });
    expect(watching.from).toBe('L2');
    expect(watching.ask.actions).toEqual([]);
    // Neither has one: the first.
    expect(merged(none, computer('L2', feed({ needs: [asks(false)] }))).from).toBe('L1');
  });

  it('keeps the server’s when a computer that answered does not list the thread', () => {
    // One from before 0.35, or one that has not heard of it yet. What was read is read on the
    // server, so nothing dismissed comes back this way.
    const { all, from } = merged(computer('L1', feed({ needs: [item('held:n1')] })));
    expect(from).toBeNull();
    expect(all.feed.needs.map((n) => n.id).sort()).toEqual([
      'answer:th_chen',
      'ask:th_ann',
      'held:n1',
    ]);
    expect(all.from.get('answer:th_chen')).toBeNull();
  });
});

describe('0.36: goals on a board', () => {
  const goal = (id: string, extra: Partial<TodayItem> = {}) =>
    item(id, { kind: 'goal', href: '#/board/g_1', project: { name: 'api' }, ...extra });
  const take = { label: 'Take it', route: 'goals/act', body: { id: 'g_1', act: 'take' } };
  const server = feed({
    needs: [
      goal('goal:offered:g_1', {
        project: { name: 'api', scope: 'p_1' },
        actions: [{ ...take, route: 'goals/g_1/act', body: { act: 'take' } }],
      }),
    ],
  });
  const proposal = goal('goal:proposal:g_9', {
    href: '#/board',
    words: 'Close the database',
    actions: [{ label: 'No', route: 'goals/proposal', body: { id: 'g_9', put: false } }],
  });
  const laptop = feed({
    // `quiet`: the server does not say so any more. What was done here did not reach the laptop yet.
    needs: [goal('goal:offered:g_1', { actions: [take] }), goal('goal:quiet:g_2'), proposal],
  });
  const both = (cloud: TodayFeed) =>
    mergeToday(cloud, [computer('L1', laptop), computer('L2', laptop)], {
      me: 'u_ann',
      computers: 2,
    });

  it('shows one once: the server’s, with what can be done there, and with no computer’s name', () => {
    const { feed: merged, from } = both(server);
    expect(merged.needs.filter((n) => n.id === 'goal:offered:g_1')).toEqual(server.needs);
    expect(from.get('goal:offered:g_1')).toBeNull();
  });

  it('leaves out one that only a computer still lists', () => {
    expect(both(server).feed.needs.some((n) => n.id === 'goal:quiet:g_2')).toBe(false);
    expect(both(feed()).feed.needs.map((n) => n.id)).toEqual(['goal:proposal:g_9']);
  });

  it('has what an agent proposed, from the computer that has it, and opens that computer’s board', () => {
    const { feed: merged, from } = both(server);
    const shown = merged.needs.find((n) => n.id === proposal.id)!;
    expect(shown).toMatchObject({
      href: '/app/computer/L1#/board',
      words: 'Close the database',
      actions: proposal.actions,
    });
    expect(from.get(proposal.id)).toBe('L1');
  });
});
