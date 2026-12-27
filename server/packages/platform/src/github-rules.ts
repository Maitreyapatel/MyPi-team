// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Rules from reviews (0.34, STEP2 R2 to R5 and R14): a reviewer says a rule once, in a line of a
// review's summary that starts with `/mypi`, and MyPi adds it as a team rule. A rule is a note of
// type `convention`, by the reviewer, added through the same `push` a computer uses.
//
// What is read of a review: GitHub's id for it, when it was written, its author's GitHub number
// and kind (a bot is ignored), what GitHub says they are to the repository, and the lines of its
// summary that start with `/mypi`, three at most. Nothing else of it is kept, logged, or shown
// anywhere. A line is parsed by a fixed grammar (`parseLine`); no part of it is ever run, and it
// reaches no model.
//
// Who may add a rule: a person who linked their GitHub account (github-link.ts), in each project
// of the repository whose team counts it and has them as a member. A reviewer who has not linked
// gets one reply, and the line waits 7 days for them (`github_rule_waits`).
//
// Anyone on GitHub may review a public repository's pull requests. So a review by someone who is
// no member of such a team is read only when GitHub calls them the repository's owner, a member
// of its organisation or a collaborator (`INSIDERS`). Anyone else's does nothing at all: no reply,
// no waiting line, no use of a limit. Those who pass have small limits of their own, so they never
// use up a team's.
//
// A rule's id comes from GitHub's id for the review, the line's place in it, the project, and a key
// only this server holds, so nobody can take it first. A note with that id, in any state, is never
// added again: a rule its author undid stays undone, whenever the same event comes back.
//
// The App answers once for a review's lines, in a comment of its own that starts with
// `RULE_MARKER`, never the card's: the card's writer never takes it for its own comment. The
// answer shows only the line's own words, escaped as the card escapes text, and nothing else of
// the review. On a private repository `/mypi again N` is answered with that rule's first words,
// which the card there shows too; anywhere else with its number alone. It uses the comment
// address the card already uses: no new address, no new permission.
import { createHmac, randomBytes } from 'node:crypto';
import {
  escapeText,
  findSecret,
  hasHidden,
  LIMITS,
  looksPersonal,
  nameWords,
  pathsProblem,
  UID,
  withoutHidden,
  type PushOp,
} from '@mypi/protocol';
import type { Ctx } from './ctx.js';
import { getMeta, now, role, setMeta, settings, transaction, type Db, type Row } from './db.js';
import type { GithubApp } from './github-app.js';
import { hourSpent, overHour } from './github-cards.js';
import { countedThrough, githubFor, githubNumber, sameKey } from './github-installations.js';
import { githubTime } from './github-pulls.js';
import { spendInstallation } from './github-start.js';
import { push } from './records.js';
import { ensureHandbook, teamById } from './teams.js';

/** The first line of the App's reply to a review's rule lines. Never the card's marker. */
export const RULE_MARKER = '<!-- mypi-rule v1 -->';
/**
 * Lines read in one review; rules a person and a repository add in an hour (kept in memory, like
 * the card's limits); replies the App writes on one repository in an hour. `guest` and
 * `guests`: for reviewers who are on no team of the repository, the lines that wait in an hour
 * for one of them and for a repository, and as many replies, counted apart from everyone else's.
 */
export const RULE_LIMITS = {
  lines: 3,
  person: 10,
  repository: 30,
  replies: 30,
  guest: 2,
  guests: 5,
};
/**
 * What GitHub calls a review's author (`author_association`) when they belong to the repository:
 * its owner, a member of its organisation, someone invited to work on it. Any other word is a
 * stranger's, and so is none: CONTRIBUTOR is anyone who had one commit taken.
 */
const INSIDERS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
/** Only reviews written in this many days are read; a waiting line goes after as many. */
export const RULE_DAYS = 7;
const DAY = 86_400_000;
/** The device a rule from a review is added from. */
export const RULE_DEVICE = 'github';

const say = (text: string) => void process.stderr.write(`mypi server: ${text}\n`);
const part = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

// ─── Reading a review ───────────────────────────────────────────────────────────────────────────

/** A line meant for MyPi: `/mypi` after at most three spaces, then a space or the line's end. */
const COMMAND = /^ {0,3}\/mypi(?=[ \t]|$)/;
/** A line that opens or closes a fenced block of code: what is inside is code, not a command. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A line that begins with raw HTML, in a list or a quote too. */
const HTML = /^[\s>*+.)\d-]*<[a-z!?/]/i;
/** The line without its code between single backticks, when it is plain which that is. */
function withoutCode(line: string): string {
  const parts = line.split('`');
  return parts.length % 2 === 1 && !line.includes('``') && !line.includes('\\`')
    ? parts.filter((_, i) => i % 2 === 0).join(' ')
    : line;
}
/** Whether an HTML comment opens in this text and does not end in it. */
function leavesOpen(text: string): boolean {
  for (let at = 0; ; ) {
    const start = text.indexOf('<!--', at);
    if (start < 0) return false;
    // `<!-->` is a whole comment.
    const end = text.indexOf('-->', start + 2);
    if (end < 0) return true;
    at = end + 3;
  }
}

