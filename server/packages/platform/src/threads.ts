// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Threads between two people of a team, through their MyPis (0.35, STEP3 A5 and A6, feature
// `threads`): one set of handlers for computers (`/v1`) and the dashboard (`/app/api`). What goes
// over the wire, its sizes and the moves a thread may make are the protocol's (vendored threads.ts).
//
// Three rules hold everything here:
// - A thread is for its two people. Every handler starts from `threadOf`, and anyone else gets the
//   answer for a thread that does not exist (thread-store.ts).
// - One computer at a time answers as someone's MyPi, with that person's newest rules: it claims
//   the thread, and its rules are compared when it claims and again when its answer arrives.
// - What a person wrote themselves needs no claim. A page of the dashboard is always the person.
//
// A message moves its thread by itself, in the same step, where the protocol's table has the move:
// the asker's to `waiting`, the asked person's to `answered`, and the one with a pull request to
// `proposed`. So an answer is never there without its state, nor the state without its answer.
import {
  agentUid,
  EVERYONE,
  firstMessageId,
  CLOCK_AHEAD,
  isAgentTime,
  isAhead,
  mayMove,
  messageProblem,
  rulesPrint,
  seenProblem,
  THREAD_CODES,
  THREAD_LIMITS,
  THREAD_STATES,
  threadBodyProblem,
  threadTitle,
  type AgentAllow,
  type AgentDraft,
  type ClaimAnswer,
  type ClaimBody,
  type MessageBody,
  type SeenAnswer,
  type SeenBody,
  type StateBody,
  type TeamAgent,
  type TeamAgentAnswer,
  type TeamAgentBody,
  type TeamAgentsAnswer,
  type ThreadActor,
  type ThreadBody,
  type ThreadDetail,
  type ThreadKind,
  type ThreadsAnswer,
  type ThreadSource,
  type ThreadState,
} from '@mypi/protocol';
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import {
  CLOCK_WORDS,
  getMeta,
  memberProjects,
  now,
  role,
  transaction,
  type Db,
  type Row,
} from './db.js';
import { isWhole } from './names.js';
import { costOf, needDisk, needRoom } from './room.js';
import { requireTeam } from './team-routes.js';
import {
  addMessage,
  afterTakeBack,
  changed,
  claimOf,
  dropClaim,
  dropMessage,
  forgetThreads,
  insertThread,
  keepPull,
  knows,
  markSeen,
  messageIn,
  peopleOf,
  projectIn,
  seenOf,
  startedTooMany,
  takenBackBy,
  tellThreads,
  threadDetail,
  threadHead,
  threadOf,
  threadsSince,
  type ThreadHead,
} from './thread-store.js';
import {
  countIfMerged,
  isIn,
  lastPull,
  placesOf,
  pullAddress,
  pullSentence,
  type PullAddress,
} from './thread-pull.js';

/** One thread as the dashboard's page of it reads it. */
export type ThreadPage = ThreadDetail & ThreadHead;
/** Who calls: the person, their sign-in, and whether that is a computer's or a browser's. */
interface By {
  me: string;
  token: string;
  computer: boolean;
}
const by = (call: Call): By => ({
  me: String(call.user.id),
  token: String(call.token.id),
  computer: call.token.kind === 'device',
});
/** The team of a path, for someone in it. A guest of one project is not. */
function teamOf(ctx: Ctx, key: string, me: string): string {
  const { team } = requireTeam(ctx, key, me);
  if (team.personal) fail(409, 'A private workspace has one person, so there is nobody to ask.');
  return String(team.id);
}
/** Whether a body has these fields and no other. */
const hasOnly = (body: Record<string, unknown>, names: string[]) =>
  names.every((name) => name in body) && Object.keys(body).every((key) => names.includes(key));
/** Whether these are a stamp (0: no rule yet) and a print. A stamp from the future is said to be one. */
function areRules(stamp: unknown, rules: unknown): boolean {
  if (isAhead(stamp, now())) fail(400, CLOCK_WORDS, CLOCK_AHEAD);
  return (
    (stamp === 0 || isAgentTime(stamp)) && typeof rules === 'string' && /^[0-9a-f]{64}$/.test(rules)
  );
}

