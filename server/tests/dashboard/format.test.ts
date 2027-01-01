// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import {
  aboutYou,
  activityText,
  byDay,
  agentLabel,
  deviceLabel,
  sessionAgent,
  expiry,
  howMany,
  matchesFilter,
  MOVE_WHERE,
  MOVE_WHY,
  moveCommand,
  noteActions,
  noteBadges,
  noteLabel,
  parsePaths,
  pathsChanged,
  pathsText,
  playbookSections,
  plural,
  resultTiles,
  projectKeyAllows,
  projectSource,
  reportText,
  rows,
  setupCommands,
  takesPaths,
  until,
  visibility,
} from '../../apps/dashboard/src/format.js';
import * as server from '../../packages/platform/src/projects.js';
import { cloudStart, pairsFor, startsOn } from '../../apps/dashboard/src/today/start.js';

const note = (extra: Record<string, unknown> = {}) => ({
  status: 'active',
  held: false,
  mine: false,
  conflict: null,
  source: 'session',
  ...extra,
});
const member = { owner: false, personal: false };

describe('who can see a workspace', () => {
  it('says it in one plain sentence', () => {
    expect(visibility({ name: 'Private', personal: true })).toBe('Only you can see this.');
    expect(visibility({ name: 'Lighthouse', personal: false })).toBe(
      'Everyone in Lighthouse can see this.',
    );
    // An invite-only team: being in it does not show you a project.
    const closed = { name: 'Acme', personal: false, open: false };
    expect(visibility(closed)).toBe('Only people invited to this project can see this.');
    expect(visibility(closed, 'team')).toBe(
      'People in Acme see the projects they were invited to.',
    );
    // A handbook goes to owners, admins and people in any of the team's projects.
    expect(visibility(closed, 'handbook')).toBe(
      'Owners, admins and people in any Acme project can see this.',
    );
    expect(visibility({ name: 'Lighthouse', personal: false }, 'handbook')).toBe(
      'Everyone in Lighthouse can see this.',
    );
  });
});

describe('where a project comes from (0.20 keys)', () => {
  it('shows a git address as it is and other keys in words', () => {
    expect(projectSource('github.com/acme/api')).toBe('github.com/acme/api');
    expect(projectSource(`gitroot:${'a'.repeat(40)}`)).toBe('git, no remote');
    expect(projectSource('folder:abcdefgh12345678')).toBe('folder');
    expect(projectSource('home:')).toBe('home folder');
    expect(projectSource('legacy:unknown')).toBe('from an earlier MyPi');
    expect(projectSource('me:')).toBe('about you');
    expect(projectSource('handbook:t_1')).toBe('team handbook');
    // Not a key this dashboard knows: shown as it is.
    expect(projectSource('something odd')).toBe('something odd');
  });

  it('offers only what the server allows for each key', () => {
    expect(projectKeyAllows('github.com/acme/api')).toEqual({ move: true, stop: true, add: true });
    expect(projectKeyAllows('folder:abcdefgh12345678')).toEqual({
      move: true,
      stop: true,
      add: true,
    });
    expect(projectKeyAllows('home:')).toEqual({ move: false, stop: true, add: true });
    expect(projectKeyAllows('legacy:unknown')).toEqual({ move: false, stop: true, add: true });
    expect(projectKeyAllows('handbook:t_1')).toEqual({ move: false, stop: false, add: true });
    // A new note in your own project needs a scope, which the dashboard does not write.
    expect(projectKeyAllows('me:')).toEqual({ move: false, stop: false, add: false });
  });

  it('tells notes about you from notes kept from a project', () => {
    expect(aboutYou({ uid: 'n1', scope: '' })).toBe(true);
    expect(aboutYou({ uid: 'n1.me', scope: 'github.com/acme/api' })).toBe(false);
    // Without a scope from the server, a kept note's id ends in `.me`.
    expect(aboutYou({ uid: 'n1' })).toBe(true);
    expect(aboutYou({ uid: 'n1.me' })).toBe(false);
  });
});