/**
 * The lines of a review's summary that start with `/mypi`, at most `RULE_LIMITS.lines`; the rest
 * are ignored. Lines inside a fenced block of code do not count. Nor do lines inside an HTML
 * comment, which GitHub does not show: a rule is read only where people can read it too. In doubt
 * a line is taken as hidden: after a comment opened in raw HTML, up to its end or the review's;
 * after one opened in plain text, up to its end or the end of that paragraph.
 */
export function mypiLines(body: unknown): string[] {
  if (typeof body !== 'string') return [];
  const out: string[] = [];
  let fence: string | null = null;
  let html = false;
  let comment: 'html' | 'text' | null = null;
  for (const line of body.split(/\r\n|\r|\n/)) {
    if (comment === 'text' && !line.trim()) comment = null;
    if (comment) {
      const end = line.indexOf('-->');
      if (end >= 0 && !leavesOpen(line.slice(end + 3))) comment = null;
      continue;
    }
    const opens = FENCE.exec(line);
    if (opens) {
      const mark = opens[1]!;
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (COMMAND.test(line)) {
      out.push(line.trim());
      if (out.length === RULE_LIMITS.lines) break;
    }
    html ||= HTML.test(line);
    if (leavesOpen(html ? line : withoutCode(line))) comment = html ? 'html' : 'text';
  }
  return out;
}

/** What one `/mypi` line says, by the fixed grammar (R2). */
export type RuleLine =
  /** `/mypi rule TEXT`, `/mypi rule in PATTERN, …: TEXT`, `/mypi rule for the team: TEXT`. */
  | { kind: 'rule'; team: boolean; paths: string[] | null; text: string }
  /** `/mypi again N`: rule N of the pull request's card was not followed. */
  | { kind: 'again'; n: number }
  /** `in …:` names places `pathsProblem` refuses. */
  | { kind: 'paths' }
  /** Anything else after `/mypi`. */
  | { kind: 'help' };
const HELP: RuleLine = { kind: 'help' };
/** A pattern as a reviewer may write it: alone, or in one pair of backticks. */
const unquote = (pattern: string) =>
  pattern.length > 1 && pattern.startsWith('`') && pattern.endsWith('`')
    ? pattern.slice(1, -1).trim()
    : pattern;
/** The words of a rule: tabs are spaces, and the ends are trimmed. */
const words = (text: string) => text.replace(/\t/g, ' ').trim();

/**
 * Read one line that starts with `/mypi`. The words after `/mypi` are lower case as written here:
 * `rule`, `in`, `for the team:` and `again`. So "In tests, reset the database." is a rule's text.
 * A colon followed by a space (or the line's end) closes the places after `in`.
 */
export function parseLine(line: string): RuleLine {
  const rest = line.trim().replace(COMMAND, '').trim();
  const verb = /^(rule|again)(?=[ \t]|$)/.exec(rest)?.[1];
  if (!verb) return HELP;
  const after = rest.slice(verb.length).trim();
  if (verb === 'again') {
    const n = /^\d{1,2}$/.test(after) ? Number(after) : 0;
    return n >= 1 ? { kind: 'again', n } : HELP;
  }
  if (/^in[ \t]/.test(after)) {
    const colon = after.slice(3).search(/:(?=[ \t]|$)/);
    if (colon < 0) return HELP;
    const places = after
      .slice(3, 3 + colon)
      .split(',')
      .map((pattern) => unquote(pattern.trim()))
      .filter(Boolean);
    const text = words(after.slice(4 + colon));
    if (!places.length || !text) return HELP;
    return pathsProblem(places) === null
      ? { kind: 'rule', team: false, paths: places, text }
      : { kind: 'paths' };
  }
  if (after.startsWith('for the team')) {
    if (!after.startsWith('for the team:')) return HELP;
    const text = words(after.slice('for the team:'.length));
    return text ? { kind: 'rule', team: true, paths: null, text } : HELP;
  }
  const text = words(after);
  return text ? { kind: 'rule', team: false, paths: null, text } : HELP;
}

/** Why a rule's words are not added (R5.2). */
export type Refusal = 'long' | 'hidden' | 'secret' | 'personal';
/**
 * Why a rule's words cannot be a team rule, or null: more than a note holds (600 characters), a
 * character that hides text, a secret, or words about a person (`looksPersonal`, with the
 * author's names when they are known).
 */
export function ruleProblem(text: string, names: string[] = []): Refusal | null {
  if (text.length > LIMITS.noteText) return 'long';
  if (hasHidden(text)) return 'hidden';
  if (findSecret(text)) return 'secret';
  if (looksPersonal({ type: 'convention', text }, names)) return 'personal';
  return null;
}

/** Words that never change what a rule says. */
const FILLER = new Set(['a', 'an', 'the']);
/**
 * A rule's words for comparing (R5.3): lower case, punctuation as spaces, and without "a", "an"
 * and "the". Two rules are the same when these are the same, in the same order.
 */
export function ruleWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !FILLER.has(word));
}
/** Those words as one text to compare; empty for a text without any. */
const saidAs = (text: string) => ruleWords(text).join(' ');
export const sameRule = (a: string, b: string): boolean =>
  saidAs(a) !== '' && saidAs(a) === saidAs(b);