/**
 * Text with half of a character in it is refused: the database keeps such a half as another
 * character, so the same message sent again would be another one.
 */
function whole(...texts: string[]) {
  if (!texts.every(isWhole)) fail(400, 'The text holds half of a character. Write it again.');
}

// ─── A person's switch and rules ────────────────────────────────────────────────────────────────

interface Agent {
  name: string;
  on: boolean;
  answers: boolean;
  code: boolean;
  work: boolean;
  stamp: number;
  rules: string;
}
/** Someone's MyPi in a team, off until they turn it on there. Null for someone not in the team. */
export function agentOf(db: Db, team: string, user: string): Agent | null {
  const row = db
    .prepare(
      `SELECT u.name, u.disabled, a."on", a.answers, a.code, a.work, a.stamp, a.rules
       FROM team_members m JOIN users u ON u.id = m.user
       LEFT JOIN team_agents a ON a.team = m.team AND a.user = m.user
       WHERE m.team = ? AND m.user = ?`,
    )
    .get(team, user) as Row | undefined;
  if (!row) return null;
  const on = !!row.on && !row.disabled;
  return {
    name: String(row.name),
    on,
    answers: on && !!row.answers,
    code: on && !!row.code,
    work: on && !!row.work,
    stamp: Number(row.stamp ?? 0),
    rules: String(row.rules ?? ''),
  };
}
type OwnRules = Map<string, { deleted: boolean; at: number; data: Record<string, unknown> }>;
/** Someone's rules as this server last read them, with their print; `as` says what it read. */
interface Held {
  as: string;
  own: OwnRules;
  print: string;
}
const held = new WeakMap<Db, Map<string, Held>>();
/** For so many people at once the rules stay read. */
const HOLDS = 500;
/**
 * The page and rules a person's computers keep in their `me:` project here, by their ids, those
 * taken back included, with the print of all. Null when there is none at all: on a team server, and
 * for someone whose computers do not sync notes about them. They are read, and their print worked
 * out, once after a change: every write of a record gives it a new number.
 */
function rulesOf(db: Db, user: string): Held | null {
  const from = `FROM projects p
     JOIN teams t ON t.id = p.team AND t.personal = 1 AND t.created_by = ?1
     JOIN records r ON r.project = p.id AND r.kind = 'agent' AND r.author = ?1
     WHERE p.remote = 'me:'`;
  const { n, seq } = db.prepare(`SELECT COUNT(*) AS n, MAX(r.seq) AS seq ${from}`).get(user) as {
    n: number;
    seq: number | null;
  };
  const people = held.get(db) ?? new Map<string, Held>();
  held.set(db, people);
  const as = `${n} ${seq}`;
  const known = people.get(user);
  if (known?.as === as) return known;
  people.delete(user);
  if (!n) return null;
  const own: OwnRules = new Map(
    (db.prepare(`SELECT r.uid, r.deleted, r.data ${from}`).all(user) as Row[]).map((row) => {
      const data = JSON.parse(String(row.data)) as Record<string, unknown>;
      return [String(row.uid), { deleted: !!row.deleted, at: Number(data.at), data }];
    }),
  );
  const print = rulesPrint([...own].map(([uid, record]) => ({ uid, ...record })));
  if (people.size >= HOLDS) people.delete(people.keys().next().value!);
  people.set(user, { as, own, print });
  return people.get(user)!;
}
/**
 * Whether these are a person's newest rules, as far as this server can tell: no older than the
 * stamp any of their computers sent last, and with the print of the rules it holds itself. Where it
 * holds none, the print that came with that stamp. A computer that lacks one rule, whenever that
 * rule was made, or holds one more, does not fit.
 */
function areNewest(db: Db, user: string, agent: Agent, stamp: number, rules: string): boolean {
  if (stamp < agent.stamp) return false;
  return rules === (rulesOf(db, user)?.print ?? agent.rules);
}

// ─── What an answer came from ───────────────────────────────────────────────────────────────────