describe('the lines that set up a computer', () => {
  const cloud = { mode: 'cloud' as const, url: 'https://cloud.example.com' };
  it('shows the install line and the sign-in line', () => {
    expect(setupCommands({ ...cloud, install: 'https://cloud.example.com/install.sh' })).toEqual({
      install: 'curl -fsSL https://cloud.example.com/install.sh | sh',
      signIn: 'mypi login https://cloud.example.com',
    });
    expect(setupCommands({ mode: 'team', url: 'https://mypi.acme.dev' })).toEqual({
      install: null,
      signIn: 'mypi team login https://mypi.acme.dev',
    });
  });
  it('never puts anything but a plain https address into a line people paste', () => {
    for (const install of [
      'http://cloud.example.com/install.sh',
      'https://cloud.example.com/install.sh; rm -rf ~',
      'https://cloud.example.com/$(id)',
      'https://cloud.example.com/`id`',
      'https://cloud.example.com/install.sh | sh #',
      'https://cloud.example.com/install.sh?x=1&y=2',
      'https://cloud.example.com/a b',
      'javascript:alert(1)',
      '',
      null,
    ])
      expect(setupCommands({ ...cloud, install }).install, String(install)).toBeNull();
  });
});

describe("Get started on the dashboard (0.32's three steps)", () => {
  const server = {
    name: 'MyPi Cloud',
    mode: 'cloud' as const,
    version: '0.32.0',
    url: 'https://cloud.example.com',
    install: 'https://cloud.example.com/install.sh',
  };
  const fresh = { done: [], hidden: false };
  const step = (start: ReturnType<typeof cloudStart>, id: string) =>
    start.steps.find((s) => s.id === id)!;
  /** A computer that answered Today, offering this browser `ops`. */
  const computer = (link: string, ops: string[]) => ({
    link,
    name: `Test ${link}`,
    can: (route: string) => ops.includes(route),
  });
  const RUNS = ['today', 'research/goals', 'research/launch'];
  /** A computer in the person's list (`links`), as the server sees it. */
  const view = (
    id: string,
    extra: Partial<{
      online: boolean;
      mode: 'off' | 'view' | 'full';
      ops: string[];
      memory: string;
    }> = {},
  ) => ({
    id,
    computer: `Test ${id} (mypi)`,
    memory: 'Personal',
    online: true,
    mode: 'full' as const,
    ops: RUNS,
    ...extra,
  });

  it("shows a new account the client's three steps and one for the team, with this server's lines", () => {
    const start = cloudStart(server, fresh, null);
    expect(start.dismissed).toBe(false);
    expect(start.steps.map((s) => [s.id, s.label, s.done])).toEqual([
      ['install', 'Install', false],
      ['connect', 'An agent to do the work', false],
      ['cloud', 'Your team', false],
      ['research', 'Pick a repository and a goal', false],
    ]);
    // A team is made here, and a project is shared from its folder.
    expect(step(start, 'cloud')).toMatchObject({
      href: '#/teams',
      hrefLabel: 'Make a team',
      commands: [{ command: 'mypi team share', where: 'in a repository' }],
    });
    expect(step(start, 'install').how).toBe(
      'Install MyPi, then sign this computer in. Your browser opens to confirm it is you.',
    );
    expect(step(start, 'install').commands).toEqual([
      { command: 'curl -fsSL https://cloud.example.com/install.sh | sh' },
      { command: 'mypi login https://cloud.example.com' },
    ]);
    // The other steps in the client's words: its agents' sign-ins, then `mypi try`.
    expect(step(start, 'connect').commands).toEqual([
      { command: 'claude auth login' },
      { command: 'codex login' },
    ]);
    expect(step(start, 'connect').how).toContain('Claude Code or Codex');
    // With no computer to start a run on, the goal step has no link: it says `mypi try`.
    expect(step(start, 'research').href).toBeUndefined();
    expect(step(start, 'research').commands).toEqual([
      { command: 'mypi try', where: 'in a repository' },
    ]);
    // In a team there is one more: what makes their MyPi answer. It is done once a teammate can get one.
    const inTeam = cloudStart(server, { ...fresh, done: ['cloud'] }, null, true);
    expect(inTeam.steps.map((s) => [s.label, s.done])).toEqual([
      ['Install', false],
      ['An agent to do the work', false],
      ['Your team', true],
      ['Let teammates ask you', false],
      ['Pick a repository and a goal', false],
    ]);
    expect(step(inTeam, 'asked').commands!.map((c) => c.command)).toEqual([
      'mypi remember "Staging runs on port 4310"',
      'mypi team share',
      'mypi team agent on',
    ]);
    const answers = cloudStart(server, { ...fresh, answers: true }, null, true);
    expect(step(answers, 'asked').done).toBe(true);
    // A team server is one team already. It names no installer: only its sign-in line.
    expect(cloudStart({ ...server, mode: 'team' }, fresh).steps.map((s) => s.id)).toEqual([
      'install',
      'connect',
      'research',
    ]);
    expect(step(cloudStart({ ...server, mode: 'team', install: null }, fresh), 'install')).toEqual(
      expect.objectContaining({
        commands: [{ command: 'mypi team login https://cloud.example.com' }],
      }),
    );
  });

  it('opens the first-run page of the first computer that lets this browser start a run', () => {
    const link = startsOn([
      // Online, but this browser may only look there.
      computer('watch-only', ['today', 'memory/list']),
      // Measures goals but cannot start the run (an odd mix): not this one either.
      computer('half', ['today', 'research/goals']),
      computer('laptop', ['today', 'research/goals', 'research/launch']),
      computer('desktop', ['today', 'research/goals', 'research/launch']),
    ]);
    expect(link).toEqual({ link: 'laptop', name: 'Test laptop' });
    const goal = step(cloudStart(server, fresh, link), 'research');
    expect(goal.href).toBe('/app/computer/laptop#/start');
    // The link names the computer it opens.
    expect(goal.hrefLabel).toBe('Find a goal on Test laptop');
    // The step reads as the client wrote it.
    expect(goal.how).toBe(step(cloudStart(server, fresh), 'research').how);
    // The command stays beside the link, for a computer this browser does not reach.
    expect(goal.commands).toHaveLength(1);
    expect(startsOn([computer('watch-only', ['today'])])).toBeNull();
    expect(startsOn([])).toBeNull();
    // Your default first (0.39), when it can start the run; else the first that can.
    const four = [
      computer('watch-only', ['today']),
      computer('half', ['today', 'research/goals']),
      computer('laptop', ['today', 'research/goals', 'research/launch']),
      computer('desktop', ['today', 'research/goals', 'research/launch']),
    ];
    expect(startsOn(four, 'desktop')).toEqual({ link: 'desktop', name: 'Test desktop' });
    expect(startsOn(four, 'half')).toEqual({ link: 'laptop', name: 'Test laptop' });
  });

  it('a paired computer online opens its first-run page, before one this browser is not paired with', () => {
    // Today's loader: startsOn among the computers that answered (paired), else pairsFor.
    const paired = startsOn([computer('laptop', RUNS)]);
    const views = [view('laptop'), view('desktop')];
    expect(paired ?? pairsFor(views, [true, false])).toEqual({
      link: 'laptop',
      name: 'Test laptop',
    });
  });

  it('asks to pair with an online computer this browser is not paired with', () => {
    const goal = pairsFor(
      [
        // Paired, online, but it does not let this browser start a run (it answered, so startsOn
        // already passed it over).
        view('paired', { ops: ['today'] }),
        // Not paired, but offline, remote use off, or too old for the first-run page.
        view('away', { online: false }),
        view('off', { mode: 'off', ops: [] }),
        view('old', { ops: ['today', 'sessions/list'] }),
        view('desktop', { memory: 'Work' }),
        view('laptop'),
      ],
      [true, false, false, false, false, false],
    );
    // The first that would let this browser pick a goal, named as the dashboard names it.
    expect(goal).toEqual({ link: 'desktop', name: 'Test desktop · Work', pair: true });
    const research = step(cloudStart(server, fresh, goal), 'research');
    expect(research.how).toBe(
      'MyPi finds goals it can measure, shows their noise, and starts a small run. Pair this browser with Test desktop · Work to pick a goal from here.',
    );
    // Where the dashboard sends people to pair (Computers, Work, a project's computers).
    expect(research.href).toBe('/app/pair?for=desktop');
    expect(research.hrefLabel).toBe('Pair');
    expect(research.commands).toEqual([{ command: 'mypi try', where: 'in a repository' }]);
  });

  it('with no computer online, the goal step says `mypi try`', () => {
    const views = [view('laptop', { online: false }), view('desktop', { online: false })];
    const goal = startsOn([]) ?? pairsFor(views, [true, false]);
    expect(goal).toBeNull();
    const research = step(cloudStart(server, fresh, goal), 'research');
    expect(research).toEqual(step(cloudStart(server, fresh), 'research'));
    expect(research.href).toBeUndefined();
    expect(research.hrefLabel).toBeUndefined();
    expect(research.how).toBe(
      'MyPi finds goals it can measure, shows their noise, and starts a small run.',
    );
    expect(research.commands).toEqual([{ command: 'mypi try', where: 'in a repository' }]);
    expect(pairsFor([], [])).toBeNull();
  });

  it('ticks a step the server or a computer saw; only a computer ticks the agent step', () => {
    // What the server sees for itself (progress.ts): a computer signed in, a project, a note, a
    // teammate, a run. The old steps leave the card but stay in the answer.
    const seen = cloudStart(server, {
      done: ['install', 'session', 'learn', 'cloud', 'research'],
      hidden: false,
    });
    expect(seen.steps.map((s) => s.done)).toEqual([true, false, true, true]);
    // A computer that can run an agent says so, and the card is done, also for someone with no team.
    const all = cloudStart(server, { done: ['install', 'connect', 'research'], hidden: false });
    expect(all.steps.every((s) => s.done)).toBe(true);
    expect(cloudStart(server, { done: [], hidden: true }).dismissed).toBe(true);
  });
});

