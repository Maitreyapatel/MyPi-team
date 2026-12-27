// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// One run's result (0.29), in the order and words of the client's run page: its name and state, its
// goal, its figures, how sure the result is, the changes it kept and what it tried (0.30), its
// evidence (0.33), what it learned, its playbook, its report, and the comments here. Only what the
// result holds: nothing is made up.
import { Fragment, useEffect } from 'react';
import { Markdown } from '../../../vendor/mypi-client/apps/web/src/markdown.js';
import { TriedList } from '../../../vendor/mypi-client/apps/web/src/project/Tried.js';
import { runState, WordBadge } from '../../../vendor/mypi-client/apps/web/src/words.js';
import { api, part } from './api.js';
import { Comments } from './Comments.js';
import { evidenceView, type Part } from './evidence.js';
import {
  agentLabel,
  howMany,
  playbookSections,
  reportText,
  resultTiles,
  rows,
  VERDICT,
} from './format.js';
import { useLoad } from './hooks.js';
import { to } from './routes.js';
import { groupTried, runTried } from './tried/rows.js';
import type { ProjectDetail, RunPageView } from './types.js';
import { Ago, Waiting } from './ui.js';

/** A verdict's colour, as the client's badges have it. */
const tone = (verdict: string) =>
  verdict === 'confirmed' ? 'good' : verdict === 'worse' ? 'bad' : 'warn';
/** Evidence's word and a check's result, in the badges' colours. */
const EVIDENCE_TONE: Record<string, string> = {
  complete: 'good',
  partial: 'warn',
  none: '',
  passed: 'good',
  failed: 'bad',
  unknown: 'warn',
};
/** A line of plain text and code, every piece shown as text. */
function Line({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((piece, index) =>
        piece.code ? (
          <code key={index}>{piece.text}</code>
        ) : (
          <Fragment key={index}>{piece.text}</Fragment>
        ),
      )}
    </>
  );
}
/** Only an address on the web becomes a link. */
const webAddress = (url: string | null | undefined) =>
  url && /^https?:\/\//i.test(url) ? url : null;
/**
 * A run's evidence (0.33), drawn from the record's fields: its word, the code it covered, the
 * checks, a second opinion, what nobody checked, and the pull request its card was posted on.
 */