/** What a person's rules, as this server holds them, open for one asker in one team. */
function openedBy(own: OwnRules, owner: string, asker: string, team: string) {
  const live = <T>(draft: AgentDraft) => {
    const record = own.get(agentUid(owner, draft));
    return record && !record.deleted ? (record.data as T) : null;
  };
  const allows = [...own.values()]
    .filter((record) => !record.deleted && record.data.what === 'allow')
    .map((record) => record.data as unknown as AgentAllow)
    .filter((rule) => rule.team === team);
  return {
    /** Whether a project's shared notes may answer them. `reads`: they are in the project. */
    project(key: string, reads: boolean): boolean {
      const chosen = live<{ use: string }>({ what: 'project', project: key, use: 'ask' })?.use;
      if (chosen === 'never') return false;
      const more = allows.some(
        (rule) =>
          rule.project === key &&
          rule.notes &&
          (rule.person === asker || (rule.person === EVERYONE && reads)),
      );
      return more || chosen === 'team' || ((chosen ?? 'people') === 'people' && reads);
    },
    /** Whether any rule opens more than shared notes to them. `reads`: they are in a project. */
    more: (reads: (key: string) => boolean): boolean =>
      allows.some(
        (rule) =>
          (rule.notes || rule.about) &&
          (rule.person === asker || (rule.person === EVERYONE && reads(rule.project))),
      ),
    page: !!live<{ text: string }>({ what: 'page', text: '' })?.text,
  };
}
/**
 * The sources of an answer, as they are kept. This server checks what it can know:
 * - a shared note is one its author has in this team now: live, in use, not waiting for an OK, and
 *   quoted word for word. Its project's name and its date are written from the note itself, so
 *   neither can carry anything else;
 * - for an answer that went by itself, that the rules this server holds open each source to this
 *   asker, and that it used no file. Where it holds no rules, the computer's word is all there is:
 *   that computer has the newest ones. What a person sends themselves, they opened by sending it.
 * What a private note or the page said, and which file was read, only that computer knows.
 */
function sourcesOf(db: Db, thread: Row, message: MessageBody): ThreadSource[] {
  const [team, owner, asker] = [thread.team, thread.owner, thread.asker].map(String) as [
    string,
    string,
    string,
  ];
  const alone = message.via === 'mypi';
  const own = alone ? rulesOf(db, owner)?.own : null;
  const opened = own ? openedBy(own, owner, asker, team) : null;
  const closed = (what: string): never =>
    fail(400, `Your rules do not open ${what} to this teammate, so you send this answer yourself.`);
  const notes = db.prepare(
    `SELECT p.id, p.name, p.remote, r.data, r.created FROM projects p
     JOIN records r ON r.project = p.id AND r.kind = 'note' AND r.uid = ?
     WHERE p.team = ? AND p.merged_into IS NULL AND r.author = ? AND r.deleted = 0`,
  );
  return (message.sources ?? []).map((source): ThreadSource => {
    if (source.kind === 'file')
      return alone
        ? fail(400, 'An answer that used your code is a draft for you to send.')
        : source;
    if (source.kind === 'own') {
      const more = !opened || opened.more((key) => !!projectIn(db, team, key, asker));
      return more ? source : closed('your own notes');
    }
    if (source.kind === 'page') return !opened || opened.page ? source : closed('your page');
    for (const row of notes.all(source.uid, team, owner) as Row[]) {
      const data = JSON.parse(String(row.data)) as Record<string, unknown>;
      if (data.text !== source.text || data.held === true) continue;
      if (data.status !== 'active' && data.status !== 'pinned') continue;
      const reads = !!role(db, String(row.id), asker);
      if (opened && !opened.project(String(row.remote), reads)) closed('that project');
      const learned = Math.round(Number(data.learned));
      return {
        kind: 'note',
        uid: source.uid,
        project: String(row.name),
        text: source.text,
        at: isAgentTime(learned) ? learned : Number(row.created),
      };
    }
    return fail(
      400,
      'A quoted note is not one you share with this team now. Sync, then try again.',
    );
  });
}

// ─── The handlers ───────────────────────────────────────────────────────────────────────────────

