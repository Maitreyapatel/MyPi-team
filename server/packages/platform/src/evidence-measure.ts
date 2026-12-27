// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The numbers of a team's Evidence panel (0.33, STEP1 E10), worked out from kept rows only: how
// many pull requests were opened, how many carry an evidence card, and how long they waited for
// their first approval, with a card and without one.
//
// Pure: no database, no clock and no locale. Every time is a UTC instant in milliseconds, so a
// result never depends on where the server or the reader is.
//
// Rule 1 of the team plan: work is counted, people are not. A row here has times and a card's
// word, never a name, so nothing can rank a person.
import type { CardStatus } from '@mypi/protocol';

const HOUR = 3_600_000;
/** A median of fewer pull requests than this is not shown as a number: it would be noise. */
export const FEWEST = 5;

/** What the numbers need of a pull request (`Pull`), and the word of its card, if it has one. */
export interface MeasuredPull {
  opened: number;
  /** When it was marked ready: `opened` when it never was a draft, null while it is one. */
  ready: number | null;
  /** Its first approval. */
  approved: number | null;
  closed: number | null;
  draft: boolean;
  /** The word of its posted card (`complete`, `partial`, `none`); null when it has none. */
  card: CardStatus | null;
  /** When its first card was posted, by this server's clock; null when it has none. */
  cardAt: number | null;
}
/** A median in hours, or null when fewer than `FEWEST` pull requests make it; and how many do. */
export interface Median {
  hours: number | null;
  count: number;
}
/**
 * What one window of time holds. Every pull request opened in it is in exactly one of
 * `approved`, `open`, `drafts` and `closed`, so they add up to `opened`.
 */
export interface Measure {
  opened: number;
  /** Approved at least once, whatever happened next. */
  approved: number;
  /** Not approved, not a draft, and not closed: still waiting for a review. */
  open: number;
  /** Not approved, and still a draft. */
  drafts: number;
  /** Closed (merged or not) without an approval. */
  closed: number;
  /**
   * How many carry a posted card, and how many of those read complete. An approved one counts
   * only when its first card was posted before its first approval (`hasCard`).
   */
  cards: number;
  complete: number;
  /** Hours to the first approval of the approved ones, with a card and without one. */
  withCard: Median;
  withoutCard: Median;
  /** The same for all of them: what the starting point compares with. */
  all: Median;
}
/** A window of time: opened at `from` or later, and before `to` (null: no end). */
export interface Window {
  from: number;
  to: number | null;
}

/**
 * Hours from when a pull request asked for a review to its first approval, or null when it has
 * none. It asks when it is opened, or when it is marked ready if it opened as a draft. An approval
 * given while it was still a draft counts from when it was opened.
 */
export function hoursToApproval(pull: Pick<MeasuredPull, 'opened' | 'ready' | 'approved'>) {
  if (pull.approved === null) return null;
  const asked = pull.ready !== null && pull.ready <= pull.approved ? pull.ready : pull.opened;
  return Math.max(0, pull.approved - asked) / HOUR;
}
/**
 * The middle value (the mean of the two middle ones for an even count), or null for fewer than
 * `FEWEST` values.
 */
export function median(values: readonly number[]): Median {
  const count = values.length;
  if (count < FEWEST) return { hours: null, count };
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(count / 2);
  const hours = count % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
  return { hours, count };
}
/**
 * Whether a pull request counts as one with a card. An approved one does only when its first card
 * was posted before its first approval: a card posted after it cannot have helped the review. One
 * never approved counts by whether it has a card now.
 */
export function hasCard(pull: Pick<MeasuredPull, 'card' | 'cardAt' | 'approved'>): boolean {
  if (pull.card === null) return false;
  if (pull.approved === null) return true;
  return pull.cardAt !== null && pull.cardAt < pull.approved;
}
/** The numbers of the pull requests opened in one window. */
export function measure(pulls: readonly MeasuredPull[], window: Window): Measure {
  const inside = pulls.filter(
    (pull) => pull.opened >= window.from && (window.to === null || pull.opened < window.to),
  );
  const withCard: number[] = [];
  const withoutCard: number[] = [];
  const out = { opened: inside.length, approved: 0, open: 0, drafts: 0, closed: 0 };
  let cards = 0;
  let complete = 0;
  for (const pull of inside) {
    const carded = hasCard(pull);
    if (carded) cards++;
    if (carded && pull.card === 'complete') complete++;
    const hours = hoursToApproval(pull);
    if (hours !== null) {
      out.approved++;
      (carded ? withCard : withoutCard).push(hours);
    } else if (pull.closed !== null) out.closed++;
    else if (pull.draft) out.drafts++;
    else out.open++;
  }
  return {
    ...out,
    cards,
    complete,
    withCard: median(withCard),
    withoutCard: median(withoutCard),
    all: median([...withCard, ...withoutCard]),
  };
}