/** A review as far as it is read: null when it is not read at all. */
export interface ReviewSeen {
  /** GitHub's id for the review. */
  id: string;
  /** GitHub's number for its author. */
  author: string;
  /** GitHub says its author belongs to the repository (`INSIDERS`). Read here, never kept. */
  insider: boolean;
  /** When it was written; never later than now. */
  at: number;
  lines: string[];
}
/**
 * Read a submitted review, of any state: only one written in the last 7 days, by a person (not a
 * bot, not this App), with at least one `/mypi` line.
 */
export function readReview(
  app: Pick<GithubApp, 'slug'>,
  value: unknown,
  at = now(),
): ReviewSeen | null {
  const review = part(value);
  const user = part(review.user);
  const id = githubNumber(review.id);
  const author = githubNumber(user.id);
  const written = githubTime(review.submitted_at);
  if (!id || !author || written === null || written < at - RULE_DAYS * DAY) return null;
  if (user.type === 'Bot') return null;
  if (
    typeof user.login === 'string' &&
    user.login.toLowerCase() === `${app.slug}[bot]`.toLowerCase()
  )
    return null;
  const lines = mypiLines(review.body);
  if (!lines.length) return null;
  const insider = INSIDERS.includes(String(review.author_association));
  return { id, author, insider, at: Math.min(written, at), lines };
}

// ─── Where a rule goes ──────────────────────────────────────────────────────────────────────────

/** The repository and pull request a review is on, as the event named them. */
export interface RulePlace {
  installation: string;
  /** The repository's key, as a project names it: `github.com/acme/api`. */
  key: string;
  /** `owner/name`, as the lists hold it. */
  name: string;
  /** GitHub's number for the repository. */
  repoId: string;
  number: number;
  /** GitHub said the repository is private: only then does a reply show another note's words. */
  private: boolean;
}
interface Target {
  team: string;
  project: string;
  personal: boolean;
}
/**
 * The projects a person's rule for this repository may go to: each project with the repository's
 * key, in a team that counts it through this installation, that the person is a member of.
 */
function targetsOf(db: Db, place: RulePlace, user: string): Target[] {
  const teams = new Set(
    countedThrough(db, place.key, place.installation)
      .filter((one) => one.live && one.repoId === place.repoId)
      .map((one) => one.team),
  );
  const out: Target[] = [];
  for (const team of teams)
    for (const project of sameKey(db, place.key, { team })) {
      if (project.merged_into != null || !role(db, String(project.id), user)) continue;
      out.push({ team, project: String(project.id), personal: !!teamById(db, team)?.personal });
    }
  return out;
}
/** The start of a rule's id: GitHub's id for the review and the line's place in it. */
export const ruleBase = (review: string, line: number) => `rule-${review}-${line}`;
/** The `meta` row with this server's own key for rules' ids, made here at random, once. */
const RULE_KEY = 'rule_key';
/**
 * A rule's id in one project. Two teams' projects never share one: a computer may hold both. Its
 * end comes from a key only this server holds: GitHub shows a review's number to everyone, and a
 * member who could work out the id before the rule is added could take it with a note of their own.
 */
export function ruleUid(db: Db, base: string, project: string): string {
  let key = getMeta<string>(db, RULE_KEY);
  if (!key) setMeta(db, RULE_KEY, (key = randomBytes(32).toString('hex')));
  const end = createHmac('sha256', key).update(`${base} ${project}`).digest('base64url');
  return `${base}-${end.slice(0, 16)}`;
}
/** The team's handbook project, when it has one. */
const handbookOf = (db: Db, team: string) =>
  (
    db
      .prepare('SELECT id FROM projects WHERE team = ? AND remote = ?')
      .get(team, `handbook:${team}`) as Row | undefined
  )?.id as string | undefined;