/** One change of a thread in one transaction; then its people are told, and the caller reads it. */
function change(ctx: Ctx, call: Call, run: (thread: Row, who: By) => boolean): ThreadDetail {
  const { db } = ctx;
  const who = by(call);
  const done = transaction(db, () => {
    const thread = threadOf(db, call.params.thread!, who.me);
    const news = run(thread, who);
    const next = threadOf(db, call.params.thread!, who.me);
    return { news, next, detail: threadDetail(db, next, who.me) };
  });
  if (done.news)
    tellThreads(
      ctx,
      peopleOf(done.next).map((user) => [user, String(done.next.id)]),
    );
  return done.detail;
}
const movedOn = (message = 'This thread has moved on since. Look at it again.'): never =>
  fail(409, message, THREAD_CODES.movedOn);
const claimed = (): never =>
  fail(409, 'Another of your computers is at this thread now.', THREAD_CODES.claimed);

/** A team's people by name, each with whether their MyPi is on and what it takes. */
export function agentsIn(db: Db, team: string): TeamAgent[] {
  const people = db
    .prepare(
      `SELECT u.id FROM team_members m JOIN users u ON u.id = m.user WHERE m.team = ?
       ORDER BY u.name COLLATE NOCASE, u.id`,
    )
    .all(team) as Row[];
  return people.map(({ id }) => {
    const { name, on, answers, work } = agentOf(db, team, String(id))!;
    return { id: String(id), name, on, answers, work };
  });
}
const listAgents = (ctx: Ctx, call: Call): TeamAgentsAnswer => ({
  people: agentsIn(ctx.db, teamOf(ctx, call.params.team!, by(call).me)),
});
/**
 * The caller's own switch for a team, with the stamp and print of their rules. One with an older
 * stamp changes nothing at all: a computer that was off never turns back on what another turned off.
 */
