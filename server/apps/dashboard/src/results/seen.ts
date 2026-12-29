// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What this browser remembers of Results (0.37): the team that was open last, and when its page was read. Nothing of it goes
// to the server: nobody is told who looks.
import type { TeamWorkspace } from '../types.js';

const TEAM = 'mypi.results.team';
const SEEN = 'mypi.results.seen';
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
/** The team whose page opens when none is named: the one from last time, else the first. */
export const teamNow = (teams: readonly TeamWorkspace[]): TeamWorkspace | null =>
  teams.find((team) => team.id === read(TEAM)) ?? teams[0] ?? null;
export const seenAt = (team: string) => Number(read(`${SEEN}.${team}`)) || null;
export function sawResults(team: string) {
  try {
    localStorage.setItem(TEAM, team);
    localStorage.setItem(`${SEEN}.${team}`, String(Date.now()));
  } catch {
    /* a private window forgets */
  }
}
