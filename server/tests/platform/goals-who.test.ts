// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Who may do what to a goal (0.36, STEP4): every person, in every state of a goal, by every route, from a computer and from
// the dashboard. The table here is written by hand from the plan, and not taken from `mayAct`.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { board } from '../helpers/goals.js';
import { acme, type Acme, type Computer } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
type State = Partial<Record<'owner' | 'offered' | 'taken' | 'passed' | 'done' | 'aside', unknown>>;
const ACTS = [
  ...['take', 'offer', 'refuse', 'free', 'aside', 'back', 'done', 'again', 'good', 'not-good'],
  ...['edit', 'delete', 'told', 'read', 'follow'],
];

it('nobody does what the table does not allow, and who is outside learns nothing', async () => {
  const { db } = server.ctx;
  // Chen wrote it. Ben is an owner of the project, Chen and Gus are in it, and the others are not.
  const { id } = (await board(a.chen).add(a.api, 'A goal', { check: { kind: 'look' } })).body;
  const [ben, chen, gus] = [a.ben.who.id, a.chen.who.id, a.gus.who.id];
  const row = () => db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as Record<string, never>;
  const first = { ...row() };
  const by = (owner: string, more: State = {}): State => ({ owner, taken: 1000, ...more });
  const [passed, done, aside] = [
    JSON.stringify({ how: 'look', at: 5 }),
    JSON.stringify({ at: Date.now(), how: 'said', by: gus }),
    JSON.stringify({ at: 5, by: gus }),
  ];
  const states: Record<string, State> = {
    free: {},
    'free, offered to Gus': { offered: gus },
    'Chen has it': by(chen),
    'Gus has it': by(gus),
    'Gus has it, offered to Ben': by(gus, { offered: ben }),
    'Gus has it, checked': by(gus, { passed }),
    'Gus has it, done': by(gus, { done }),
    'Gus has it, set aside': by(gus, { aside }),
    'free, set aside': { aside },
  };
  const may = (act: string, state: State, me: string): boolean => {
    const live = !state.aside && !state.done;
    const [own, free, wrote, leads] = [state.owner === me, !state.owner, me === chen, me === ben];
    switch (act) {
      case 'take':
        return live && !own && (free || state.offered === me);
      case 'offer':
        return live && (own || (free && wrote));
      case 'refuse':
        return live && state.offered === me;
      case 'free':
      case 'done':
        return live && own;
      case 'aside':
        return live && (own || leads || (free && wrote));
      case 'back':
        return !!state.aside && (own || wrote || leads);
      case 'again':
        return !state.aside && !!state.done && (own || wrote || leads);
      case 'good':
      case 'not-good':
        return live && !free && wrote;
      case 'edit':
        return live && free && wrote;
      case 'delete':
        return leads || (free && wrote);
      // Also while it is set aside: how its run ended is there when it comes back.
      case 'told':
        return !state.done && own;
      default:
        return true;
    }
  };
  const put = (state: State) => {
    const next = { ...first, ...state } as Record<string, never>;
    const names = Object.keys(next);
    db.exec('DELETE FROM goals; DELETE FROM goal_gone;');
    db.prepare(`INSERT INTO goals(${names.join()}) VALUES (${names.map(() => '?').join()})`).run(
      ...Object.values(next),
    );
  };
  const ask = (who: Computer, door: 'v1' | 'app', act: string, to: string) => {
    const call = (method: string, path: string, body?: object) =>
      door === 'v1' ? who.v1(method, path, body) : who.app(method, path, body);
    if (act === 'delete') return call('DELETE', `goals/${id}`);
    if (act === 'read') return call('GET', `goals/${id}`);
    if (act === 'follow') return call('PUT', `goals/${id}/follow`, { on: true });
    if (act === 'told') return call('PUT', `goals/${id}/told`, { branch: 'x' });
    const more = { offer: { to }, edit: { text: 'Other words' } }[act];
    return call('POST', `goals/${id}/act`, { act, ...more });
  };
  const people = { ben: a.ben, chen: a.chen, gus: a.gus, ann: a.ann, dara: a.dara, eve: a.eve };
  const inside = new Set([ben, chen, gus]);
  const wrong: string[] = [];
  for (const [name, state] of Object.entries(states))
    for (const [person, who] of Object.entries(people))
      for (const act of ACTS)
        for (const door of ['v1', 'app'] as const) {
          put(state);
          const before = JSON.stringify(row());
          const me = who.who.id;
          const { status } = await ask(
            who,
            door,
            act,
            state.owner === ben || me === ben ? chen : ben,
          );
          const same = JSON.stringify(row()) === before;
          const said = `${name} | ${person} ${act} by ${door}: ${status}`;
          // A page can never say that a check passed: there is no such route.
          const yes = inside.has(me) && may(act, state, me) && !(act === 'told' && door === 'app');
          if ((status === 200) !== yes) wrong.push(`${said}, should be ${yes}`);
          if (status !== 200 && !same) wrong.push(`${said}, and it changed`);
          if (!inside.has(me) && status !== 404) wrong.push(`${said}: they learn that it is there`);
        }
  expect(wrong).toEqual([]);
}, 45_000);