function putAgent(ctx: Ctx, call: Call): TeamAgentAnswer {
  const { me } = by(call);
  const team = teamOf(ctx, call.params.team!, me);
  const body = call.body as unknown as TeamAgentBody;
  const flags = [body.on, body.answers, body.code, body.work];
  if (
    !hasOnly(call.body, ['on', 'answers', 'code', 'work', 'stamp', 'rules']) ||
    !flags.every((flag) => typeof flag === 'boolean') ||
    !areRules(body.stamp, body.rules)
  )
    fail(400, 'Send { on, answers, code, work, stamp, rules }.');
  const [on, answers, code, work] = flags.map(Number) as [number, number, number, number];
  ctx.db
    .prepare(
      `INSERT INTO team_agents(team, user, "on", answers, code, work, stamp, rules, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(team, user) DO UPDATE SET "on" = excluded."on", answers = excluded.answers,
         code = excluded.code, work = excluded.work, stamp = excluded.stamp,
         rules = excluded.rules, at = excluded.at WHERE excluded.stamp >= team_agents.stamp`,
    )
    .run(team, me, on, answers, code, work, body.stamp, body.rules, now());
  return { stamp: agentOf(ctx.db, team, me)!.stamp };
}
/** Start a thread with a teammate. The same one sent again changes nothing. */
function startThread(ctx: Ctx, call: Call): ThreadDetail {
  const { db } = ctx;
  const { me } = by(call);
  const team = teamOf(ctx, call.params.team!, me);
  const problem = threadBodyProblem(call.body);
  if (problem) fail(400, problem);
  const { id, to, kind, text, project = null } = call.body as unknown as ThreadBody;
  whole(text);
  const { thread, fresh } = transaction(db, () => {
    const mine = db.prepare('SELECT * FROM threads WHERE id = ? AND asker = ?').get(id, me) as
      | Row
      | undefined;
    if (mine) {
      const same =
        mine.team === team &&
        mine.owner === to &&
        mine.kind === kind &&
        mine.project === project &&
        messageIn(db, mine, firstMessageId(id))?.body === text;
      if (!same) fail(409, 'You already started another thread with this id.');
      return { thread: mine, fresh: false };
    }
    // Another person's thread by this id is not mentioned: this one starts all the same.
    if (knows(db, id, me)) fail(409, 'This thread was deleted, or began with someone else.');
    if (to === me) fail(400, 'That is you. Choose a teammate.');
    const them = agentOf(db, team, to) ?? fail(404, 'That person is not in this team.');
    if (!them.on)
      fail(
        409,
        `${them.name}'s MyPi is not answering in this team yet. ${them.name} turns it on with \`mypi team agent on\`.`,
        THREAD_CODES.off,
      );
    if (kind === 'work' && !them.work)
      fail(409, `${them.name}'s MyPi does not take on work in this team.`, THREAD_CODES.off);
    // Only what the asker can see for themselves is refused. A key they cannot see is taken as
    // they named it, whether or not there is such a project: no answer says which.
    if (project && projectIn(db, team, project, me) && !projectIn(db, team, project, to))
      fail(400, `${them.name} is not in that project. Choose another, or leave it out.`);
    if (startedTooMany(db, me))
      fail(429, 'You started many threads in a short time. Wait a while, then try again.');
    needRoom(ctx, call.user, costOf(text));
    const title = threadTitle(text);
    const fields = { id, team, asker: me, owner: to, kind, project, title };
    return { thread: insertThread(db, fields, text), fresh: true };
  });
  if (fresh)
    tellThreads(
      ctx,
      peopleOf(thread).map((user) => [user, id]),
    );
  return threadDetail(db, thread, me);
}
/** The caller's threads that changed since a cursor, and those deleted since. */
function listThreads(ctx: Ctx, call: Call): ThreadsAnswer {
  const since = Math.floor(Number(call.query.get('since')));
  return {
    ...threadsSince(ctx.db, by(call).me, Number.isSafeInteger(since) && since > 0 ? since : 0),
    epoch: getMeta<string>(ctx.db, 'epoch') ?? '',
  };
}
const readThread = (ctx: Ctx, call: Call): ThreadDetail => {
  const { me } = by(call);
  return threadDetail(ctx.db, threadOf(ctx.db, call.params.thread!, me), me);
};
/** The same for the dashboard's page of it, with what that says of a thread (`ThreadHead`). */
const readPage = (ctx: Ctx, call: Call): ThreadPage => {
  const { me } = by(call);
  const thread = threadOf(ctx.db, call.params.thread!, me);
  return { ...threadDetail(ctx.db, thread, me), ...threadHead(ctx.db, thread, me) };
};
/**
 * The asker's projects of a thread's team, and its handbook when they read it. Only those the owner is
 * in as well: one they cannot see is not theirs to hear of, and holds no note they can use.
 */
function readsOf(db: Db, thread: Row): string[] {
  const theirs = new Set(memberProjects(db, String(thread.asker)));
  const inTeam = db.prepare('SELECT 1 FROM projects WHERE id = ? AND team = ?');
  return memberProjects(db, String(thread.owner))
    .filter((project) => theirs.has(project) && inTeam.get(project, String(thread.team)))
    .sort();
}
/**
 * Whether an answer that a MyPi sends by itself may be taken now: from the asked person's own
 * computer that holds the thread, while the switch is on, the thread still waits, and nothing in
 * their rules has changed since that computer claimed it.
 */
function mayAnswerAlone(db: Db, thread: Row, who: By, message: MessageBody) {
  if (thread.owner !== who.me || !who.computer)
    fail(403, 'Only the computer of the person who was asked can answer as their MyPi.');
  if (!mayMove(thread.kind as ThreadKind, thread.state as ThreadState, 'answered', 'computer'))
    movedOn();
  const agent = agentOf(db, String(thread.team), who.me)!;
  if (!agent.answers)
    fail(409, 'Your MyPi does not answer by itself in this team.', THREAD_CODES.off);
  const claim = claimOf(db, thread);
  if (!claim) return movedOn('This computer no longer holds the thread. Claim it again.');
  if (claim.token !== who.token) claimed();
  if (!areNewest(db, who.me, agent, Number(claim.stamp), String(claim.rules)))
    fail(409, 'Your rules changed since this answer was begun.', THREAD_CODES.oldRules);
  // The asker, or the owner, left a project meanwhile or joined one: the answer was written for what
  // they read then.
  if (claim.reads !== JSON.stringify(readsOf(db, thread)))
    movedOn('What your teammate reads changed since this answer was begun. Claim it again.');
  if (!message.sources?.length)
    fail(400, 'An answer that goes by itself names at least one source.');
}
/**
 * Whether the message a MyPi writes about work may be taken now (STEP3 A9): the pull request the work
 * ended in, from the asked person's own computer, while their MyPi is on, and only when it comes
 * next, after the check. It is the one thing a MyPi may write there (thread-pull.ts).
 */
