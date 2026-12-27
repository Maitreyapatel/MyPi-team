// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Cards that were on GitHub before 0.34.2 may show the first line of a note that its person keeps: an
// older MyPi put it there. Once after the update, each such card is deleted and posted again without
// it. The next event of its pull request would do the same (github-cards.ts), but most of those pull
// requests are closed and get none.
//
// Which cards those are is worked out once, at the first start, and kept in `meta`. So a restart goes on
// where it was, and a note that is reworded later never sends the whole list again. It is held back:
//
// - One card at a time, with a gap between two. Each is at most three writes at GitHub, which takes
//   500 an hour from an App in one place, and 80 a minute.
// - Its calls count in the installation's hour with every other card's (`spendInstallation`).
// - When GitHub asks to slow down, or that hour is spent, it stops until the next hour.
// - It gives up after 30 days. A card whose repository MyPi does not post on any more stays as it is.
import type { Evidence } from '@mypi/protocol';
import type { Ctx } from './ctx.js';
import { getMeta, now, setMeta, type Db, type Row } from './db.js';
import { cardsToClean, cleanById, keepToClean } from './github-cards.js';
import { evidenceJudge } from './given-out.js';

/** How it is held back. A test makes these short. */
export const CLEAN_LIMITS = {
  /** From the server's start to the first card: an update that goes wrong is taken back by then. */
  firstMs: 5 * 60_000,
  /** Between two cards. */
  gapMs: 25_000,
  /** Between two rounds over what is left. */
  againMs: 3_600_000,
  days: 30,
};
/** When the list was worked out. */
const SINCE = 'cards-to-clean-since';
const DAY = 86_400_000;
const say = (text: string) => void process.stderr.write(`mypi server: ${text}\n`);

/** Work out which cards name notes their team does not have, the first time only. */
export function findCardsToClean(db: Db): number[] {
  const known = cardsToClean(db);
  if (known) return known;
  const judge = evidenceJudge(db);
  const ids = (
    db
      .prepare(
        `SELECT id, project, evidence FROM github_cards
         WHERE number IS NOT NULL AND notes = 'lines' ORDER BY changed DESC, id DESC`,
      )
      .all() as Row[]
  ).flatMap((row) => {
    try {
      const e = JSON.parse(String(row.evidence)) as Evidence;
      return judge(String(row.project), e) === e ? [] : [Number(row.id)];
    } catch {
      return [];
    }
  });
  startCleaning(db, ids);
  return ids;
}
/** Keep the list, as worked out now. */
export function startCleaning(db: Db, ids: number[]) {
  keepToClean(db, ids);
  setMeta(db, SINCE, now());
}
/** Clean the cards that are left, now and then until none is. Returns what stops it. */
export function cleanCards(ctx: Ctx): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let wake: (() => void) | undefined;
  const later = (ms: number, run: () => void) => {
    timer = setTimeout(run, ms);
    timer.unref();
  };
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      later(ms, resolve);
    });
  const round = async () => {
    /** The list without a card, or with it at the end: what GitHub refuses holds up no other. */
    const drop = (id: number, back: number[] = []) =>
      keepToClean(ctx.db, [...(cardsToClean(ctx.db) ?? []).filter((one) => one !== id), ...back]);
    let done = 0;
    for (const id of cardsToClean(ctx.db) ?? []) {
      if (stopped) return;
      const how = await cleanById(ctx, id);
      if (stopped) return;
      if (how === 'clean') {
        drop(id);
        done++;
      } else drop(id, [id]);
      if (how === 'wait') break;
      if (how !== 'unserved') await pause(CLEAN_LIMITS.gapMs);
    }
    if (done) say(`Posted again on GitHub without notes their team lacks: ${done} card(s).`);
  };
  const again = () => {
    if (stopped) return;
    if (!(cardsToClean(ctx.db) ?? []).length) return;
    if (now() - (getMeta<number>(ctx.db, SINCE) ?? 0) > CLEAN_LIMITS.days * DAY)
      return keepToClean(ctx.db, []);
    void round()
      .catch(() => {
        if (!stopped) say('Posting older cards again stopped at an error. It goes on in an hour.');
      })
      .then(() => !stopped && later(CLEAN_LIMITS.againMs, again));
  };
  findCardsToClean(ctx.db);
  if (ctx.githubApp) later(CLEAN_LIMITS.firstMs, again);
  return () => {
    stopped = true;
    clearTimeout(timer);
    wake?.();
  };
}