describe('what a person may do with a note', () => {
  it('lets a teammate OK a held note, never its author', () => {
    expect(noteActions(note({ held: true }), member)).toContain('ok');
    expect(noteActions(note({ held: true, mine: true }), member)).not.toContain('ok');
    expect(noteActions(note(), member)).not.toContain('ok');
  });
  it('lets the author OK in a private workspace, where there is no teammate', () => {
    expect(
      noteActions(note({ held: true, mine: true }), { owner: true, personal: true }),
    ).toContain('ok');
  });
  it('edits your own note and only suggests a correction to a teammate’s', () => {
    expect(noteActions(note({ mine: true }), member)).toContain('edit');
    expect(noteActions(note({ mine: true }), member)).not.toContain('correct');
    expect(noteActions(note(), member)).toContain('correct');
    expect(noteActions(note(), member)).not.toContain('edit');
    // Not even a project owner edits someone else's text.
    expect(noteActions(note(), { owner: true, personal: false })).not.toContain('edit');
  });
  it('lets the author or a project owner delete', () => {
    expect(noteActions(note(), member)).not.toContain('delete');
    expect(noteActions(note({ mine: true }), member)).toContain('delete');
    expect(noteActions(note(), { owner: true, personal: false })).toContain('delete');
  });
  it('offers pin, unpin, retire and restore by status', () => {
    expect(noteActions(note(), member)).toEqual(['pin', 'correct', 'retire']);
    expect(noteActions(note({ status: 'pinned' }), member)).toEqual(['unpin', 'correct', 'retire']);
    expect(noteActions(note({ status: 'retired' }), member)).toEqual(['restore']);
    expect(noteActions(note({ status: 'superseded', mine: true }), member)).toEqual([
      'restore',
      'delete',
    ]);
  });
  it('offers to keep the text when two edits collided', () => {
    expect(noteActions(note({ conflict: { field: 'text', value: 'x' } }), member)).toContain(
      'keep',
    );
  });
});

