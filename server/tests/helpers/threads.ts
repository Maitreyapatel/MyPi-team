// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team for the thread tests (0.35, STEP3 A5): Ann does UI in acme/web, Ben does backend in
// acme/api. They are in one team, which shows nobody a project by itself, and share no project. Chen
// is in the team and in Ben's project, Dara owns the team, Gus is a guest of Ben's project only, and
// Eve is not here at all.
import { randomBytes } from 'node:crypto';
import { createTeam, createUser, issueToken, joinTeam, provision } from '@mypi/platform';
import {
  agentUid,
  rulesPrint,
  type AgentDraft,
  type AgentRecord,
  type ClaimAnswer,
  type MeResponse,
  type MessageBody,
  type PushResult,
  type SeenAnswer,
  type ThreadBody,
  type ThreadDetail,
  type ThreadsAnswer,
  type ThreadState,
} from '@mypi/protocol';
import { changed, count, insertThread } from '../../packages/platform/src/thread-store.js';
import { app, note, op, v1, type Cloud, type Person } from './cloud.js';
import { openSse } from './links.js';

type Server = Pick<Cloud, 'ctx' | 'base'>;
export interface Refusal {
  error: { message: string; code?: string };
}
let n = 0;
/** A pull request of Ben's project. */
export const PULL = 'https://github.com/acme/api/pull/12';
/** Ids as a sender makes them: long and random. */
export const threadId = () => `th_${randomBytes(18).toString('base64url')}`;
export const messageId = () => `tm_${randomBytes(18).toString('base64url')}`;

/** A person with one signed-in computer and one browser, made directly (sign-up has its tests). */
export async function newPerson(server: Server, name: string): Promise<Person> {
  const { ctx } = server;
  const user = await createUser(ctx.db, {
    name,
    email: `${name.toLowerCase()}@example.com`,
    password: 'correct horse battery',
  });
  provision(ctx, user);
  const id = String(user.id);
  return {
    name,
    email: String(user.email),
    id,
    token: issueToken(ctx.db, id, 'device', `${name}'s laptop`).token,
    cookie: `mypi_s=${issueToken(ctx.db, id, 'web', 'Browser').token}`,
  };
}
/** The id of a sign-in, as the server keeps it. */
export const signInOf = (token: string) => /^mpt_([\w-]{12})_/.exec(token)![1]!;

