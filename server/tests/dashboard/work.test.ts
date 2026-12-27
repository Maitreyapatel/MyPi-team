// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../../vendor/mypi-protocol/src/sessions.js';
import { filterRows, ROW_KIND } from '../../vendor/mypi-client/apps/web/src/work/list.js';
import {
  computerRows,
  computerScopes,
  localScope,
  scopesOf,
  serverRows,
  type ServerRuns,
} from '../../apps/dashboard/src/work/rows.js';
import { CLIENT } from '../helpers/cli.js';

const SHARED = resolve(CLIENT, 'packages/shared/dist/team.js');

// Work on the dashboard (0.29): the server's runs and each computer's sessions, as the client's rows.
const now = 10 * 86_400_000;
const data: ServerRuns = {
  runs: [
    {
      uid: 'u_ann:t_fast',
      project: 'p_api',
      projectName: 'api',
      personal: false,
      author: { id: 'u_ann', name: 'Ann' },
      mine: true,
      updated: now - 60_000,
      comments: 1,
      data: {
        name: 'Faster tests',
        state: 'done',
        metric: 'seconds',
        baseline: 10,
        best: 8,
        experiments: 5,
        kept: ['cache'],
        agent: 'claude-code/opus',
        finished: now - 60_000,
      },
    },
    {
      uid: 'u_bob:t_docs',
      project: 'p_api',
      projectName: 'api',
      personal: false,
      author: { id: 'u_bob', name: 'Bob' },
      mine: false,
      updated: now - 120_000,
      comments: 0,
      data: { name: 'Docs check', state: 'stopped', experiments: 2, kept: [] },
    },
    {
      uid: 'u_ann:t_diary',
      project: 'p_diary',
      projectName: 'diary',
      personal: true,
      author: { id: 'u_ann', name: 'Ann' },
      mine: true,
      updated: now - 180_000,
      comments: 0,
      data: { name: 'Diary speed-up', state: 'done' },
    },
  ],
  live: [
    {
      project: 'p_api',
      uid: 'u_bob:t_grip',
      author: 'u_bob',
      at: now - 1000,
      card: { name: 'Gentler grip', state: 'running', experiments: 3, kept: 1, steer: true },
      projectName: 'api',
      personal: false,
      mine: false,
      by: 'Bob',
    },
    {
      project: 'p_diary',
      uid: 'u_ann:t_live',
      author: 'u_ann',
      at: now - 2000,
      card: { name: 'Mine at work', state: 'running', experiments: 1, kept: 0 },
      projectName: 'diary',
      personal: true,
      mine: true,
      by: 'Ann',
    },
  ],
};

describe('Work: the runs the server keeps', () => {
  it('lists yours: at work first, then results, each opening its page here', () => {
    const rows = serverRows(data, 'mine', () => undefined, now);
    expect(rows.map((r) => r.title)).toEqual(['Mine at work', 'Faster tests', 'Diary speed-up']);
    expect(rows[1]).toMatchObject({
      kind: 'run',
      word: { label: 'done' },
      agent: 'claude-code',
      href: '#/p/p_api/research/u_ann%3At_fast',
      project: { name: 'api', scope: 'p_api' },
    });
    // Your own list says nothing of whose each is; a run at work with no page is not a link.
    expect(rows.every((r) => r.by === undefined)).toBe(true);
    expect(rows[0]!.href).toBeUndefined();
  });

  it('opens your run at work on the computer that runs it, when one of yours lists it', () => {
    const rows = serverRows(data, 'mine', (card) =>
      card.uid === 'u_ann:t_live' ? '/app/computer/L1#/research/t_live' : undefined,
    );
    expect(rows[0]!.href).toBe('/app/computer/L1#/research/t_live');
  });

  it("lists your teams' runs with whose each is, and never a private project", () => {
    const rows = serverRows(data, 'team', () => undefined, now);
    expect(rows.map((r) => [r.title, r.by])).toEqual([
      ['Gentler grip', 'Bob'],
      ['Faster tests', 'You'],
      ['Docs check', 'Bob'],
    ]);
    expect(rows.map((r) => r.title)).not.toContain('Diary speed-up');
  });

  it("lists a project's runs, a teammate's named and yours not", () => {
    const rows = serverRows({ runs: data.runs.slice(0, 2), live: [] }, 'all', undefined, now);
    expect(rows.map((r) => r.by)).toEqual([undefined, 'Bob']);
  });

  it('says a run\'s kind when its result or card does, and "Run" when not (0.29)', () => {
    const [fast, , diary] = data.runs;
    const mine = data.live[1]!;
    const said: ServerRuns = {
      runs: [{ ...fast!, data: { ...fast!.data, kind: 'build' } }, diary!],
      live: [{ ...mine, card: { ...mine.card, kind: 'explore' } }],
    };
    const rows = serverRows(said, 'mine', () => undefined, now);
    expect(rows.map((r) => [r.title, ROW_KIND[r.kind]])).toEqual([
      ['Mine at work', 'Investigate'],
      ['Faster tests', 'Build'],
      ['Diary speed-up', 'Run'],
    ]);
    expect(filterRows(rows, { kind: 'build' }).map((r) => r.title)).toEqual(['Faster tests']);
    expect(filterRows(rows, { kind: 'explore' }).map((r) => r.title)).toEqual(['Mine at work']);
    expect(filterRows(rows, { kind: 'optimize' })).toEqual([]);
    expect(filterRows(rows, { kind: 'runs' })).toHaveLength(3);
    // The server does not check a card: a kind it does not know is a "Run".
    const odd = { ...mine, card: { ...mine.card, kind: 'poem' } };
    expect(serverRows({ runs: [], live: [odd] }, 'mine', undefined, now)[0]!.kind).toBe('run');
  });

  it("filters as the client does: by state, and by project (the server's id)", () => {
    const rows = serverRows(data, 'mine', () => undefined, now);
    expect(filterRows(rows, { state: 'running' }).map((r) => r.title)).toEqual(['Mine at work']);
    expect(filterRows(rows, { project: 'p_api' }).map((r) => r.title)).toEqual(['Faster tests']);
    expect(filterRows(rows, { kind: 'sessions' })).toEqual([]);
  });
});

