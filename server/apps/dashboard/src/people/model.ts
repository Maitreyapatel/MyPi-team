// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// People and threads on the dashboard (0.35, STEP3 A8): what the server says of a thread, in the shape
// the client's own parts draw (vendored people/parts.tsx), so a thread looks and reads the same here
// as on a computer. Pure; tests/dashboard/people.test.ts covers it.
//
// What only a computer knows is never made up here: a draft, words that did not go, and notes found
// for a question that waits. A page of the dashboard sends at once or says why not.
import type {
  ThreadLine,
  ThreadMessageView,
} from '../../../../vendor/mypi-client/packages/shared/src/types.js';
import { threadWords } from '../../../../vendor/mypi-client/packages/shared/src/words.js';
import { whose } from '../../../../vendor/mypi-client/apps/web/src/people/model.js';
import type { Named, ThreadHead, ThreadPage } from '../types.js';

/** How often a page of people reads again while it is open (ms). */
export const EVERY = 20_000;
/** A thread in a list, or at the top of its page. `teams`: yours, for the team's name. */
export function lineOf(t: ThreadHead, me: string, teams: readonly Named[]): ThreadLine {
  const mine = t.asker === me;
  const other = mine ? { id: t.owner, name: t.ownerName } : { id: t.asker, name: t.askerName };
  const { state, updated, needsYou } = t;
  return {
    id: t.id,
    kind: t.kind,
    state,
    title: t.title,
    team: { id: t.team, name: teams.find((team) => team.id === t.team)?.name ?? 'Your team' },
    project: t.project ? { key: t.project, name: t.place?.name ?? t.project } : null,
    mine,
    with: other,
    created: t.created,
    updated,
    words: threadWords({ kind: t.kind, mine, name: other.name, state, updated, needsYou }),
    needsYou,
    unread: t.unread,
    sending: false,
    notSent: null,
  };
}
/** Its messages, each with who said it. The first one cannot be taken back: the thread begins there. */
export function messagesOf(t: ThreadPage, me: string): ThreadMessageView[] {
  return t.messages.map((m, i) => {
    const mine = m.author === me;
    const name = m.author === t.asker ? t.askerName : t.ownerName;
    return {
      id: m.id,
      mine,
      by: m.via === 'mypi' ? (mine ? 'Your MyPi' : `${whose(name)} MyPi`) : mine ? 'You' : name,
      via: m.via,
      text: m.text,
      sources: m.sources,
      at: m.at,
      sending: false,
      canTakeBack: mine && i > 0,
    };
  });
}
/**
 * Whether the page says that your MyPi may have a draft: on a thread you were asked in, while it
 * waits for you, and once your MyPi answered it by itself, when it may have more to say. It is worked
 * out from the thread alone, so it is the same whether or not there is one.
 */
export const mayHaveDraft = (t: ThreadPage, me: string): boolean =>
  t.owner === me &&
  (t.needsYou ||
    (t.state === 'answered' && t.messages.findLast((m) => m.author === me)?.via === 'mypi'));

/** A project's address as someone pastes it: "https://github.com/acme/api.git" names the same. */
export const addressOf = (text: string) =>
  text
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');

/** What has such an id: a thread, a message in one, or a goal on a board (0.36). */
type IdKind = 'th' | 'tm' | 'g';
/** Ids are made by the sender, long and random: whoever sees one learns nothing from it. */
export function newId(kind: IdKind): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const text = btoa(String.fromCharCode(...bytes));
  return `${kind}_${text.replaceAll('+', '-').replaceAll('/', '_')}`;
}
/** What was sent from a place and not answered for: the same words sent again have the same id. */
const sends = new Map<string, { what: string; id: string }>();
/**
 * The id for something sent from a place ("the box on Ben's page"). When the server's answer was lost
 * and the person presses again, the id is the same, so it is there once. Other words get a new one.
 */
export function sendId(kind: IdKind, place: string, body: object): string {
  const what = JSON.stringify(body);
  const last = sends.get(place);
  if (last?.what === what) return last.id;
  const id = newId(kind);
  sends.set(place, { what, id });
  return id;
}
/** It arrived: the same words sent from there again are a new message. */
export const arrived = (place: string) => void sends.delete(place);