/** One of a person's computers: its sign-in, and the rules it holds. */
export class Computer {
  readonly rules = new Map<string, { at: number; deleted: boolean; data: AgentRecord | object }>();
  constructor(
    readonly server: Server,
    readonly who: Person,
    readonly token = who.token,
  ) {}
  get stamp() {
    return Math.max(0, ...[...this.rules.values()].map((rule) => rule.at));
  }
  get print() {
    return rulesPrint(
      [...this.rules].map(([uid, rule]) => ({ uid, ...rule, data: { ...rule.data } })),
    );
  }
  /** Keep a rule here, as the page of Your MyPi does. It goes nowhere yet. */
  set(rule: AgentDraft, at = this.stamp + 1) {
    const uid = agentUid(this.who.id, rule);
    this.rules.set(uid, { at, deleted: false, data: { ...rule, at } });
    return uid;
  }
  takeBack(rule: AgentDraft, at = this.stamp + 1) {
    const uid = agentUid(this.who.id, rule);
    this.rules.set(uid, { at, deleted: true, data: { what: rule.what, at } });
    return uid;
  }
  /** Sync them all to the person's own project, as `me:` notes go. */
  async sync() {
    const mine = await this.v1<MeResponse>('GET', 'me');
    const own = mine.body.projects.find((p) => p?.remote === 'me:')!.id;
    const pushed = await this.v1<{ results: PushResult[] }>('POST', 'push', {
      ops: [...this.rules].map(([uid, rule]) =>
        op(own, {
          kind: 'agent',
          uid,
          patch: rule.data as Record<string, unknown>,
          ...(rule.deleted ? { deleted: true } : {}),
        }),
      ),
    });
    const bad = pushed.body.results.find((r) => !r.ok);
    if (bad) throw new Error(`agent record refused: ${bad.error}`);
  }
  /** Send the switch for a team with the stamp and print of the rules here. */
  put(team: string, on: Partial<{ on: boolean; answers: boolean; code: boolean; work: boolean }>) {
    return this.v1<{ stamp: number } & Refusal>('PUT', `teams/${team}/agent`, {
      on: true,
      answers: true,
      code: true,
      work: true,
      ...on,
      stamp: this.stamp,
      rules: this.print,
    });
  }
  claim(thread: string, body: object = { stamp: this.stamp, rules: this.print }) {
    return this.v1<ClaimAnswer & Refusal>('POST', `threads/${thread}/claim`, body);
  }
  /** Answer as the person's MyPi. */
  answer(thread: string, text: string, extra: Partial<MessageBody> = {}) {
    return this.say(thread, text, { via: 'mypi', sources: [{ kind: 'page' }], ...extra });
  }
  say(thread: string, text: string, extra: Partial<MessageBody> = {}) {
    return this.v1<ThreadDetail & Refusal>('POST', `threads/${thread}/messages`, {
      id: messageId(),
      text,
      via: 'person',
      ...extra,
    });
  }
  /** Say as the person's MyPi that the work is a pull request now: the address goes with it. */
  propose(thread: string, address = PULL, extra: Partial<MessageBody> = {}) {
    const text = `The pull request is open: ${address}`;
    return this.say(thread, text, { via: 'mypi', ...extra });
  }
  move(thread: string, from: string, state: string) {
    return this.v1<ThreadDetail & Refusal>('POST', `threads/${thread}/state`, { from, state });
  }
  /** Say that this person looked at a thread as it was at `seq`. */
  look(thread: string, seq: number) {
    return this.v1<SeenAnswer & Refusal>('POST', `threads/${thread}/seen`, { seq });
  }
  ask(team: string, to: string, text: string, extra: Partial<ThreadBody> = {}) {
    return this.v1<ThreadDetail & Refusal>('POST', `teams/${team}/threads`, {
      id: threadId(),
      to,
      kind: 'ask',
      text,
      ...extra,
    });
  }
  read(thread: string) {
    return this.v1<ThreadDetail & Refusal>('GET', `threads/${thread}`);
  }
  list(since = 0) {
    return this.v1<ThreadsAnswer>('GET', `threads?since=${since}`);
  }
  v1<T>(method: string, path: string, body?: unknown) {
    // The limits of calls each minute have tests of their own.
    this.server.ctx.hits.clear();
    return v1<T>(this.server.base, this.token, method, path, body, 3);
  }
  /** What this person's browser gets from the dashboard's API. */
  app<T>(method: string, path: string, body?: unknown) {
    this.server.ctx.hits.clear();
    return app<T>(this.server.base, this.who.cookie, method, path, body);
  }
  /** Another computer of the same person, with the same rules as this one now. */
  second(label = 'a desktop') {
    const token = issueToken(this.server.ctx.db, this.who.id, 'device', label).token;
    const other = new Computer(this.server, this.who, token);
    for (const [uid, rule] of this.rules) other.rules.set(uid, rule);
    return other;
  }
  /** The events the server sends this computer, as they come. */
  events = () =>
    openSse(`${this.server.base}/v1/events`, { authorization: `Bearer ${this.token}` });
}