function RunEvidence({
  data,
  card,
}: {
  data: RunPageView['run']['data'];
  card: RunPageView['card'];
}) {
  if (!data.evidence) return null;
  const view = evidenceView(data.evidence, card?.pr ?? null);
  const url = webAddress(card?.url);
  return (
    <section className="run-section run-evidence" aria-labelledby="run-evidence">
      <h3 id="run-evidence">Evidence</h3>
      <p>
        <span className={`badge ${EVIDENCE_TONE[view.status]}`.trim()}>{view.status}</span>
        {view.reasons.map((line, index) => (
          <Fragment key={index}>
            {' '}
            <Line parts={line} />
          </Fragment>
        ))}
      </p>
      <p>
        <Line parts={view.covers} />
      </p>
      {view.checks.length > 0 && (
        <ul className="evidence-checks" aria-label="Checks">
          {view.checks.map((check, index) => (
            <li key={index}>
              <code>{check.command}</code>
              <span className="muted small">{check.kind}</span>
              <span className={`badge ${EVIDENCE_TONE[check.result]}`.trim()}>{check.result}</span>
            </li>
          ))}
        </ul>
      )}
      {view.opinion && <p>{view.opinion}</p>}
      {view.notChecked.length > 0 && (
        <>
          <h4>Not checked</h4>
          <ul className="evidence-gaps">
            {view.notChecked.map((line, index) => (
              <li key={index}>
                <Line parts={line} />
              </li>
            ))}
          </ul>
        </>
      )}
      {view.rules.length > 0 && (
        <>
          <h4>Team rules for these files</h4>
          <ol className="evidence-rules">
            {view.rules.map((rule) => (
              <li key={rule.n} value={rule.n}>
                {rule.first}
                {rule.author ? <span className="muted"> ({rule.author})</span> : null}{' '}
                <span className={`badge ${rule.had ? 'good' : 'warn'}`}>
                  {rule.had ? 'the agent had it' : 'the agent did not have it'}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      {card && (
        <p className="small">
          Its card is on{' '}
          {url ? (
            <a href={url} rel="noreferrer">
              pull request #{card.pr}
            </a>
          ) : (
            `pull request #${card.pr}`
          )}
          .
        </p>
      )}
    </section>
  );
}
interface Props {
  detail: ProjectDetail;
  uid: string;
  /** Tell the project page the result's name (for the tab's title); null when it closes. */
  onName: (name: string | null) => void;
}
export function RunPage({ detail, uid, onName }: Props) {
  const project = detail.project.id;
  const result = useLoad(
    () => api.get<RunPageView>(`projects/${part(project)}/runs/${part(uid)}`),
    `run:${project}:${uid}`,
  );
  const name = result.data?.run.data.name ?? null;
  useEffect(() => {
    onName(name);
    return () => onName(null);
  }, [name, onName]);
  const back = (
    <p className="small">
      <a href={to.projectWork(project, { kind: 'runs' })}>← Research runs in this project</a>
    </p>
  );
  if (!result.data)
    return (
      <>
        {back}
        <Waiting error={result.error} retry={() => void result.reload()} />
      </>
    );
  const { run, comments, card } = result.data;
  const data = run.data;
  const kept = rows(data.kept);
  const tried = howMany(data.experiments);
  // What it measured (0.30), grouped as on Knowledge; none from a computer before 0.30.
  const measured = runTried(project, run);
  const learned = rows(data.findings);
  const playbook = playbookSections(data.playbook);
  const tiles = resultTiles(data);
  return (
    <article className="run" aria-labelledby="run-name">
      {back}
      <header className="run-head">
        <h2 id="run-name">
          {data.name || 'A run'}{' '}
          {data.state && <WordBadge word={runState({ state: data.state })} />}
        </h2>
        {data.goal && <p className="goal">{data.goal}</p>}
        <p className="small muted run-facts">
          <span>{run.mine ? 'Your run' : `Run by ${run.author.name}`}</span>
          {agentLabel(data.agent) && <span className="badge via">{agentLabel(data.agent)}</span>}
          <span>
            finished <Ago at={data.finished ?? run.updated} />
          </span>
          {data.branch && (
            <span>
              branch <code>{data.branch}</code>
            </span>
          )}
        </p>
      </header>
      {tiles.length > 0 && (
        <dl className="stat-tiles">
          {tiles.map((tile) => (
            <div key={tile.label}>
              <dt>{tile.label}</dt>
              <dd>{tile.value}</dd>
              <dd className="detail">{tile.detail}</dd>
            </div>
          ))}
        </dl>
      )}
      {data.verdict && (
        <section className="run-section" aria-labelledby="run-sure">
          <h3 id="run-sure">How sure</h3>
          <p>
            <span className={`badge ${tone(data.verdict)}`}>
              {VERDICT[data.verdict] ?? data.verdict}
            </span>
          </p>
        </section>
      )}
      {(kept.length > 0 || measured.length > 0) && (
        <section className="run-section" aria-labelledby="run-kept">
          <h3 id="run-kept">Attempts</h3>
          {kept.length > 0 && (
            <>
              <p className="small muted">
                {tried !== null && tried >= kept.length
                  ? `${kept.length} of ${tried} kept:`
                  : `${kept.length} kept:`}
              </p>
              <ul>
                {kept.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </>
          )}
          {measured.length > 0 && (
            <>
              <p className="small muted">
                {measured.length === 1
                  ? 'Its one measured attempt:'
                  : `Its ${measured.length}${measured.length >= 40 ? ' newest' : ''} measured attempts, by cause:`}
              </p>
              <TriedList findings={groupTried(measured)} heading="h3" />
            </>
          )}
        </section>
      )}
      <RunEvidence data={data} card={card} />
      {learned.length > 0 && (
        <section className="run-section" aria-labelledby="run-learned">
          <h3 id="run-learned">
            What this run learned <span className="count">{learned.length}</span>
          </h3>
          <ul>
            {learned.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </section>
      )}
      {playbook.length > 0 && (
        <section className="run-section" aria-labelledby="run-playbook">
          <h3 id="run-playbook">Playbook</h3>
          {playbook.map((section) => (
            <div key={section.title}>
              <h4>{section.title}</h4>
              <ul>
                {section.items.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
      {data.report && (
        <section className="run-section" aria-labelledby="run-report">
          <h3 id="run-report">Report</h3>
          <div className="paper report">
            <Markdown text={reportText(data.report)} />
          </div>
        </section>
      )}
      <section className="run-section" aria-labelledby="run-comments">
        <h3 id="run-comments">Comments</h3>
        <Comments project={project} on={`run:${run.uid}`} initial={comments} />
      </section>
    </article>
  );
}