/** An active rule of these projects that says the same, oldest first, or null. */
function sameRuleIn(
  db: Db,
  projects: string[],
  text: string,
): { uid: string; project: string } | null {
  const said = saidAs(text);
  if (!said) return null;
  for (const project of projects) {
    const rows = db
      .prepare(
        `SELECT uid, json_extract(data, '$.text') AS text FROM records
         WHERE project = ? AND kind = 'note' AND deleted = 0
           AND json_extract(data, '$.type') = 'convention'
           AND json_extract(data, '$.status') IN ('active', 'pinned')
           AND coalesce(json_extract(data, '$.held'), 0) = 0
         ORDER BY seq`,
      )
      .all(project) as Row[];
    const found = rows.find((row) => saidAs(String(row.text ?? '')) === said);
    if (found) return { uid: String(found.uid), project };
  }
  return null;
}
/**
 * The rules a card lists, by id, in its order: rule N is the Nth. A version 1 card lists none.
 * The card's version 2 (STEP2 R10, K4) lists them as `rules`, each with its `uid`.
 */
export function cardRules(evidence: unknown): string[] {
  const rules = part(evidence).rules;
  if (!Array.isArray(rules)) return [];
  return rules.map((rule) => {
    const uid = part(rule).uid;
    return typeof uid === 'string' && UID.test(uid) ? uid : '';
  });
}

// ─── What the reply says ────────────────────────────────────────────────────────────────────────

/** One line of the reply. `links`: one for each project (or handbook) the line went to. */
export type ReplyItem =
  | {
      kind: 'added';
      team: boolean;
      name: string;
      text: string;
      paths: string[] | null;
      links: (string | null)[];
    }
  | { kind: 'same'; links: (string | null)[] }
  /** `words`: the first words of the rule that was counted, on a private repository only. */
  | { kind: 'again'; n: number; words: string[]; links: (string | null)[] }
  | { kind: 'no-rule'; n: number }
  | { kind: 'waiting'; link: string | null }
  | { kind: 'link-first'; link: string | null }
  | { kind: 'refused'; why: Refusal | 'paths' }
  | { kind: 'help' }
  | { kind: 'not-member' }
  | { kind: 'no-handbook' }
  | { kind: 'limit' }
  | { kind: 'not-added' };
const REFUSED: Record<Refusal | 'paths', string> = {
  long: `Not added: a rule holds at most ${LIMITS.noteText} characters.`,
  hidden: 'Not added: the rule holds a character that hides text.',
  secret: 'Not added: the rule seems to hold a key, a token or a password.',
  personal:
    'Not added: it reads as being about a person. Write it as a rule for everyone, without “I” or “my”.',
  paths:
    'Not added: the places after `in` could not be read. Name folders or files from the repository’s top, such as `tests/`.',
};
const HOW =
  'MyPi did not understand this line. Write `/mypi rule TEXT`, `/mypi rule in tests/: TEXT`, `/mypi rule for the team: TEXT` or `/mypi again 2`.';
/** On one line, without the characters that hide text or turn it around, as the card shows text. */
const oneLine = (value: string) => withoutHidden(value).replace(/\s+/g, ' ').trim();
/** Plain text in the reply, on one line, escaped as the card's text is. */
const plain = (value: string) => escapeText(oneLine(value));
/** The most characters of a rule that `/mypi again N` is answered with. */
const FIRST_WORDS = 60;
/** A rule's first words, enough to tell it from the others on the card. */
function firstWords(text: string): string {
  const all = [...oneLine(text)];
  if (all.length <= FIRST_WORDS) return all.join('');
  const cut = all.slice(0, FIRST_WORDS).join('');
  const space = cut.lastIndexOf(' ');
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}
const linkTo = (label: string, link: string | null) => (link ? ` [${label}](${link})` : '');
/** A link for each place a line went to: named by the label alone when there is one. */
function linksTo(label: string, links: (string | null)[]): string {
  const real = links.filter((link) => link !== null);
  if (real.length < 2) return linkTo(label, real[0] ?? null);
  return ` ${label}: ${real.map((link, i) => `[${i + 1} of ${real.length}](${link})`).join(', ')}`;
}
/** Said when a line went to more places than one: the reviewer may work for both teams. */
const inPlaces = (links: unknown[], what = 'projects') =>
  links.length > 1 ? ` in ${links.length} ${what}` : '';