function mayPropose(db: Db, thread: Row, who: By, message: MessageBody, pull: PullAddress | null) {
  if (thread.owner !== who.me || !who.computer)
    fail(403, 'Only the computer of the person who was asked can answer as their MyPi.');
  if (!mayMove('work', thread.state as ThreadState, 'proposed', 'computer')) movedOn();
  if (!agentOf(db, String(thread.team), who.me)!.on)
    fail(409, 'Your MyPi is off in this team.', THREAD_CODES.off);
  if (message.sources?.length)
    fail(400, 'The message with a pull request names no source: the pull request says it all.');
  if (!pull || !isIn(pull, placesOf(db, thread)))
    fail(400, 'Send the https address of a pull request in a project of this team, and no more.');
}
/** Write in a thread, as either person, or as the asked person's MyPi. */
const postMessage = (ctx: Ctx, call: Call): ThreadDetail =>
  change(ctx, call, (thread, who) => {
    const { db } = ctx;
    const asked = thread.owner === who.me;
    const problem = messageProblem(call.body, asked ? 'owner' : 'asker');
    if (problem) fail(400, problem);
    const message = call.body as unknown as MessageBody;
    whole(
      message.text,
      ...(message.sources ?? []).flatMap((source) => Object.values(source).map(String)),
    );
    const { id, via } = message;
    // Of a pull request only the address is taken, and the sentence around it is this server's.
    const work = via === 'mypi' && thread.kind === 'work';
    const pull = work ? pullAddress(message.text) : null;
    const text = pull ? pullSentence(pull) : message.text;
    const there = messageIn(db, thread, id);
    if (there) {
      if (there.author !== who.me || there.body !== text || there.via !== via)
        fail(409, 'Another message in this thread has this id.');
      return false;
    }
    // Taken back since, and sent again by a computer that never heard that it had arrived: it is
    // told what the first send was, and nothing comes back.
    const taken = takenBackBy(db, thread, id);
    if (taken === who.me) return false;
    if (taken) fail(409, 'Another message in this thread has this id.');
    if (thread.state === 'closed') movedOn('This thread is closed. Start a new one.');
    if (work) mayPropose(db, thread, who, message, pull);
    else if (via === 'mypi') mayAnswerAlone(db, thread, who, message);
    if (!asked) {
      const them = agentOf(db, String(thread.team), String(thread.owner))!;
      if (!them.on)
        fail(409, `${them.name}'s MyPi is not answering in this team now.`, THREAD_CODES.off);
    }
    const { n } = db
      .prepare('SELECT COUNT(*) AS n FROM thread_messages WHERE thread = ?')
      .get(Number(thread.key)) as { n: number };
    if (n >= THREAD_LIMITS.messages)
      fail(409, `A thread has at most ${THREAD_LIMITS.messages} messages. Start a new one.`);
    // Each message counts for whoever wrote it. An answer is not refused for that: the asker waits for it.
    if (asked) needDisk(ctx);
    else needRoom(ctx, call.user, costOf(message.text, message.sources ?? []));
    addMessage(db, thread, {
      id,
      author: who.me,
      via,
      text,
      sources: sourcesOf(db, thread, message),
    });
    // What a computer is writing now has not read these new words: it claims the thread again.
    if (!asked) dropClaim(db, thread);
    const to: ThreadState = pull ? 'proposed' : asked ? 'answered' : 'waiting';
    const actor: ThreadActor = via === 'mypi' ? 'computer' : asked ? 'owner' : 'asker';
    const moves = mayMove(thread.kind as ThreadKind, thread.state as ThreadState, to, actor);
    changed(db, thread, who.me, 'message', moves ? to : undefined, via === 'mypi');
    if (pull) {
      keepPull(db, thread, pull.address);
      countIfMerged(db, thread, pull);
    }
    return true;
  });
