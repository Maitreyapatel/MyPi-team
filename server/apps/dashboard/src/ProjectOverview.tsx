// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A project's Overview (0.29): how much is in it, what needs you and what runs there (Today's list,
// for this project), where you left off, its runs and what changed. The same parts, words and
// spacing as the client's project Overview.
import type {
  TodayItem,
  TodayRunning,
} from '../../../vendor/mypi-client/packages/shared/src/types.js';
import { inProject } from '../../../vendor/mypi-client/apps/web/src/today/feed.js';
import { NeedsYou, RunningNow } from '../../../vendor/mypi-client/apps/web/src/today/parts.js';
import { WorkRows } from '../../../vendor/mypi-client/apps/web/src/work/parts.js';
import { api, query } from './api.js';
import { useApp, useLoad } from './hooks.js';
import { Activity } from './ProjectPeople.js';
import { to } from './routes.js';
import { act } from './Today.js';
import { useTodayState } from './today/load.js';
import type { ProjectDetail, SummaryView } from './types.js';
import { Ago } from './ui.js';
import { serverRows } from './work/rows.js';
import { useLocalScope, useProjectRuns } from './work/Work.js';

/** This many results: the Work tab has them all. */
const FEW = 5;
/** One figure: what it counts, how many, and a line that explains it. */
function Tile({ label, value, detail }: { label: string; value: number; detail: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
      <dd className="detail">{detail}</dd>
    </div>
  );
}
/** Where you left off here: your latest session about this project, from any of your computers. */
function LeftOff({ project }: { project: string }) {
  const last = useLoad(
    () =>
      api
        .get<{ summaries: SummaryView[] }>(query('memory/summaries', { project, limit: 1 }))
        .then((r) => r.summaries[0] ?? null),
    `left-off:${project}`,
  );
  const s = last.data;
  if (!s) return null;
  return (
    <section className="today-part" aria-labelledby="project-left-off">
      <h2 id="project-left-off">Where you left off</h2>
      <div className="card left-off">
        <p>
          <strong>{s.goal || 'Session'}</strong>{' '}
          <span className="muted small">
            <Ago at={s.at} />
          </span>
        </p>
        {s.summary && <p className="clamp">{s.summary}</p>}
        {s.nextStep && (
          <p>
            <span className="muted">Next:</span> {s.nextStep}
          </p>
        )}
        {s.openThreads.length > 0 && (
          <ul className="small">
            {s.openThreads.slice(0, 4).map((thread, i) => (
              <li key={i}>{thread}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
/** Today's items in one project: by its id here, or by the id each computer gives it. */
function here<T extends TodayItem | TodayRunning>(items: T[], name: string, ids: string[]) {
  return items.filter((item) => ids.some((scope) => inProject([item], { scope, name }).length));
}
export function ProjectOverview({ detail, all }: { detail: ProjectDetail; all: boolean }) {
  const { project, team, counts, members } = detail;
  const { me } = useApp();
  const today = useTodayState();
  const local = useLocalScope(project.remote);
  const runs = useProjectRuns(detail);
  const ids = [project.id, ...(local ? [local] : [])];
  const feed = today.merged?.feed;
  const needs = here(feed?.needs ?? [], project.name, ids);
  const running = here(feed?.running ?? [], project.name, ids);
  const results = runs.data ? serverRows({ runs: runs.data.runs, live: [] }, 'all') : [];
  const work = to.projectWork(project.id, { kind: 'runs' });
  return (
    <div className="project-overview">
      <dl className="stat-tiles">
        <Tile
          label="Notes"
          value={counts.notes}
          detail={counts.held ? `${counts.held} wait for an OK` : 'none wait for an OK'}
        />
        <Tile label="Runs" value={counts.runs} detail="results shared here" />
        <Tile
          label="People"
          value={members.length}
          detail={team.personal ? 'your private workspace' : `in ${team.name}`}
        />
        {me.server.mode === 'cloud' && (
          <Tile
            label="Your sessions"
            value={counts.sessions ?? 0}
            detail="summaries from your computers"
          />
        )}
      </dl>
      {needs.length > 0 && (
        <NeedsYou items={needs} can={() => true} act={(item, a) => act(today, item, a)} inProject />
      )}
      <RunningNow running={running} empty="Nothing is running in this project." inProject />
      {(counts.sessions ?? 0) > 0 && <LeftOff project={project.id} />}
      {results.length > 0 && (
        <section className="today-part" aria-labelledby="project-runs">
          <h2 id="project-runs">Runs</h2>
          <WorkRows rows={results.slice(0, FEW)} fixed />
          {results.length > FEW && (
            <p className="small">
              <a href={work}>All runs in this project</a>
            </p>
          )}
        </section>
      )}
      <section className="today-part" aria-labelledby="project-activity">
        <h2 id="project-activity">{all ? 'All activity' : 'Recent activity'}</h2>
        <Activity detail={detail} all={all} />
      </section>
    </div>
  );
}