function itemText(item: ReplyItem): string {
  switch (item.kind) {
    case 'added': {
      const name = plain(item.name) || 'A teammate';
      const whose = item.team
        ? `${name}’s team rule${inPlaces(item.links, 'team handbooks')}`
        : `${name}’s rule for this repository${inPlaces(item.links)}`;
      const where = item.paths
        ? `, for ${item.paths.map((pattern) => plain(pattern)).join(', ')}`
        : '';
      return `Added as ${whose}${where}: ${plain(item.text)}${linksTo('Edit or undo it in MyPi', item.links)}`;
    }
    case 'same':
      return `MyPi has this rule already${inPlaces(item.links)}, so it counts as said again.${linksTo('Open it in MyPi', item.links)}`;
    case 'again': {
      const words = [...new Set(item.words)].map((one) => `“${plain(one)}”`).join(' and ');
      return `Rule ${item.n} of the card${words ? `, ${words},` : ''} counts as said again${inPlaces(item.links)}.${linksTo('Open it in MyPi', item.links)}`;
    }
    case 'no-rule':
      return `The card of this pull request lists no rule ${item.n}.`;
    case 'waiting':
      return `Link your GitHub account to MyPi under Account → Security to add this rule. It waits ${RULE_DAYS} days for you.${linkTo('Link it', item.link)}`;
    case 'link-first':
      return `Not counted: link your GitHub account to MyPi under Account → Security first.${linkTo('Link it', item.link)}`;
    case 'refused':
      return REFUSED[item.why];
    case 'help':
      return HOW;
    case 'not-member':
      return 'Not added: you are not on the MyPi team of this repository’s project.';
    case 'no-handbook':
      return 'Not added: a private workspace has no team handbook. Write `/mypi rule TEXT` for this repository.';
    case 'limit':
      return 'Not added: too many rules in the last hour. Write it again later.';
    case 'not-added':
      return 'Not added: the project could not take it.';
  }
}
/** The App's reply to a review's rule lines: its marker, then one line each, none twice. */
export function replyText(items: ReplyItem[]): string {
  return [RULE_MARKER, ...new Set(items.map((item) => `- ${itemText(item)}`))].join('\n');
}

// ─── Adding a rule ──────────────────────────────────────────────────────────────────────────────

/** The address a person opens a note at, when this server has a fixed one and a dashboard. */
function noteLink(ctx: Pick<Ctx, 'db' | 'url' | 'assets'>, project: string, uid: string) {
  const base = serverAddress(ctx);
  return base
    ? `${base}/app#/p/${encodeURIComponent(project)}/knowledge/${encodeURIComponent(uid)}`
    : null;
}
/**
 * The server's own address, set by its operator: never the one a request names, which anyone who
 * sends a request chooses. Null without one, or without a dashboard to open.
 */
