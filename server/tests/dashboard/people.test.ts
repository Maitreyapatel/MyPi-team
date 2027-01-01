// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import { MESSAGE_ID, THREAD_ID, THREAD_LIMITS, type ThreadMessage } from '@mypi/protocol';
import { LIMIT } from '../../vendor/mypi-client/apps/web/src/people/model.js';
import {
  addressOf,
  arrived,
  lineOf,
  mayHaveDraft,
  messagesOf,
  newId,
  sendId,
} from '../../apps/dashboard/src/people/model.js';
import { cloudFrame, cloudModel, serverName } from '../../apps/dashboard/src/shell.js';
import type { Route } from '../../apps/dashboard/src/routes.js';
import type { Me, ThreadPage } from '../../apps/dashboard/src/types.js';

// A thread as the dashboard draws it, from what the server says. Ann asked Ben.
const said = (author: string, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id: newId('tm'),
  author,
  via: 'person',
  text,
  sources: [],
  at: 1000,
  ...extra,
});
const thread = (extra: Partial<ThreadPage> = {}): ThreadPage => ({
  id: 'th_1',
  team: 't_acme',
  asker: 'u_ann',
  owner: 'u_ben',
  askerName: 'Ann',
  ownerName: 'Ben',
  kind: 'ask',
  project: null,
  title: 'Which port?',
  state: 'waiting',
  created: 1000,
  updated: 1000,
  seq: 5,
  seen: 0,
  place: null,
  needsYou: false,
  unread: false,
  messages: [said('u_ann', 'Which port?')],
  ...extra,
});
const teams = [{ id: 't_acme', name: 'Acme' }];

describe('a thread on the dashboard', () => {
  it('reads as yours or as a teammate’s, by who asked', () => {
    const anns = lineOf(thread(), 'u_ann', teams);
    expect(anns).toMatchObject({
      mine: true,
      with: { id: 'u_ben', name: 'Ben' },
      team: { id: 't_acme', name: 'Acme' },
      words: "Waiting for Ben's computer.",
      sending: false,
      notSent: null,
    });
    const bens = lineOf(thread({ needsYou: true }), 'u_ben', teams);
    expect(bens).toMatchObject({
      mine: false,
      with: { id: 'u_ann', name: 'Ann' },
      needsYou: true,
      words: 'Waiting for you.',
    });
    // A team just left, before the page has read your teams again.
    expect(lineOf(thread(), 'u_ann', []).team.name).toBe('Your team');
  });

  it('names a project you are in, and shows the address of one you are not', () => {
    const project = 'github.com/acme/api';
    const at = (t: ThreadPage) => lineOf(t, 'u_ann', teams).project;
    expect(at(thread())).toBeNull();
    expect(at(thread({ project }))).toEqual({ key: project, name: project });
    expect(at(thread({ project, place: { id: 'p_1', name: 'api' } }))).toEqual({
      key: project,
      name: 'api',
    });
  });

  it('says who wrote each message, and lets you take back yours but not the first', () => {
    const t = thread({
      messages: [
        said('u_ann', 'Which port?'),
        said('u_ben', '8080.', { via: 'mypi', sources: [{ kind: 'page' }] }),
        said('u_ann', 'And staging?'),
        said('u_ben', '4310.'),
      ],
    });
    const read = (me: string) => messagesOf(t, me).map((m) => [m.by, m.mine, m.canTakeBack]);
    expect(read('u_ann')).toEqual([
      ['You', true, false],
      ["Ben's MyPi", false, false],
      ['You', true, true],
      ['Ben', false, false],
    ]);
    expect(read('u_ben')).toEqual([
      ['Ann', false, false],
      ['Your MyPi', true, true],
      ['Ann', false, false],
      ['You', true, true],
    ]);
  });

  it('says a draft may be there by what the thread is, for its person only', () => {
    const answered = (via: 'person' | 'mypi') =>
      thread({
        state: 'answered',
        messages: [said('u_ann', 'Which port?'), said('u_ben', '8080.', { via })],
      });
    // It waits for Ben; or his MyPi answered by itself, and may have more to say.
    expect(mayHaveDraft(thread({ state: 'passed', needsYou: true }), 'u_ben')).toBe(true);
    expect(mayHaveDraft(answered('mypi'), 'u_ben')).toBe(true);
    // He answered himself, or his MyPi is at it still.
    expect(mayHaveDraft(answered('person'), 'u_ben')).toBe(false);
    expect(mayHaveDraft(thread(), 'u_ben')).toBe(false);
    // Never to Ann, whatever the state.
    for (const t of [thread({ state: 'passed' }), answered('mypi'), answered('person')])
      expect(mayHaveDraft(t, 'u_ann')).toBe(false);
  });
});

