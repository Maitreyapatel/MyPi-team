// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Where work starts (0.39, STEP2B A6): your default computer first, then your other computers that are on. Pure, tested in
// tests/dashboard/start.test.ts; Start.tsx draws it for the board, Agents, Work and Get started.

/** A computer that can start something now: online, paired with this browser, and offering the route. */
export interface Place {
  link: string;
  name: string;
}
/** The places in their order, and what the first start does: start at once, or ask which computer. */
export interface StartPlan {
  /** Your default when it can start now; else the only one there is; else null. */
  first: Place | null;
  /** The others, for the menu. */
  others: Place[];
  /** No default, and more than one could start it: the first start asks, and offers to remember. */
  asks: boolean;
  /** Your default is not one that can start it now (off, not paired, or older): say so. */
  defaultAway: boolean;
}
export function planStart(places: Place[], defaultLink: string | null): StartPlan {
  const mine = defaultLink ? places.find((p) => p.link === defaultLink) : undefined;
  if (mine)
    return {
      first: mine,
      others: places.filter((p) => p !== mine),
      asks: false,
      defaultAway: false,
    };
  const defaultAway = !!defaultLink;
  if (places.length === 1) return { first: places[0]!, others: [], asks: false, defaultAway };
  return { first: null, others: places, asks: places.length > 1, defaultAway };
}
/** Places in the order of the plan: the default first. */
export const ordered = (places: Place[], defaultLink: string | null): Place[] => {
  const plan = planStart(places, defaultLink);
  return plan.first ? [plan.first, ...plan.others] : plan.others;
};
/** The words of a start button: "Start a session on Desk". */
export const startLabel = (what: string, place: Place | null) =>
  place ? `${what} on ${place.name}` : what;

/** Whether a computer's MyPi is this release or later: `0.39.0` and on start sessions from here (they name each project). */
export function atLeast(version: string, min: string): boolean {
  const parts = (v: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(v) ?? []).slice(1, 4).map(Number);
  const [a, b] = [parts(version), parts(min)];
  if (a.length < 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
}