const session = (id: string, extra: Partial<SessionView> = {}): SessionView =>
  ({
    id,
    title: `Session ${id}`,
    state: 'idle',
    live: false,
    activity: now - 5000,
    agent: 'codex',
    ...extra,
  }) as SessionView;

describe("Work: each computer's sessions", () => {
  it("opens each on its computer's page, in a project the server knows by the server's id", () => {
    const scopes = new Map([['git:0123456789abcdef', { id: 'p_api', name: 'api' }]]);
    const rows = computerRows(
      'L1',
      [
        session('s1', {
          scope: 'git:0123456789abcdef',
          project: { name: 'harbour-api', root: null },
        }),
        session('s2', { scope: 'folder:/x', project: { name: 'scratch', root: null } }),
      ] as SessionView[],
      scopes,
      'Laptop',
    );
    expect(rows[0]).toMatchObject({
      id: 'session:L1:s1',
      kind: 'session',
      agent: 'codex',
      href: '/app/computer/L1#/sessions/s1',
      project: { name: 'api', scope: 'p_api' },
    });
    expect(rows[0]!.progress).toMatch(/on Laptop$/);
    // A project only that computer has keeps its own id and name.
    expect(rows[1]!.project).toEqual({ name: 'scratch', scope: 'folder:/x' });
    // One computer: no row says where it is.
    expect(computerRows('L1', [session('s3')], scopes)[0]!.progress ?? '').not.toMatch(/ on /);
  });
});

describe("Work: a computer's own ids for its projects (0.29)", () => {
  const derived = new Map([['git:0123456789abcdef', { id: 'p_api', name: 'api' }]]);
  it('win over the ids worked out in the browser', () => {
    // On the computer the project was merged into another one: its sessions say that id.
    const scopes = computerScopes(
      [
        { id: 'p_api', name: 'harbour-api', scope: 'git:fedcba9876543210' },
        { id: 'p_web', name: 'web', scope: 'git:0123456789abcdef' },
      ],
      derived,
    );
    expect(scopes.get('git:fedcba9876543210')).toEqual({ id: 'p_api', name: 'api' });
    expect(scopes.get('git:0123456789abcdef')).toEqual({ id: 'p_web', name: 'web' });
    const rows = computerRows(
      'L1',
      [session('s1', { scope: 'git:fedcba9876543210', project: { name: 'harbour', root: null } })],
      scopes,
    );
    expect(rows[0]!.project).toEqual({ name: 'api', scope: 'p_api' });
  });
  it('leave the worked-out ids for an older computer, which does not say', () => {
    expect(computerScopes(undefined, derived)).toBe(derived);
    expect(computerScopes([{ id: 'p_api', name: 'api' }], derived)).toBe(derived);
    // A project the computer does not sync keeps the id worked out from its key.
    const scopes = computerScopes(
      [{ id: 'p_web', name: 'web', scope: 'folder:ab12cd34' }],
      derived,
    );
    expect(scopes.get('git:0123456789abcdef')).toEqual({ id: 'p_api', name: 'api' });
  });
});

describe('Work: the id a computer gives a project', () => {
  const keys = [
    'github.com/ann/harbour-api',
    'gitroot:4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    'folder:ab12cd34',
    'me:',
    'handbook:w_1',
  ];
  // Needs a built checkout of the app beside this one.
  it.skipIf(!existsSync(SHARED))("is the client's own: its `localProjectId`", async () => {
    const shared = (await import(pathToFileURL(SHARED).href)) as {
      localProjectId: (key: string) => string;
    };
    for (const key of keys) expect(await localScope(key), key).toBe(shared.localProjectId(key));
  });
  it('maps your projects on the server by it', async () => {
    const scopes = await scopesOf([{ id: 'p_api', name: 'api', remote: keys[0]! }]);
    expect([...scopes.values()]).toEqual([{ id: 'p_api', name: 'api' }]);
    expect([...scopes.keys()][0]).toMatch(/^git:[0-9a-f]{16}$/);
  });
});