describe('what a page sends', () => {
  it('has long random ids of the protocol’s form, and its sizes', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newId('th')));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(THREAD_ID);
    expect(newId('tm')).toMatch(MESSAGE_ID);
    expect(LIMIT.message).toBe(THREAD_LIMITS.text);
  });

  it('has the same id when the same words go again, until they arrived', () => {
    const body = { to: 'u_ben', text: 'Which port?' };
    const first = sendId('th', 'ask:u_ben', body);
    expect(sendId('th', 'ask:u_ben', { ...body })).toBe(first);
    // Other words, or another place, are something else.
    expect(sendId('tm', 'own:th_1', body)).not.toBe(first);
    const second = sendId('th', 'ask:u_ben', { ...body, text: 'Which host?' });
    expect(second).not.toBe(first);
    arrived('ask:u_ben');
    expect(sendId('th', 'ask:u_ben', { ...body, text: 'Which host?' })).not.toBe(second);
  });

  it('takes a project’s address as it is copied from a browser or a remote', () => {
    for (const text of [
      'github.com/acme/api',
      ' https://github.com/acme/api ',
      'https://github.com/acme/api/',
      'https://github.com/acme/api.git',
    ])
      expect(addressOf(text)).toBe('github.com/acme/api');
    expect(addressOf('  ')).toBe('');
  });
});

describe('People in the rail', () => {
  const me = (...teams: { personal: boolean }[]) =>
    ({
      server: { name: 'MyPi Cloud', mode: 'cloud' },
      user: { id: 'u_ann', name: 'Ann', operator: false },
      teams,
    }) as unknown as Me;
  const people = (who: Me, route: Route, here?: string) =>
    cloudModel({
      me: who,
      views: [],
      projects: null,
      today: null,
      route,
      ...(here ? { here } : {}),
    }).footer.people;

  it('is there for someone in a team, and open on each page about people', () => {
    const mine = me({ personal: true }, { personal: false });
    expect(people(mine, { page: 'home' })).toEqual({ label: 'People', href: '#/people' });
    for (const route of [
      { page: 'people' },
      { page: 'person', person: 'u_ben' },
      { page: 'thread', thread: 'th_1' },
      { page: 'your-mypi' },
    ] as const)
      expect(people(mine, route)).toEqual({ label: 'People', href: '#/people', current: true });
    // Nobody to ask in a private workspace.
    expect(people(me({ personal: true }), { page: 'home' })).toBeUndefined();
  });

  it('0.36: Board is under Work for the same people, and leads to the dashboard from a computer’s page', () => {
    const work = (who: Me, route: Route, here?: string) => {
      const model = cloudModel({
        me: who,
        views: [],
        projects: null,
        today: null,
        route,
        ...(here ? { here } : {}),
      });
      return [model.places.work.board, model.current];
    };
    const mine = me({ personal: true }, { personal: false });
    expect(work(mine, { page: 'home' })).toEqual(['#/board', { place: 'today' }]);
    for (const route of [{ page: 'board' }, { page: 'goal', goal: 'g_1' }] as const)
      expect(work(mine, route)).toEqual(['#/board', { place: 'work', work: 'board' }]);
    expect(work(me({ personal: true }), { page: 'home' })[0]).toBeUndefined();
    expect(work(mine, { page: 'missing' }, 'L1')[0]).toBe('/app#/board');
    expect(cloudFrame(mine, [], 'L1').board).toBe('/app#/board');
  });

  it('0.39: Agents is a place of its own, for everybody, and a computer’s page leads to it', () => {
    const more = (who: Me, route: Route, here?: string) =>
      cloudModel({
        me: who,
        views: [],
        projects: null,
        today: null,
        route,
        ...(here ? { here } : {}),
      }).places.more;
    expect(more(me({ personal: true }), { page: 'home' })?.[0]).toEqual({
      label: 'Agents',
      href: '#/agents',
    });
    for (const route of [
      { page: 'agents', project: null },
      { page: 'expert', uid: 'x_1' },
    ] as const)
      expect(more(me({ personal: true }), route)?.[0]).toEqual({
        label: 'Agents',
        href: '#/agents',
        current: true,
      });
    expect(cloudFrame(me({ personal: true }), [], 'L1').agents).toBe('/app#/agents');
  });

  it('leads to the dashboard from a computer’s page, as Team does', () => {
    const mine = me({ personal: false });
    expect(people(mine, { page: 'missing' }, 'L1')?.href).toBe('/app#/people');
    expect(cloudFrame(mine, [], 'L1')).toMatchObject({
      people: '/app#/people',
      team: '/app#/teams',
    });
  });

  it('says whose server this is: MyPi Cloud, or the name a team gave its own', () => {
    const at = (server: { name: string; mode: string }) => {
      const who = { ...me({ personal: false }), server } as unknown as Me;
      const model = cloudModel({
        me: who,
        views: [],
        projects: null,
        today: null,
        route: { page: 'home' },
      });
      return [model.brand?.label, cloudFrame(who, [], 'L1').brand?.label, serverName(who)];
    };
    // On a team's own server nobody may think that their notes are on MyPi Cloud (0.35.5).
    expect(at({ name: 'Acme', mode: 'team' })).toEqual(['Acme', 'Acme', 'Acme']);
    expect(at({ name: '', mode: 'team' })).toEqual(['MyPi', 'MyPi', 'MyPi']);
    expect(at({ name: 'whatever', mode: 'cloud' })).toEqual(Array(3).fill('MyPi Cloud'));
    expect(serverName(null)).toBe('MyPi');
  });
});
