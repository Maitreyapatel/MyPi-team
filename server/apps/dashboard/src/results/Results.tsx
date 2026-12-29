// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The Results page of a team (0.37, `#/results/TEAM`): what was finished and whether it was checked, what got better, what is
// checked and not used yet, reviews, what was learned, and what people asked each other. Every number leads to its lines, and
// every line to its goal, run or pull request. Nobody is named: work is counted, people are not.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../../../../vendor/mypi-client/apps/web/src/ui/Copy.js';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part, query } from '../api.js';
import { plural } from '../format.js';
import { replace, useApp, useLoad, useTitle } from '../hooks.js';
import { to, type ResultsAsk } from '../routes.js';
import { TeamEvidence } from '../TeamEvidence.js';
import { TeamRules } from '../TeamRules.js';
import { TeamThreads } from '../TeamThreads.js';
import type { TeamWorkspace } from '../types.js';
import { ErrorNote, Unavailable, Waiting } from '../ui.js';
import {
  beforeText,
  dayOf,
  FEW,
  headline,
  isNew,
  markOf,
  medianTime,
  PERIODS,
  periodText,
  proofWords,
  resultsText,
  rulesText,
  showing,
  titleOf,
  triesText,
  unseenText,
  valueText,
  waitText,
  type Line,
  type Show,
  type TeamResults,
  type Wait,
} from './model.js';
import { sawResults, teamNow } from './seen.js';
import { ResultWeeks } from './Weeks.js';

/** Lines of a list before "Show all". */
const LINES = 10;

function Block({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const id = useId();
  return (
    <section className="result-block" aria-labelledby={id}>
      <h2 id={id}>
        {title}
        {count !== undefined && <span className="count">{count}</span>}
      </h2>
      {children}
    </section>
  );
}
/** A list that begins short. Where it starts anew (`of`), it is short again. */
function Few<T>({
  items,
  of,
  children,
}: {
  items: T[];
  of?: string;
  children: (item: T, i: number) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [of]);
  const shown = all ? items : items.slice(0, LINES);
  return (
    <>
      <ul className="result-lines">{shown.map(children)}</ul>
      {items.length > LINES && (
        <p>
          <button className="link small" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${items.length}`}
          </button>
        </p>
      )}
    </>
  );
}
const Outside = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
);
/** A line's name, leading to its goal, else its run, else its pull request. */
function Name({ one }: { one: Line | Wait }) {
  const title = titleOf(one);
  if (one.goal) return <a href={to.goal(one.goal)}>{title}</a>;
  if (one.run) return <a href={to.run(one.project, one.run)}>{title}</a>;
  return one.pull?.url ? <Outside href={one.pull.url}>{title}</Outside> : <>{title}</>;
}
/** Its pull request beside it, unless that is its name already. */
const Pull = ({ one }: { one: Line | Wait }) =>
  one.pull && one.title !== null ? (
    one.pull.url ? (
      <Outside href={one.pull.url}>#{one.pull.number}</Outside>
    ) : (
      <>#{one.pull.number}</>
    )
  ) : null;

function Finished({
  results,
  show,
  onShow,
}: {
  results: TeamResults;
  show: Show;
  onShow: (show: Show) => void;
}) {
  const { sums, finished, earlier } = results;
  const place = usePlace(results);
  const chips: [Show, string, number][] = [
    ['all', 'All', sums.finished],
    ['checked', 'Checked', sums.checked],
    ['partly', 'In part', sums.partly],
    ['none', 'Not checked', sums.none],
    ['back', 'Taken back', sums.back],
  ];
  const lines = finished.filter(showing(show));
  const n = chips.find(([key]) => key === show)![2];
  return (
    <div id="finished">
      <Block title="Finished" count={sums.finished}>
        {sums.finished > 0 && (
          <div className="result-chips" role="group" aria-label="Which lines">
            {chips
              .filter(([key, , count]) => count > 0 || key === 'all' || key === show)
              .map(([key, label, count]) => (
                <button
                  key={key}
                  className="small"
                  aria-pressed={show === key}
                  onClick={() => onShow(key)}
                >
                  {label} <span className="count">{count}</span>
                </button>
              ))}
          </div>
        )}
        <Few items={lines} of={`${show} ${results.period.weeks} ${results.project}`}>
          {(one, i) => {
            const mark = markOf(one);
            return (
              <li
                key={`${one.at} ${one.goal ?? one.pull?.number ?? i}`}
                className={`is-${mark.tone}`}
              >
                <span className="result-mark" aria-hidden="true">
                  {mark.sign}
                </span>
                <span className="result-main">
                  <span>
                    <span className="sr-only">{mark.word}: </span>
                    <Name one={one} />
                  </span>
                  <span className="small muted">
                    {one.back !== null && `taken back by #${one.back} · `}
                    {proofWords(one).map((p, j) =>
                      'code' in p ? (
                        <code key={j}>{p.code}</code>
                      ) : 'text' in p ? (
                        <span key={j}> {p.text}</span>
                      ) : null,
                    )}
                  </span>
                </span>
                <span className="result-side small muted">
                  <span>{place(one.project)}</span>
                  <Pull one={one} />
                  <span>{dayOf(one.at)}</span>
                </span>
              </li>
            );
          }}
        </Few>
        {!lines.length && sums.finished > 0 && <p className="muted">None in this time.</p>}
        {!sums.finished && (
          <p className="muted">
            A goal that is done, or a pull request that is merged, stands here.
          </p>
        )}
        {n > lines.length && (
          <p className="small muted">
            The newest {lines.length} of {n}.
          </p>
        )}
        {show === 'all' &&
          earlier.map(({ project, pull, by }) => (
            <p key={`${project} ${by?.number}`} className="small muted">
              ↩ <PullLink pull={pull} />, from before this time, was taken back by{' '}
              <PullLink pull={by} /> in {place(project)}.
            </p>
          ))}
      </Block>
    </div>
  );
}
const PullLink = ({ pull }: { pull: { number: number; url: string | null } | null }) =>
  !pull ? null : pull.url ? <Outside href={pull.url}>#{pull.number}</Outside> : <>#{pull.number}</>;
