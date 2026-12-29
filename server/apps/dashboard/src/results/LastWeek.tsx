// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Today's one line on the last week (0.37): from Monday to Wednesday, until this browser has opened the page of results. For
// somebody in a team that finished something, and nothing at all for everybody else. That it was read stays in the browser.
import { useRef } from 'react';
import { api, part, query } from '../api.js';
import { useApp, useLoad } from '../hooks.js';
import { to } from '../routes.js';
import type { TeamWorkspace } from '../types.js';
import { lastWeekText, speaksOfLastWeek, type TeamResults } from './model.js';
import { seenAt, teamNow } from './seen.js';

export function LastWeek() {
  const { me } = useApp();
  const now = useRef(Date.now()).current;
  const team = teamNow(me.teams.filter((one) => !one.personal));
  return team && speaksOfLastWeek(now, seenAt(team.id)) ? <Line team={team} /> : null;
}
function Line({ team }: { team: TeamWorkspace }) {
  const { data } = useLoad(
    () => api.get<TeamResults>(query(`teams/${part(team.id)}/results`, { weeks: 1 })),
    `last-week:${team.id}`,
  );
  // One that cannot be read is no news: the page itself says why.
  if (!data?.sums.finished) return null;
  return (
    <aside className="results-line" aria-label="Last week">
      <p>{lastWeekText(team.name, data.sums)}</p>
      <a href={to.results({ team: team.slug, weeks: 1 })}>See results</a>
    </aside>
  );
}