/**
 * Hold a thread for a few minutes, as the one computer that answers for its person. It begins while
 * the thread waits; the same computer may ask for more time also once it passed the thread on, to
 * write the draft. The two who ask at once are told apart by one statement.
 */
function claimThread(ctx: Ctx, call: Call): ClaimAnswer {
  const { db } = ctx;
  const { me, token } = by(call);
  return transaction(db, () => {
    const thread = threadOf(db, call.params.thread!, me);
    if (thread.owner !== me) fail(403, 'Only the person who was asked can answer this thread.');
    const { stamp, rules } = call.body as unknown as ClaimBody;
    if (!hasOnly(call.body, ['stamp', 'rules']) || !areRules(stamp, rules))
      fail(400, 'Send { stamp, rules }.');
    const mine = claimOf(db, thread)?.token === token;
    if (thread.state !== 'waiting' && !(thread.state === 'passed' && mine)) movedOn();
    const agent = agentOf(db, String(thread.team), me)!;
    if (!agent.on) fail(409, 'Your MyPi is off in this team.', THREAD_CODES.off);
    if (!areNewest(db, me, agent, stamp, rules))
      fail(409, 'This computer does not have your newest rules yet.', THREAD_CODES.oldRules);
    const at = now();
    const reads = readsOf(db, thread);
    const got = db
      .prepare(
        `INSERT INTO thread_claims(thread, token, stamp, rules, reads, until)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(thread) DO UPDATE SET token = excluded.token, stamp = excluded.stamp,
           rules = excluded.rules, reads = excluded.reads, until = excluded.until
         WHERE thread_claims.token = excluded.token OR thread_claims.until <= ?7
         RETURNING until`,
      )
      .get(
        Number(thread.key),
        token,
        stamp,
        rules,
        JSON.stringify(reads),
        at + THREAD_LIMITS.claimMs,
        at,
      ) as Row | undefined;
    if (!got) return claimed();
    return { until: Number(got.until), reads };
  });
}
/**
 * The states that only a message makes, since they say that there is one: alone, the asker would read
 * of an answer or a pull request and not find it.
 */
const BY_MESSAGE: Partial<Record<ThreadState, string>> = {
  answered: 'Write the answer: that moves the thread.',
  proposed: 'Send the message with the pull request’s address: that moves the thread.',
};
/** Move a thread, by the protocol's one table of moves. */
const moveThread = (ctx: Ctx, call: Call): ThreadDetail =>
  change(ctx, call, (thread, who) => {
    const { from, state } = call.body as unknown as StateBody;
    if (
      !hasOnly(call.body, ['from', 'state']) ||
      ![from, state].every((name) => THREAD_STATES.includes(name))
    )
      fail(400, 'Send { from, state }.');
    if (thread.state !== from) movedOn();
    const kind = thread.kind as ThreadKind;
    const person: ThreadActor = thread.owner === who.me ? 'owner' : 'asker';
    if (!mayMove(kind, from, state, person)) {
      if (person !== 'owner' || !who.computer || !mayMove(kind, from, state, 'computer'))
        fail(403, 'You cannot make this change to the thread.');
      // What only a computer does (pass a thread on, report on a run) waits for the one that
      // holds it. A late word from one whose claim ran out changes nothing.
      const claim = claimOf(ctx.db, thread);
      if (claim && claim.token !== who.token) claimed();
    }
    const message = BY_MESSAGE[state];
    if (message) fail(400, message);
    changed(ctx.db, thread, who.me, 'state', state);
    return true;
  });
/**
 * How far the caller has looked, for their own other computers and pages. Only those hear of it: to
 * the other person nothing happened, so no answer and no event of theirs says that it was read.
 */