describe('note filters and labels', () => {
  it('matches the way the server filters', () => {
    expect(matchesFilter(note(), 'active')).toBe(true);
    expect(matchesFilter(note({ status: 'pinned' }), 'active')).toBe(true);
    expect(matchesFilter(note({ status: 'retired' }), 'active')).toBe(false);
    expect(matchesFilter(note({ status: 'superseded' }), 'retired')).toBe(true);
    expect(matchesFilter(note(), 'retired')).toBe(false);
    expect(matchesFilter(note({ held: true }), 'held')).toBe(true);
    expect(matchesFilter(note(), 'held')).toBe(false);
    expect(matchesFilter(note({ status: 'retired' }), 'all')).toBe(true);
  });
  it('calls a convention in a team a team rule, and reads where a note applies (0.34)', () => {
    expect(noteLabel('convention', true)).toBe('team rule');
    expect(noteLabel('convention', false)).toBe('convention');
    expect(noteLabel('decision', true)).toBe('decision');
    expect(parsePaths(' tests/**, src/db/*.ts\n\n docs/ ,')).toEqual([
      'tests/**',
      'src/db/*.ts',
      'docs/',
    ]);
    expect(parsePaths('')).toEqual([]);
    expect(pathsText(['a/', 'b/*.ts'])).toBe('a/, b/*.ts');
    expect(pathsText(undefined)).toBe('');
    expect(pathsChanged(['a/', 'b/'], 'a/,b/')).toBe(false);
    expect(pathsChanged(['a/'], 'a/, b/')).toBe(true);
    expect(pathsChanged(undefined, ' ')).toBe(false);
    expect(takesPaths({ type: 'convention' })).toBe(true);
    expect(takesPaths({ type: 'fact', paths: ['src/'] })).toBe(true);
    expect(takesPaths({ type: 'fact' })).toBe(false);
    // Not in your own project: notes about you and kept notes name no places.
    expect(takesPaths({ type: 'convention', scope: '' })).toBe(false);
  });
  it('labels held, conflicting, pinned, retired and replaced notes', () => {
    expect(noteBadges(note())).toEqual([]);
    expect(noteBadges(note({ held: true, source: 'research' })).map((b) => b.label)).toEqual([
      "waiting for a teammate's OK",
      'from a run',
    ]);
    expect(noteBadges(note({ conflict: {}, status: 'pinned' })).map((b) => b.key)).toEqual([
      'conflict',
      'pinned',
    ]);
    expect(noteBadges(note({ status: 'retired' })).map((b) => b.label)).toEqual(['retired']);
    expect(noteBadges(note({ status: 'superseded' })).map((b) => b.label)).toEqual(['replaced']);
  });
});