/** The team, its people and their computers. Ben's MyPi is on, and his rules are synced. */
export async function acme(server: Server) {
  const { db } = server.ctx;
  const people = {} as Record<'ann' | 'ben' | 'chen' | 'dara' | 'gus' | 'eve', Computer>;
  for (const name of ['Ann', 'Ben', 'Chen', 'Dara', 'Gus', 'Eve'] as const)
    people[name.toLowerCase() as keyof typeof people] = new Computer(
      server,
      await newPerson(server, name),
    );
  const { ann, ben, chen, dara, gus } = people;
  const made = createTeam(db, dara.who.id, 'Acme');
  const team = String(made.id);
  // Being in it shows nobody a project.
  db.prepare('UPDATE teams SET open = 0 WHERE id = ?').run(team);
  // One after the other, also where all three fit into one millisecond: a restore asks who came first.
  const came = db.prepare(
    'UPDATE team_members SET joined = joined + ? WHERE team = ? AND user = ?',
  );
  [ann, ben, chen].forEach((who, later) => {
    joinTeam(db, team, who.who.id);
    came.run(later, team, who.who.id);
  });
  const project = async (who: Computer, name: string) =>
    (
      await who.v1<{ id: string }>('POST', 'projects', {
        name,
        remote: `github.com/acme/${name}`,
        team,
      })
    ).body.id;
  const web = await project(ann, 'web');
  const api = await project(ben, 'api');
  const join = db.prepare(
    "INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)",
  );
  for (const who of [chen, gus]) join.run(api, who.who.id);
  ben.set({ what: 'page', text: 'I own the API.' }, 100);
  ben.set({ what: 'team', team, on: true, answers: true, code: true, work: true }, 110);
  await ben.sync();
  const put = await ben.put(team, {});
  if (put.status !== 200) throw new Error(`the switch was refused: ${put.status}`);
  /** Ben shares a note in a project of his. */
  const share = async (uid: string, text: string, where = api, more: object = {}, who = ben) => {
    const pushed = await who.v1<{ results: PushResult[] }>('POST', 'push', {
      ops: [
        op(where, {
          kind: 'note',
          uid,
          patch: note(text, { learned: 1_700_000_000_000 + n++, ...more }),
        }),
      ],
    });
    if (!pushed.body.results[0]!.ok) throw new Error(pushed.body.results[0]!.error);
    return uid;
  };
  return { ...people, team, slug: String(made.slug), web, api, share };
}
export type Acme = Awaited<ReturnType<typeof acme>>;

/** How a thread ends: a question by who answered it, if anyone, and a request by how far it came. */
export type Ends =
  | 'mypi'
  | 'back'
  | 'passed'
  | 'person'
  | 'open'
  | 'started'
  | 'proposed'
  | 'merged';
/**
 * A thread between two people that began at a time and ended like this, counted as the handlers count
 * it and without their limits. `clock` sets what `Date.now` says, which the caller holds.
 */
export function threadThatEnds(
  server: Server,
  team: string,
  asker: Computer,
  owner: Computer,
  ends: Ends,
  at: number,
  clock: (at: number) => void,
) {
  const { db } = server.ctx;
  const work = ['started', 'proposed', 'merged'].includes(ends);
  clock(at);
  const who = { team, asker: asker.who.id, owner: owner.who.id };
  const kind = work ? 'work' : 'ask';
  const row = insertThread(
    db,
    { id: threadId(), ...who, kind, project: null, title: 'Counted' },
    'Counted',
  );
  const move = (state: ThreadState, action: 'message' | 'state' | 'takeback', byMyPi = false) => {
    changed(db, row, owner.who.id, action, state, byMyPi);
    row.state = state;
  };
  if (ends === 'mypi' || ends === 'back') move('answered', 'message', true);
  if (ends === 'back') move('passed', 'takeback');
  if (ends === 'passed' || ends === 'person') move('passed', 'state');
  if (ends === 'person') move('answered', 'message');
  if (!work) return;
  move('passed', 'state');
  move('working', 'state');
  if (ends === 'started') return;
  // Five hours after it was asked for.
  clock(at + 5 * 3_600_000);
  move('checked', 'state');
  move('proposed', 'message', true);
  if (ends === 'merged') count(db, row, 'merged', Date.now());
}