function seeThread(ctx: Ctx, call: Call): SeenAnswer {
  const { me } = by(call);
  const { id, before, seen } = transaction(ctx.db, () => {
    const thread = threadOf(ctx.db, call.params.thread!, me);
    const problem = seenProblem(call.body);
    if (problem) fail(400, problem);
    return {
      id: String(thread.id),
      before: seenOf(thread, me),
      seen: markSeen(ctx.db, thread, me, (call.body as unknown as SeenBody).seq),
    };
  });
  if (seen > before) tellThreads(ctx, [[me, id]]);
  return { seen };
}
/**
 * Take back a message of your own, or one your MyPi sent for you. The thread is then where the
 * messages that are left put it.
 */
const takeBack = (ctx: Ctx, call: Call): ThreadDetail =>
  change(ctx, call, (thread, who) => {
    const { db } = ctx;
    const id = call.params.message!;
    const message = messageIn(db, thread, id) ?? fail(404, 'No such message. It may be gone.');
    if (message.author !== who.me) fail(403, 'You can take back only what you wrote yourself.');
    // The thread is named after it, and is about it.
    if (id === firstMessageId(String(thread.id)))
      fail(409, 'The thread begins with this message. Delete the thread instead.');
    dropMessage(db, thread, message);
    if (thread.pull != null) keepPull(db, thread, lastPull(db, thread));
    // What a computer is writing now may answer it.
    if (thread.asker === who.me) dropClaim(db, thread);
    changed(db, thread, who.me, 'takeback', afterTakeBack(db, thread));
    // An answer that stands again is no news to an asker who had read it, on any computer of theirs.
    if (thread.asker === who.me && seenOf(thread, who.me) >= Number(thread.told))
      markSeen(db, thread, who.me, Number.MAX_SAFE_INTEGER);
    return true;
  });
/** Delete a thread, for both people. */
function deleteThread(ctx: Ctx, call: Call): { ok: true } {
  const { me } = by(call);
  const told = transaction(ctx.db, () =>
    forgetThreads(ctx.db, [threadOf(ctx.db, call.params.thread!, me)], me),
  );
  tellThreads(ctx, told);
  return { ok: true };
}

/** The most a call may send: a message with its sources, and room to spare. */
const MOST_BODY = 256_000;
/**
 * The routes, for computers or for the dashboard. They count apart from a sign-in's other calls,
 * so asking never slows its sync. A claim and the switch are only for computers: the switch is
 * changed at the person's own computer, and a page never answers as someone's MyPi.
 */
const routes = (auth: 'device' | 'web'): Route[] => {
  const each = {
    auth,
    limit: auth === 'device' ? 120 : 300,
    limitKey: ({ token }: { token: Row }) => `threads:${String(token.id)}`,
    maxBody: MOST_BODY,
  };
  const team = { ...each, scope: 'team' as const };
  const computers: Route[] = [
    { ...team, method: 'PUT', path: 'teams/:team/agent', run: putAgent },
    { ...team, method: 'POST', path: 'threads/:thread/claim', run: claimThread },
  ];
  return [
    { ...team, method: 'GET', path: 'teams/:team/agents', run: listAgents },
    { ...team, method: 'POST', path: 'teams/:team/threads', run: startThread },
    { ...each, scope: 'self', method: 'GET', path: 'threads', run: listThreads },
    {
      ...team,
      method: 'GET',
      path: 'threads/:thread',
      run: auth === 'device' ? readThread : readPage,
    },
    { ...team, method: 'POST', path: 'threads/:thread/messages', run: postMessage },
    { ...team, method: 'POST', path: 'threads/:thread/state', run: moveThread },
    { ...team, method: 'POST', path: 'threads/:thread/seen', run: seeThread },
    { ...team, method: 'DELETE', path: 'threads/:thread/messages/:message', run: takeBack },
    { ...team, method: 'DELETE', path: 'threads/:thread', run: deleteThread },
    ...(auth === 'device' ? computers : []),
  ];
};
/** `/v1`: for computers. */
export const THREAD_ROUTES = routes('device');
/** `/app/api`: for the dashboard. */
export const APP_THREAD_ROUTES = routes('web');