const usePlace = ({ places }: Pick<TeamResults, 'places'>) => {
  const names = new Map(places.map(({ id, name }) => [id, name]));
  return (id: string) => names.get(id) ?? '';
};

function Better({ results }: { results: TeamResults }) {
  const place = usePlace(results);
  if (!results.better.length) return null;
  return (
    <Block title="Got better" count={results.lines.better}>
      <Few items={results.better}>
        {(one, i) => (
          <li key={i}>
            <span className="result-main">
              <span>
                <Name one={one} />
              </span>
              <span className="small muted">
                {proofWords(one)
                  .map((p) => ('code' in p ? p.code : 'text' in p ? p.text : ''))
                  .join(' ')}
                {one.attempts ? `, after ${plural(one.attempts, 'attempt')}` : ''}
              </span>
            </span>
            <strong className="result-value">{valueText(one.value!, titleOf(one))}</strong>
            <span className="result-side small muted">
              <span>{place(one.project)}</span>
              <Pull one={one} />
            </span>
          </li>
        )}
      </Few>
    </Block>
  );
}
function Unused({ results, now }: { results: TeamResults; now: number }) {
  const place = usePlace(results);
  if (!results.waiting.length) return null;
  return (
    <Block title="Checked, not used yet" count={results.lines.waiting}>
      <p className="small muted">
        These passed their check, and MyPi has seen no merge. Is one of them in use? Then its owner
        says so on <a href={to.board()}>the board</a>, with Done.
      </p>
      <Few items={results.waiting}>
        {(one, i) => (
          <li key={i}>
            <span className="result-main">
              <span>
                <Name one={one} />
              </span>
              <span className="small muted">{waitText(one, now)}</span>
            </span>
            {one.value && (
              <strong className="result-value">{valueText(one.value, titleOf(one))}</strong>
            )}
            <span className="result-side small muted">
              <span>{place(one.project)}</span>
              <Pull one={one} />
            </span>
          </li>
        )}
      </Few>
    </Block>
  );
}
function ByProject({ results }: { results: TeamResults }) {
  const place = usePlace(results);
  if (results.project || results.projects.length < 2) return null;
  return (
    <Block title="By project">
      <table className="result-table">
        <thead>
          <tr>
            <th scope="col">Project</th>
            <th scope="col">Finished</th>
            <th scope="col">Check passed</th>
            <th scope="col">Taken back</th>
          </tr>
        </thead>
        <tbody>
          {results.projects.map(({ project, sums }) => (
            <tr key={project}>
              <th scope="row">
                <a href={to.project(project)}>{place(project)}</a>
              </th>
              <td>{sums.finished}</td>
              <td>
                {sums.checked} of {sums.finished}
              </td>
              <td>{sums.back}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Block>
  );
}
function Tile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={value === FEW ? 'few' : undefined}>{value}</dd>
      <dd className="detail">{detail}</dd>
    </div>
  );
}
/** The panel for each repository. It is open where its owner can do something: read a repository again. */
const EachRepository = ({ results, team }: { results: TeamResults; team: TeamWorkspace }) => (
  <details className="result-more" open={results.review.unread > 0 && team.role === 'owner'}>
    <summary>Each repository, the last 30 days</summary>
    <TeamEvidence team={team} />
  </details>
);
function Review({ results, team }: { results: TeamResults; team: TeamWorkspace }) {
  const { review, github } = results;
  const canConnect = team.role !== 'member';
  if (!github && !canConnect) return null;
  return (
    <Block title="Review">
      {!github ? (
        <p>
          Connect GitHub to see pull requests here, and how long each waits for a first approval:{' '}
          <a href={to.team(team.slug, 'settings')}>Settings, GitHub</a>.
        </p>
      ) : (
        <>
          <p className="small muted">
            From opened, or marked ready, to the first approval. Half of the approved ones took
            less. A median needs 5.
          </p>
          {review.opened > 0 || review.before ? (
            <dl className="stat-tiles evidence-tiles">
              <Tile
                label="All"
                value={medianTime(review.all)}
                detail={`${review.approved} approved of ${review.opened} opened`}
              />
              <Tile
                label="With an evidence card"
                value={medianTime(review.withCard)}
                detail={`${review.withCard.count} approved`}
              />
              <Tile
                label="Without one"
                value={medianTime(review.withoutCard)}
                detail={`${review.withoutCard.count} approved`}
              />
              {review.before && (
                <Tile
                  label="Before MyPi"
                  value={medianTime(review.before)}
                  detail={`${review.before.count} approved, in the 30 days before`}
                />
              )}
            </dl>
          ) : (
            <p>No pull request was opened in this time.</p>
          )}
          <EachRepository results={results} team={team} />
        </>
      )}
    </Block>
  );
}
function LearnedLines({
  title,
  lines,
  results,
}: {
  title: string;
  lines: TeamResults['without'];
  results: TeamResults;
}) {
  const place = usePlace(results);
  if (!lines.length) return null;
  return (
    <div>
      <h3>{title}</h3>
      <Few items={lines}>
        {(one) => (
          <li key={one.run}>
            <span className="result-main">
              <a href={to.run(one.project, one.run)}>{one.title || 'A run'}</a>
            </span>
            <span className="result-side small muted">
              <span>{place(one.project)}</span>
              <span>{dayOf(one.at)}</span>
            </span>
          </li>
        )}
      </Few>
    </div>
  );
}
function Learned({ results, team }: { results: TeamResults; team: TeamWorkspace }) {
  const { rules, without, looked, tries } = results;
  const place = usePlace(results);
  const said = rulesText(rules);
  const tried = triesText(tries);
  if (!said && !without.length && !looked.length && !tried) return null;
  return (
    <Block title="Learned">
      {said && <p>{said}</p>}
      {rules.newest.length > 0 && (
        <ul className="result-lines">
          {rules.newest.map((rule) => (
            <li key={`${rule.project} ${rule.uid}`}>
              <span className="result-main">
                <a
                  href={
                    place(rule.project)
                      ? to.note(rule.project, rule.uid)
                      : to.team(team.slug, 'handbook')
                  }
                >
                  {rule.text}
                </a>
              </span>
              <span className="result-side small muted">
                <span>{place(rule.project) || 'Handbook'}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <LearnedLines title="Tried without gain" lines={without} results={results} />
      <LearnedLines title="Looked into" lines={looked} results={results} />
      {tried && <p className="small muted">{tried}</p>}
      <details className="result-more">
        <summary>Team rules, week by week</summary>
        <TeamRules team={team} />
      </details>
    </Block>
  );
}
function HowCounted({ results }: { results: TeamResults }) {
  return (
    <details className="result-how">
      <summary>How this is counted</summary>
      <ul>
        <li>
          <strong>Finished:</strong> a goal that is done, or a merged pull request, into any branch.
          A goal, its run and its pull request are one line. Opened again, a goal is not finished;
          what was merged for it stays.
        </li>
        <li>
          <strong>Checked:</strong> a check passed on exactly the commit that was merged, or a
          person pressed Looks good. When a goal’s own check failed last, it is not checked.
        </li>
        <li>
          <strong>No check known:</strong> nobody told MyPi of one. It does not read GitHub’s own
          checks, and an approval there is no check.
        </li>
        <li>
          <strong>Taken back:</strong> by GitHub’s own Revert button. MyPi does not see a change
          that was undone by hand.
        </li>
        <li>
          <strong>Got better:</strong> a number measured on the merged code, better than at the
          start.
        </li>
        <li>
          <strong>Not here:</strong> work without a goal, a run or a pull request. MyPi cannot tell
          whether a person or an agent wrote a pull request.
        </li>
        <li>
          <strong>Weeks</strong> begin on Monday, UTC. These numbers cover the projects you are in:{' '}
          {results.places.map(({ name }) => name).join(', ')}.
        </li>
        <li>
          <strong>Names:</strong> MyPi adds none here. A goal’s own sentence stands as somebody
          wrote it.
        </li>
      </ul>
    </details>
  );
}
/** A team that has nothing yet: what will stand here, and the one next step. */
function New({ results, team }: { results: TeamResults; team: TeamWorkspace }) {
  return (
    <div className="empty result-new">
      <p>
        <strong>Nothing to show yet.</strong> This page fills by itself: what the team finished and
        whether it was checked, what got better, and what was learned.
      </p>
      {!results.places.length ? (
        <p>
          It begins with a project. Share one: <code>mypi team share</code> in its repository.
        </p>
      ) : !results.github && team.role !== 'member' ? (
        <p>
          The next step: <a href={to.team(team.slug, 'settings')}>connect GitHub</a>, so that merged
          pull requests count. Goals on <a href={to.board()}>the board</a> count without it.
        </p>
      ) : (
        <p>
          The next step: put a goal on <a href={to.board()}>the board</a> and say when it is done.
        </p>
      )}
    </div>
  );
}

export function ResultsPage({ team: key, weeks, project }: ResultsAsk) {
  const { me } = useApp();
  useTitle('Results');
  const teams = me.teams.filter((team) => !team.personal);
  const team =
    teams.find((one) => one.slug === key || one.id === key) ?? (key ? null : teamNow(teams));
  if (!teams.length)
    return (
      <section className="results-page">
        <h1>Results</h1>
        <div className="empty">
          <p>
            Results are for a team: what it finished, whether it was checked, and what got better.
          </p>
          <p>
            <a href={to.teams()}>Teams</a> says how to start or join one.
          </p>
        </div>
      </section>
    );
  if (!team)
    return (
      <Unavailable
        title="This team is not available"
        error="No such team, or you are not in it."
        retry={() => window.location.reload()}
      />
    );
  return <Of key={team.id} team={team} teams={teams} weeks={weeks} project={project} />;
}
function Of({
  team,
  teams,
  weeks,
  project,
}: Omit<ResultsAsk, 'team'> & { team: TeamWorkspace; teams: TeamWorkspace[] }) {
  const loaded = useLoad(
    () => api.get<TeamResults>(query(`teams/${part(team.id)}/results`, { weeks, project })),
    `results:${team.id}:${weeks}:${project ?? ''}`,
  );
  const [show, setShow] = useState<Show>('all');
  const now = useRef(Date.now()).current;
  const results = loaded.data;
  useEffect(() => sawResults(team.id), [team.id]);
  useEffect(() => setShow('all'), [weeks, project]);
  const at = (over: Partial<ResultsAsk>) =>
    to.results({ team: team.slug, weeks, project, ...over });
  const lead = (next: Show) => {
    setShow(next);
    document.getElementById('finished')?.scrollIntoView({ block: 'start' });
  };
  const copy = async () => {
    const ok = await copyText(resultsText(results!, team.name, Date.now()));
    toast(ok ? 'Copied.' : 'This browser does not allow it here. Print the page instead.');
  };
  const fresh = results && isNew(results);
  return (
    <section className="results-page">
      <header className="result-head">
        <div>
          <h1>Results</h1>
          <p className="muted">
            {teams.length > 1 ? (
              <select
                aria-label="Team"
                value={team.slug}
                onChange={(event) => replace(to.results({ team: event.target.value, weeks }))}
              >
                {teams.map((one) => (
                  <option key={one.id} value={one.slug}>
                    {one.name}
                  </option>
                ))}
              </select>
            ) : (
              <span>{team.name}</span>
            )}
            {results && results.places.length > 1 && (
              <select
                aria-label="Project"
                value={project ?? ''}
                onChange={(event) => replace(at({ project: event.target.value || undefined }))}
              >
                <option value="">All your projects</option>
                {results.places.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            )}
            {results && <span>{periodText(results.period)}</span>}
          </p>
        </div>
        <div className="result-tools">
          {!fresh && (
            <nav className="result-chips" aria-label="How long">
              {PERIODS.map((one) => (
                <a
                  key={one.weeks}
                  className="button small"
                  href={at({ weeks: one.weeks })}
                  aria-current={one.weeks === weeks ? 'true' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    replace(at({ weeks: one.weeks }));
                  }}
                >
                  {one.label}
                </a>
              ))}
            </nav>
          )}
          {results && !fresh && (
            <span className="actions">
              <button className="small" onClick={() => void copy()}>
                Copy as text
              </button>
              <button className="small" onClick={() => window.print()}>
                Print
              </button>
            </span>
          )}
        </div>
      </header>
      {!results ? (
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      ) : fresh ? (
        <>
          <New results={results} team={team} />
          {results.github && <EachRepository results={results} team={team} />}
          <TeamThreads team={team} quiet />
        </>
      ) : (
        <>
          <ErrorNote text={loaded.error} />
          <div className="result-lead">
            <p className="result-say">
              {headline(results.sums).map(({ text, show: next }, i) =>
                next ? (
                  <button key={i} className="link" onClick={() => lead(next)}>
                    {text}
                  </button>
                ) : (
                  <span key={i}>{text}</span>
                ),
              )}
            </p>
            {results.before && <p className="muted">{beforeText(results.before)}</p>}
            <ResultWeeks weeks={results.weeks} period={results.period} />
            {unseenText(results).map((one) => (
              <p key={one} className="small muted">
                {one}
              </p>
            ))}
          </div>
          <Better results={results} />
          <Unused results={results} now={now} />
          <Finished results={results} show={show} onShow={setShow} />
          <ByProject results={results} />
          <Review results={results} team={team} />
          <Learned results={results} team={team} />
          {!project && <TeamThreads team={team} />}
          <HowCounted results={results} />
          <p className="small muted">
            <strong>Work is counted. People are not.</strong> There is no table of people here, and
            no way to make one.
          </p>
        </>
      )}
    </section>
  );
}