function serverAddress(ctx: Pick<Ctx, 'db' | 'url' | 'assets'>): string | null {
  if (!ctx.assets) return null;
  const saved = (ctx.url || settings(ctx.db).url).replace(/\/+$/, '');
  return /^https?:\/\/[^\s()<>"'`\\[\]]+$/i.test(saved) ? saved : null;
}
const securityLink = (ctx: Pick<Ctx, 'db' | 'url' | 'assets'>) => {
  const base = serverAddress(ctx);
  return base ? `${base}/app#/account/security` : null;
};

/** A rule line as read and checked: what waits for a link, and what is added. */
interface RuleWords {
  text: string;
  paths: string[] | null;
  team: boolean;
}
/** One line, with the review it came from. */
interface Said {
  /** The start of the rule's id (`ruleBase`). */
  base: string;
  line: RuleWords | { n: number };
  place: RulePlace;
  /** When the review was written. */
  at: number;
}
/** What a line did: the reply's lines; none when nothing new happened. */
type Done = ReplyItem[];
/** Count one more change against the hour of its person and of its repository; true once over. */
const overLimits = (ctx: Pick<Ctx, 'db'>, person: string, repoId: string) =>
  overHour(ctx, `rule-person:${person}`, RULE_LIMITS.person) ||
  overHour(ctx, `rule-repo:${repoId}`, RULE_LIMITS.repository);
/**
 * Whether that hour is spent already, without counting. Asked before a line is compared with a
 * project's conventions: there may be 20,000 of them, and other people wait meanwhile.
 */
const limitsSpent = (ctx: Pick<Ctx, 'db'>, person: string, repoId: string) =>
  hourSpent(ctx, `rule-person:${person}`, RULE_LIMITS.person) ||
  hourSpent(ctx, `rule-repo:${repoId}`, RULE_LIMITS.repository);
/**
 * Count one line that waits (`wait`), or one reply, against the hour of a reviewer who is on no
 * team of the repository, and of all such reviewers there; true once over. Members' limits are
 * others, so nobody outside a team can use them up.
 */
const overGuests = (ctx: Pick<Ctx, 'db'>, what: 'wait' | 'reply', person: string, repoId: string) =>
  overHour(ctx, `rule-guest-${what}:${person}`, RULE_LIMITS.guest) ||
  overHour(ctx, `rule-guests-${what}:${repoId}`, RULE_LIMITS.guests);
const wasSaid = (db: Db, uid: string, project: string, number: number, at: number) =>
  !!db
    .prepare(
      'SELECT 1 FROM github_said_again WHERE uid = ? AND project = ? AND number = ? AND at = ?',
    )
    .get(uid, project, number, at);
/** Keep that a rule was said again on a pull request (R5.3): the number and when, never who. */
const keepSaid = (db: Db, uid: string, project: string, number: number, at: number) =>
  void db
    .prepare(
      'INSERT OR IGNORE INTO github_said_again(uid, project, number, at) VALUES (?, ?, ?, ?)',
    )
    .run(uid, project, number, at);

/**
 * `/mypi again N` of a linked member: rule N of the pull request's card, counted again. The card
 * may have changed since the reviewer read it, so on a private repository, where the card shows
 * its rules, the reply says which rule was counted.
 */
function againAsMember(
  ctx: Ctx,
  said: Said & { line: { n: number } },
  me: string,
  targets: Target[],
): Done {
  const db = ctx.db;
  const { place, at } = said;
  const n = said.line.n;
  let known = false;
  const item = { kind: 'again' as const, n, words: [] as string[], links: [] as (string | null)[] };
  for (const target of targets) {
    const card = db
      .prepare('SELECT evidence FROM github_cards WHERE project = ? AND repo_id = ? AND number = ?')
      .get(target.project, place.repoId, place.number) as Row | undefined;
    let evidence: unknown = null;
    try {
      evidence = card ? JSON.parse(String(card.evidence)) : null;
    } catch {
      // A card that cannot be read lists no rule.
    }
    const uid = cardRules(evidence)[n - 1];
    if (!uid) continue;
    // The rule is a live note of the project, or of its team's handbook. One that is held is not the
    // team's yet, and in a private workspace nobody can say which are kept: the card may name one
    // from before 0.34.2, and the reply would quote it.
    if (target.personal) continue;
    const found = db
      .prepare(
        `SELECT project, json_extract(data, '$.text') AS text FROM records
         WHERE kind = 'note' AND uid = ? AND deleted = 0 AND project IN (?, ?)
           AND coalesce(json_extract(data, '$.held'), 0) = 0`,
      )
      .get(uid, target.project, handbookOf(db, target.team) ?? target.project) as Row | undefined;
    if (!found) continue;
    known = true;
    const project = String(found.project);
    if (wasSaid(db, uid, project, place.number, at)) continue;
    if (overLimits(ctx, me, place.repoId)) return item.links.length ? [item] : [{ kind: 'limit' }];
    keepSaid(db, uid, project, place.number, at);
    if (place.private) item.words.push(firstWords(String(found.text ?? '')));
    item.links.push(noteLink(ctx, project, uid));
  }
  if (item.links.length) return [item];
  return known ? [] : [{ kind: 'no-rule', n }];
}

/**
 * A rule line of a linked person (R5): added as them, from `github`, in each project of the
 * repository they are a member of, or in each of those teams' handbooks. Where the same rule is
 * there already, it counts as said again instead. `limits`: count it against the hour (a line
 * that waited for a link was counted when it came). `changed` collects the projects whose
 * computers must hear of it.
 */
function ruleAsMember(
  ctx: Ctx,
  said: Said & { line: RuleWords },
  user: Row,
  targets: Target[],
  limits: boolean,
  changed: Set<string>,
): Done {
  const db = ctx.db;
  const me = String(user.id);
  const { line, place, at } = said;
  const problem = ruleProblem(line.text, nameWords(String(user.name ?? '')));
  if (problem) return [{ kind: 'refused', why: problem }];
  const where: { project: string; team: string }[] = [];
  if (line.team) {
    for (const target of targets) {
      if (target.personal || where.some((one) => one.team === target.team)) continue;
      const team = teamById(db, target.team);
      if (team) where.push({ project: ensureHandbook(db, team, me), team: target.team });
    }
    if (!where.length) return [{ kind: 'no-handbook' }];
  } else where.push(...targets);
  // Where it was added, and where it was there already: the reply names each place (a link each).
  const added: (string | null)[] = [];
  const again: (string | null)[] = [];
  let refused: ReplyItem | null = null;
  for (const { project, team } of where) {
    const uid = ruleUid(db, said.base, project);
    // Made once, in any state since: a rule its author undid stays undone.
    if (
      db
        .prepare("SELECT 1 FROM records WHERE kind = 'note' AND uid = ? AND project = ?")
        .get(uid, project)
    )
      continue;
    if (limits && limitsSpent(ctx, me, place.repoId)) {
      refused = { kind: 'limit' };
      break;
    }
    // The same rule there already, or in the team's handbook for a repository's rule.
    const hand = line.team ? undefined : handbookOf(db, team);
    const same = sameRuleIn(db, hand ? [project, hand] : [project], line.text);
    if (same && wasSaid(db, same.uid, same.project, place.number, at)) continue;
    if (limits && overLimits(ctx, me, place.repoId)) {
      refused = { kind: 'limit' };
      break;
    }
    if (same) {
      keepSaid(db, same.uid, same.project, place.number, at);
      again.push(noteLink(ctx, same.project, same.uid));
      continue;
    }
    const op: PushOp = {
      opId: uid,
      kind: 'note',
      uid,
      project,
      patch: {
        text: line.text,
        type: 'convention',
        status: 'active',
        source: 'manual',
        learned: now(),
        ...(line.paths ? { paths: line.paths } : {}),
      },
    };
    const result = push(db, me, [op], RULE_DEVICE);
    if (!result.results[0]?.ok) {
      refused = { kind: 'not-added' };
      continue;
    }
    for (const one of result.changed) changed.add(one);
    added.push(noteLink(ctx, project, uid));
  }
  const name = String(user.name ?? '');
  const items: ReplyItem[] = [];
  if (added.length)
    items.push({
      kind: 'added',
      team: line.team,
      name,
      text: line.text,
      paths: line.paths,
      links: added,
    });
  if (again.length) items.push({ kind: 'same', links: again });
  return items.length || !refused ? items : [refused];
}

/** The person a GitHub number is linked to, or null. */
function linkedTo(db: Db, subject: string): Row | null {
  return (
    (db
      .prepare(
        `SELECT u.* FROM identities i JOIN users u ON u.id = i.user
         WHERE i.provider = 'github' AND i.subject = ? AND u.disabled = 0`,
      )
      .get(subject) as Row | undefined) ?? null
  );
}

/** What follows a review's rule lines, once the event's changes are stored. */
export interface RulesAfter {
  place: RulePlace;
  /** GitHub's id for the review. */
  review: string;
  /** GitHub's number for the reviewer when they are on no team of the repository, else null. */
  guest: string | null;
  /** The reply's lines; none: nothing new, and no reply. */
  items: ReplyItem[];
  /** Projects whose computers hear of a new rule. */
  changed: string[];
}
/**
 * A submitted review's `/mypi` lines (R2 to R5), in the event's transaction. Each line is read,
 * checked, and added as its author, kept to wait for a link, or answered. Null when the review is
 * not read at all: a stranger's, whom neither a team nor GitHub knows there, is not.
 */
export function rulesFromReview(
  ctx: Ctx,
  app: Pick<GithubApp, 'slug'>,
  value: unknown,
  place: RulePlace,
): RulesAfter | null {
  const review = readReview(app, value);
  if (!review) return null;
  const db = ctx.db;
  const user = linkedTo(db, review.author);
  const targets = user ? targetsOf(db, place, String(user.id)) : [];
  if (!targets.length && !review.insider) return null;
  const items: ReplyItem[] = [];
  const changed = new Set<string>();
  const seen = new Set<string>();
  review.lines.forEach((text, index) => {
    const line = parseLine(text);
    if (line.kind === 'help') return void items.push({ kind: 'help' });
    if (line.kind === 'paths') return void items.push({ kind: 'refused', why: 'paths' });
    // The same line twice in one review is said once.
    const same =
      line.kind === 'again'
        ? `again ${line.n}`
        : JSON.stringify([line.team, ruleWords(line.text), line.paths]);
    if (seen.has(same)) return;
    seen.add(same);
    const base = ruleBase(review.id, index + 1);
    if (line.kind === 'again') {
      if (!user) return void items.push({ kind: 'link-first', link: securityLink(ctx) });
      if (!targets.length) return void items.push({ kind: 'not-member' });
      const done = againAsMember(
        ctx,
        { base, line, place, at: review.at },
        String(user.id),
        targets,
      );
      return void items.push(...done);
    }
    const words: RuleWords = { text: line.text, paths: line.paths, team: line.team };
    // Nothing is kept of a line that cannot be added: not even while it waits.
    const problem = ruleProblem(words.text);
    if (problem) return void items.push({ kind: 'refused', why: problem });
    if (user) {
      if (!targets.length) return void items.push({ kind: 'not-member' });
      const said = { base, line: words, place, at: review.at };
      const done = ruleAsMember(ctx, said, user, targets, true, changed);
      return void items.push(...done);
    }
    // Not linked: the line waits 7 days for a link, by GitHub's number for its author.
    if (
      db
        .prepare('SELECT 1 FROM github_rule_waits WHERE subject = ? AND uid = ?')
        .get(review.author, base)
    )
      return;
    if (overGuests(ctx, 'wait', review.author, place.repoId))
      return void items.push({ kind: 'limit' });
    db.prepare(
      `INSERT OR IGNORE INTO github_rule_waits(subject, installation, repo_id, repo, number, uid,
         rule, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      review.author,
      place.installation,
      place.repoId,
      place.key,
      place.number,
      base,
      JSON.stringify(words),
      review.at,
    );
    items.push({ kind: 'waiting', link: securityLink(ctx) });
  });
  const guest = targets.length ? null : review.author;
  return { place, review: review.id, guest, items, changed: [...changed] };
}

/** A waiting line's words, as kept: null when they cannot be read. */
function waitingWords(value: unknown): RuleWords | null {
  try {
    const kept = part(JSON.parse(String(value)));
    const paths = kept.paths;
    if (typeof kept.text !== 'string' || typeof kept.team !== 'boolean') return null;
    if (paths !== null && pathsProblem(paths) !== null) return null;
    return { text: kept.text, paths: paths as string[] | null, team: kept.team };
  } catch {
    return null;
  }
}
/**
 * A person just linked this GitHub number: the lines that waited for it are added now, as their
 * author, by the same rules as when they came (R3). No reply is written. Each line goes from the
 * waiting list, added or not. Returns how many rules were added.
 */
export function addWaitingRules(ctx: Ctx, subject: string): number {
  const db = ctx.db;
  const changed = new Set<string>();
  let added = 0;
  try {
    transaction(db, () => {
      forgetOldRuleWaits(db);
      const user = linkedTo(db, subject);
      if (!user) return;
      const rows = db
        .prepare('SELECT * FROM github_rule_waits WHERE subject = ? ORDER BY at, id')
        .all(subject) as Row[];
      for (const row of rows) {
        db.prepare('DELETE FROM github_rule_waits WHERE id = ?').run(Number(row.id));
        const words = waitingWords(row.rule);
        if (!words) continue;
        const key = String(row.repo);
        const place: RulePlace = {
          installation: String(row.installation),
          key,
          name: key.split('/').slice(-2).join('/'),
          repoId: String(row.repo_id),
          number: Number(row.number),
          // No reply is written at a link.
          private: false,
        };
        const targets = targetsOf(db, place, String(user.id));
        if (!targets.length) continue;
        const said = { base: String(row.uid), line: words, place, at: Number(row.at) };
        const done = ruleAsMember(ctx, said, user, targets, false, changed);
        if (done.some((item) => item.kind === 'added')) added++;
      }
    });
  } catch {
    say(
      'Rules that waited for a GitHub link could not be added. They wait until their 7 days end.',
    );
    return 0;
  }
  for (const project of changed) ctx.live.send(project, 'nudge');
  if (added) say(`Added ${added} rule(s) from reviews that waited for a GitHub link.`);
  return added;
}
/** Lines that waited 7 days for a link go (the hourly sweep, and each new link). */
export function forgetOldRuleWaits(db: Db, at = now()): number {
  return Number(
    db.prepare('DELETE FROM github_rule_waits WHERE at < ?').run(at - RULE_DAYS * DAY).changes,
  );
}

// ─── The reply ──────────────────────────────────────────────────────────────────────────────────

const replying = new WeakMap<Db, Set<Promise<void>>>();
/** Reviews answered lately, by GitHub's id and when: a review gets one reply, whatever repeats. */
const answered = new WeakMap<Db, Map<string, number>>();
const MOST_ANSWERED = 20_000;
/** Resolves once no reply to a review's rule lines is being written on this server. */
export async function rulesIdle(ctx: Pick<Ctx, 'db'>): Promise<void> {
  for (;;) {
    const running = [...(replying.get(ctx.db) ?? [])];
    if (!running.length) return;
    await Promise.allSettled(running);
  }
}
/** Whether this review was answered lately; if not, it counts as answered from now. */
function answeredBefore(ctx: Pick<Ctx, 'db'>, review: string): boolean {
  let map = answered.get(ctx.db);
  if (!map) answered.set(ctx.db, (map = new Map()));
  if (map.has(review)) return true;
  const at = Date.now();
  if (map.size >= MOST_ANSWERED)
    for (const [key, when] of map) if (when < at - RULE_DAYS * DAY) map.delete(key);
  if (map.size >= MOST_ANSWERED) map.delete(map.keys().next().value!);
  map.set(review, at);
  return false;
}
/**
 * After the event is stored and GitHub has its answer: the computers of the projects that gained
 * a rule hear of it, and the App writes its one reply (R5.5). A reply that cannot be written is
 * logged in fixed words; the rules stay.
 */
export function afterRules(ctx: Ctx, done: RulesAfter) {
  for (const project of done.changed) ctx.live.send(project, 'nudge');
  if (!done.items.length || !ctx.githubApp || answeredBefore(ctx, done.review)) return;
  let set = replying.get(ctx.db);
  if (!set) replying.set(ctx.db, (set = new Set()));
  const running = set;
  const work = reply(ctx, done).finally(() => running.delete(work));
  running.add(work);
}
async function reply(ctx: Ctx, done: RulesAfter) {
  const { place, guest } = done;
  // A guest's reply over their hour is left out without a line in the log: they choose how many.
  if (guest) {
    if (overGuests(ctx, 'reply', guest, place.repoId)) return;
  } else if (overHour(ctx, `rule-reply:${place.repoId}`, RULE_LIMITS.replies))
    return say(
      'A reply to rules in a review was not written: the repository had its replies for this hour.',
    );
  if (!spendInstallation(ctx, place.installation))
    return say(
      'A reply to rules in a review was not written: the account’s calls to GitHub for this hour are spent.',
    );
  const [owner = '', repo = ''] = place.name.split('/');
  try {
    await githubFor(ctx, place.installation, 'comment', {
      params: { owner, repo, number: place.number },
      body: { body: replyText(done.items) },
    });
  } catch {
    say('The App could not write its reply to rules in a review. The rules themselves were kept.');
  }
}
