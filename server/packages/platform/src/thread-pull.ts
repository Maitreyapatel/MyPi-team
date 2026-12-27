// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The pull request that a request for work ends in (0.35, STEP3 A9): its address, and GitHub's word
// that it was merged. The server asks a code host nothing for this. The address comes from the
// asked person's computer, and "merged" from the event GitHub sends a connected team anyway.
//
// An address from a computer is anybody's text until it is judged here. The asker's page makes a
// link of it, so what is kept is only ever https, at a repository that is a project of this team
// and of the person asked, and a number. Nor is there room for other words beside it, which would
// read as this MyPi's: the message is one fixed sentence, written here.
import { keyKind, THREAD_LIMITS } from '@mypi/protocol';
import { role, type Db, type Row } from './db.js';
import { plainKey } from './github-installations.js';
import { pullByNumber } from './github-pulls.js';
import { count } from './thread-store.js';

/** The one thing a MyPi says about work, before the address. */
const SENTENCE = 'The pull request is open: ';
/** GitHub's and Gitea's `pull/7` and `pulls/7`, GitLab's `-/merge_requests/7`, Bitbucket's. */
const PULL =
  /^https:\/\/(\S+?)\/(?:pull|pulls|pull-requests|(?:-\/)?merge_requests)\/([1-9]\d{0,9})$/;
/** The most characters of an address: as many as a file's path in a source may have. */
const MOST = THREAD_LIMITS.path;

export interface PullAddress {
  /** In lower case, as it is kept. */
  address: string;
  /** Where it lies: a project's key, if it is one's. */
  place: string;
  number: number;
}
/**
 * The address in a message that is an address and nothing else, or the one sentence with it; null for
 * any other text. That it lies in a project is `isIn`'s to say.
 */
export function pullAddress(text: string): PullAddress | null {
  const said = text.startsWith(SENTENCE) ? text.slice(SENTENCE.length) : text;
  if (said.length > MOST) return null;
  const address = said.toLowerCase();
  const [, place, number] = PULL.exec(address) ?? [];
  // A browser goes where it is written: no `..`, no default port, nothing it would read otherwise.
  if (!place || !URL.canParse(address) || new URL(address).href !== address) return null;
  return { address, place, number: Number(number) };
}
/** The message as it is kept and read. */
export const pullSentence = ({ address }: Pick<PullAddress, 'address'>) => `${SENTENCE}${address}`;
/**
 * The project's key a pull request lies in, or null: its place is a key to the letter. A key's port
 * may be git's own (`git.acme.example:2222/acme/api`): then the web has none.
 */
export const isIn = ({ place }: Pick<PullAddress, 'place'>, keys: readonly string[]) =>
  keys.find((key) => keyKind(key) === 'address' && [key, plainKey(key)].includes(place)) ?? null;
/** The keys of the projects of a thread's team that the person asked is in: where they may work. */
export function placesOf(db: Db, thread: Row): string[] {
  const rows = db
    .prepare('SELECT id, remote FROM projects WHERE team = ? AND merged_into IS NULL')
    .all(String(thread.team)) as Row[];
  return rows
    .filter((project) => role(db, String(project.id), String(thread.owner)))
    .map((project) => String(project.remote));
}
/** The address in the last message its MyPi wrote that is still there, or null. */
export function lastPull(db: Db, thread: Row): string | null {
  const last = db
    .prepare(
      `SELECT body FROM thread_messages WHERE thread = ? AND via = 'mypi' ORDER BY at DESC LIMIT 1`,
    )
    .get(Number(thread.key)) as Row | undefined;
  return last ? (pullAddress(String(last.body))?.address ?? null) : null;
}

/** The address GitHub gives a pull request, by the key a project has for its repository. */
const addressAt = (key: string, number: number) => `https://${key}/pull/${number}`;
/**
 * A pull request was merged, as GitHub's signed event said just now (github-events.ts): each request
 * that ended in it raises the team's sum, once. Only for the teams whose own connection covers the
 * repository: another team with the same one learns nothing by it. The thread itself stays as it is.
 */
export function pullMerged(db: Db, teams: string[], key: string, number: number, at: number) {
  const threads = db
    .prepare(
      `SELECT t.* FROM threads t JOIN json_each(?) team ON team.value = t.team WHERE t.pull = ?`,
    )
    .all(JSON.stringify(teams), addressAt(key, number)) as Row[];
  for (const thread of threads) count(db, thread, 'merged', at);
}
/** The same for one whose address arrives here after GitHub said that it was merged. */
export function countIfMerged(db: Db, thread: Row, { address, place, number }: PullAddress) {
  const key = plainKey(place);
  if (address !== addressAt(key, number)) return;
  const known = pullByNumber({ db }, key, number, { team: String(thread.team) });
  if (known?.merged) count(db, thread, 'merged', known.merged);
}
