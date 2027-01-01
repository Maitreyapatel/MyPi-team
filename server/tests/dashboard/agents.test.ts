// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import {
  agentItems,
  firstWords,
  folderOf,
  partsOf,
  projectsOf,
  whereOf,
} from '../../apps/dashboard/src/agents/model.js';
import type { ExpertView } from '../../apps/dashboard/src/computer/shared-types.js';
import type { AgentRow } from '../../apps/dashboard/src/types.js';

// Agents in the middle of MyPi Cloud (0.39, STEP2B): the server's experts and those of computers that are on, each once.
const KEYS = new Map([['github.com/acme/web', { id: 'p_web', name: 'web' }]]);
const row = (uid: string, data: Partial<AgentRow['data']> = {}): AgentRow => ({
  uid,
  updated: 2,
  computer: 'Desk',
  data: {
    scope: 'github.com/acme/web',
    scopeName: 'web',
    topicName: 'Releases',
    summary: 'Tag from main.',
    notes: ['n_1', 'n_2', 'n_3'],
    size: { notes: 3, sessions: 2, first: 1, last: 2, used: 0 },
    reason: null,
    writtenAt: 1,
    state: 'proposed',
    decided: null,
    name: null,
    slug: null,
    own: null,
    chosenAt: 1,
    ...data,
  },
});
const local = (id: number, more: Partial<ExpertView> = {}): ExpertView => ({
  id,
  scope: 'git:abc',
  topic: id,
  name: `Topic ${id}`,
  slug: `topic-${id}`,
  summary: `Summary ${id}.`,
  state: 'used',
  reason: null,
  notes: 4,
  sessions: 2,
  first: 1,
  last: 2,
  fresh: 0,
  changed: { name: false, summary: false },
  lost: false,
  created: 1,
  decided: 1,
  projectName: 'web',
  sessionsUsed: 0,
  ...more,
});
const desk = (experts: ExpertView[]) => ({
  link: 'L_desk',
  name: 'Desk',
  experts,
  scopes: new Map([['git:abc', { id: 'p_web', name: 'web' }]]),
});

describe('Agents of all your computers', () => {
  it('lists each expert once: the server’s, then those only on a computer that is on', () => {
    const items = agentItems(
      [row('x_1'), row('x_2', { state: 'used', slug: 'releases', own: 'My words.' })],
      KEYS,
      [
        desk([
          // Went to the server: listed from there.
          local(1, { uid: 'x_1', state: 'proposed' }),
          // Came from another computer: the server has it.
          local(-3, { uid: 'x_2', received: true }),
          // Never went: before the day, or its project syncs nowhere.
          local(4),
          // Rests on a note kept on the desk.
          local(5, { here: true, uid: 'x_9' }),
        ]),
      ],
    );
    // In use first, then by how many notes each rests on.
    expect(items.map((i) => i.key)).toEqual(['L_desk/4', 'L_desk/5', 'x_2', 'x_1']);
    const [only, kept, used, proposed] = items;
    expect(used).toMatchObject({
      uid: 'x_2',
      on: null,
      project: 'p_web',
      projectKey: 'github.com/acme/web',
      slug: 'releases',
      summary: 'My words.',
      madeOn: 'Desk',
    });
    expect(only).toMatchObject({ uid: null, on: { link: 'L_desk', id: 4 }, project: 'p_web' });
    expect(whereOf(only!, true)).toBe('On Desk');
    expect(whereOf(kept!, true)).toBe('Only on Desk: it rests on a note kept there');
    expect(whereOf(used!, true)).toBe('Made on Desk');
    expect(whereOf(used!, false)).toBeNull();
    // A proposal has no @name until it is taken into use or named.
    expect(proposed).toMatchObject({ slug: null, name: 'Releases', state: 'proposed' });
    // One project, one choice, whichever side its experts came from.
    expect(projectsOf(items)).toEqual([{ id: 'p_web', name: 'web' }]);
    expect(partsOf(items, 'p_web').used.map((i) => i.key)).toEqual(['L_desk/4', 'L_desk/5', 'x_2']);
    expect(partsOf(items, 'p_other').used).toEqual([]);
    // One whose topic is gone, from the server or a computer: the page offers only Not now.
    expect(items.map((i) => i.lost)).toEqual([false, false, false, false]);
    const gone = agentItems([row('x_3', { lost: true })], KEYS, [desk([local(6, { lost: true })])]);
    expect(gone.map((i) => i.lost)).toEqual([true, true]);
  });

  it('names the computer that made it as the rail does, without the "(mypi)" of its sign-in', () => {
    const [server] = agentItems([{ ...row('x_1'), computer: 'Desk (mypi)' }], KEYS, []);
    expect(server!.madeOn).toBe('Desk');
  });

  it('a project the server does not list stays apart, by its key or by its computer', () => {
    const [server] = agentItems(
      [row('x_1', { scope: 'gitroot:abc', scopeName: 'tool' })],
      KEYS,
      [],
    );
    expect(server).toMatchObject({ project: 'gitroot:abc', projectName: 'tool' });
    const [only] = agentItems([], KEYS, [{ ...desk([local(4)]), scopes: new Map() }]);
    expect(only).toMatchObject({
      project: 'L_desk:git:abc',
      projectName: 'web',
      localScope: 'git:abc',
    });
  });

  it('starts in its project’s folder, by the key or by the computer’s own id for it', () => {
    const folders = [
      { root: '/home/ann/site' },
      { root: '/home/ann/web', key: 'github.com/acme/web' },
      // Not linked to a team yet: the computer names it by its own id.
      { root: '/home/ann/robot', key: 'git:0123456789abcdef' },
    ];
    const ids = new Map([
      ['github.com/acme/web', 'git:aaaaaaaaaaaaaaaa'],
      ['git:0123456789abcdef', 'git:0123456789abcdef'],
    ]);
    expect(folderOf(['github.com/acme/web', null], folders, ids)).toBe('/home/ann/web');
    expect(folderOf([null, 'git:aaaaaaaaaaaaaaaa'], folders, ids)).toBe('/home/ann/web');
    // The server's address, and the id a computer works out from it.
    expect(folderOf(['github.com/acme/robot', 'git:0123456789abcdef'], folders, ids)).toBe(
      '/home/ann/robot',
    );
    expect(folderOf(['github.com/acme/api', null], folders, ids)).toBeNull();
    expect(firstWords({ slug: 'releases' }, '  tag 0.39 ')).toBe('@releases tag 0.39');
    expect(firstWords({ slug: 'releases' }, '')).toBe('@releases');
  });
});