describe('run results', () => {
  it('reads lists that hold text, numbers or small rows', () => {
    expect(rows(['a', 3, { text: 'b' }, { n: 1, status: 'kept', note: null }, '', null])).toEqual([
      'a',
      '3',
      'b',
      'n: 1, status: kept',
    ]);
    expect(rows(4)).toEqual([]);
    expect(rows(undefined)).toEqual([]);
    expect(howMany(9)).toBe(9);
    expect(howMany(['a', 'b'])).toBe(2);
    expect(howMany(null)).toBe(null);
  });
  it('groups a playbook in the client run page order and words, then the rest', () => {
    expect(
      playbookSections([
        { section: 'avoid', text: 'c' },
        { section: 'ideas', text: 'd' },
        { section: 'worked', text: 'a' },
        { section: 'failed', text: 'b' },
        { section: 'worked', text: 'a2' },
        { section: 'env', text: 'e' },
        { text: 'loose' },
      ]),
    ).toEqual([
      { title: 'Do not try', items: ['c'] },
      { title: 'What worked', items: ['a', 'a2'] },
      { title: 'What did not work', items: ['b'] },
      { title: 'Environment', items: ['e'] },
      { title: 'Ideas', items: ['d'] },
      { title: 'Other', items: ['loose'] },
    ]);
    expect(playbookSections(null)).toEqual([]);
  });
  it('gives a result the figures of the client run page', () => {
    expect(
      resultTiles({
        metric: 'build seconds',
        baseline: 12,
        best: 9,
        experiments: 7,
        kept: ['cache', 'parallel'],
      }),
    ).toEqual([
      { label: 'Started at', value: '12', detail: 'build seconds' },
      { label: 'Best kept', value: '9', detail: '-25.0%' },
      { label: 'Attempts', value: '7', detail: '2 kept' },
    ]);
    // Nothing kept: no best. Nothing measured: only the attempts.
    expect(resultTiles({ baseline: 12, best: 12, experiments: 3, kept: [] })[1]).toEqual({
      label: 'Best kept',
      value: '—',
      detail: 'nothing kept',
    });
    expect(resultTiles({ experiments: 2, kept: 0 })).toEqual([
      { label: 'Attempts', value: '2', detail: '0 kept' },
    ]);
    expect(resultTiles({})).toEqual([]);
  });
  it('turns note numbers from the author’s computer into plain text', () => {
    expect(reportText('See [m:12] and [m:3]. A [link](https://example.com) stays.')).toBe(
      'See (note 12) and (note 3). A [link](https://example.com) stays.',
    );
  });
});

describe('small words', () => {
  it('counts', () => {
    expect(plural(1, 'note')).toBe('1 note');
    expect(plural(0, 'note')).toBe('0 notes');
    expect(plural(2, 'person', 'people')).toBe('2 people');
  });
  it('says how long something still lasts', () => {
    const now = 1_000_000_000_000;
    expect(until(now + 6 * 86_400_000, now)).toBe('in 6 days');
    expect(until(now + 86_400_000, now)).toBe('in 1 day');
    expect(until(now + 3 * 3_600_000, now)).toBe('in 3 hours');
    expect(until(now + 20 * 60_000, now)).toBe('soon');
    expect(until(now - 1, now)).toBe('expired');
    expect(expiry(now + 6 * 86_400_000, now)).toBe('expires in 6 days');
    expect(expiry(now + 20 * 60_000, now)).toBe('expires soon');
    expect(expiry(now - 1, now)).toBe('expired');
  });
  it('describes activity, and falls back to the action’s own words', () => {
    expect(activityText('note.create')).toBe('added a note');
    expect(activityText('project.move')).toBe('moved this project to a team');
    // 0.35: the page and rules of your MyPi, one or several at once.
    for (const [action, text] of [
      ['agent.create', 'added a MyPi setting'],
      ['agent.update', 'changed a MyPi setting'],
      ['agent.delete', 'took back a MyPi setting'],
      ['agent.restore', 'brought back a MyPi setting'],
    ] as const) {
      expect(activityText(action)).toBe(text);
      expect(activityText(action, 3)).toBe(text.replace('a MyPi setting', '3 MyPi settings'));
    }
    expect(activityText('something.new_here')).toBe('something new here');
  });
});

describe('0.22: which computer, and sessions by day', () => {
  it('names a computer the way people do', () => {
    expect(deviceLabel('Anns-MacBook-Pro-2.local (mypi)')).toBe('Anns-MacBook-Pro-2');
    expect(deviceLabel("Ann's laptop")).toBe("Ann's laptop");
    // 0.34: a rule from a review is added from `github`.
    expect(deviceLabel('github')).toBe('a GitHub review');
    expect(deviceLabel('web')).toBe('the dashboard');
    expect(deviceLabel(' (mypi)')).toBe('a computer');
  });
  it('groups sessions by the day they happened, newest first', () => {
    const now = new Date(2026, 10, 19, 15, 0).getTime();
    const at = (day: number, hour: number) => new Date(2026, 10, day, hour).getTime();
    const groups = byDay(
      [
        { uid: 'a', at: at(17, 10) },
        { uid: 'b', at: at(19, 9) },
        { uid: 'c', at: at(18, 22) },
        { uid: 'd', at: at(19, 14) },
      ],
      now,
    );
    expect(groups.map((g) => [g.day, g.items.map((i) => i.uid)])).toEqual([
      ['Today', ['d', 'b']],
      ['Yesterday', ['c']],
      [
        new Date(at(17, 10)).toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        }),
        ['a'],
      ],
    ]);
  });
});

describe('which agent did it (0.23)', () => {
  it('names Claude Code and Codex, with a model unless it is their own default', () => {
    expect(agentLabel('claude-code/opus')).toBe('Claude Code · opus');
    expect(agentLabel('codex/default')).toBe('Codex');
    expect(agentLabel('openai/gpt-6.1-sol')).toBe('openai/gpt-6.1-sol');
    expect(agentLabel(null)).toBeNull();
    expect(agentLabel(42)).toBeNull();
    expect(sessionAgent('claude:abc')).toBe('Claude Code');
    expect(sessionAgent('codex:abc')).toBe('Codex');
    expect(sessionAgent('4f2a')).toBeNull();
  });
});

describe('moving a project into a team (0.34.2)', () => {
  it('says on the page what the server’s route answers', () => {
    expect([MOVE_WHY, MOVE_WHERE, moveCommand('acme')]).toEqual([
      server.MOVE_WHY,
      server.MOVE_WHERE,
      server.moveCommand('acme'),
    ]);
    expect(moveCommand('acme')).toBe('mypi team share --team acme');
  });
});
