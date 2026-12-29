// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team's Evidence panel (0.33, STEP1 E10), on its Results page (a private workspace's first tab): for each repository of your projects
// that the team's GitHub connection covers, how long pull requests waited for a first approval,
// with an evidence card and without one, and before MyPi (the starting point). Counts of work,
// never of people: no name, no ranking. A median of fewer than five reads "Too few to say".
import { useId } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { cardsText, countsText, medianText } from './evidence.js';
import { useAction, useLoad } from './hooks.js';
import { to } from './routes.js';
import type {
  EvidenceMedian,
  RepoEvidence,
  TeamEvidence as Evidence,
  TeamWorkspace,
} from './types.js';
import { ErrorNote, Section, Waiting } from './ui.js';

const DAY = 86_400_000;
const date = (at: number, year = true) =>
  new Date(at).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(year ? { year: 'numeric' } : {}),
  });
/** "Nov 20 to Dec 20, 2026": the year once when both days are in it. */
const range = (from: number, to: number) =>
  `${date(from, new Date(from).getFullYear() !== new Date(to).getFullYear())} to ${date(to)}`;
const moment = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** One figure: what it is, the median or "Too few to say", and a line under it. */
function Tile({
  label,
  value,
  few,
  detail,
}: {
  label: string;
  value: string;
  few: boolean;
  detail: string;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={few ? 'few' : undefined}>{value}</dd>
      <dd className="detail">{detail}</dd>
    </div>
  );
}
const medianTile = (label: string, median: EvidenceMedian, approved: string) => (
  <Tile
    label={label}
    value={medianText(median)}
    few={median.hours === null}
    detail={
      median.hours === null
        ? 'A median needs 5 approved.'
        : `Median of ${median.count} ${approved}.`
    }
  />
);

function Repo({
  repo,
  days,
  owner,
  busy,
  onAgain,
}: {
  repo: RepoEvidence;
  days: number;
  owner: boolean;
  busy: boolean;
  onAgain: () => void;
}) {
  const id = useId();
  const { numbers: n, start } = repo;
  // The window starts later than 30 days ago when the repository began to count since.
  const since = repo.from > repo.to - days * DAY + 1000;
  const cards = cardsText(n);
  const before =
    start.state === 'done' && start.median ? (
      <Tile
        label="Before MyPi"
        value={medianText(start.median)}
        few={start.median.hours === null}
        detail={`${range(start.from!, start.to!)}: ${start.median.count} approved of ${start.opened ?? 0} opened.`}
      />
    ) : start.state === 'reading' ? (
      <Tile
        label="Before MyPi"
        value="Being read"
        few
        detail="MyPi reads the 30 days before connecting from GitHub, once."
      />
    ) : start.state === 'failed' ? (
      <Tile label="Before MyPi" value="Could not be read" few detail={start.failed ?? ''} />
    ) : (
      <Tile
        label="Before MyPi"
        value="Not read yet"
        few
        detail="It is read while a working GitHub connection covers it."
      />
    );
  return (
    <article className="evidence-repo" aria-labelledby={id}>
      <h3 id={id}>
        {repo.projects.join(', ') || repo.name}{' '}
        <span className="mono small muted">{repo.name}</span>
      </h3>
      <p>
        {since ? `Since ${date(repo.from)}, when MyPi began to count it` : `The last ${days} days`}:{' '}
        {countsText(n)}.{cards && ` ${cards}`}
      </p>
      <dl className="stat-tiles evidence-tiles">
        {medianTile('With a card', n.withCard, 'with a card')}
        {medianTile('Without a card', n.withoutCard, 'without a card')}
        {before}
      </dl>
      {owner && start.state === 'failed' && (
        <div className="evidence-again">
          {start.again === null ? (
            <button className="small" aria-disabled={busy} onClick={onAgain}>
              Read again
            </button>
          ) : (
            <p className="muted small">MyPi can read it again after {moment(start.again)}.</p>
          )}
        </div>
      )}
    </article>
  );
}

export function TeamEvidence({ team }: { team: TeamWorkspace }) {
  const base = `teams/${part(team.id)}/evidence`;
  const loaded = useLoad(() => api.get<Evidence>(base), `team-evidence:${team.id}`);
  const action = useAction();
  const data = loaded.data;
  // A server without a GitHub App, for a team never connected: there is nothing to show or do.
  if (data && !data.app && !data.connected) return null;
  const settings = <a href={to.team(team.slug, 'settings')}>Settings, GitHub</a>;
  const again = (repo: RepoEvidence) =>
    void action.run(async () => {
      await api.post(`${base}/again`, { repo: repo.repo });
      toast(`MyPi is reading ${repo.name} again from GitHub.`);
      await loaded.reload();
    });
  return (
    <Section title="Evidence">
      {!data ? (
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      ) : !data.connected ? (
        <p>
          Connect GitHub to see how long pull requests wait for a first approval, with an evidence
          card and without: {settings}.
        </p>
      ) : !data.repos.length ? (
        <p>None of your projects is a repository this GitHub connection covers yet: {settings}.</p>
      ) : (
        <>
          <p className="muted small">
            From GitHub. Hours run from when a pull request was opened, or marked ready, to its
            first approval. A card counts when it was posted before that approval. A median needs 5
            pull requests.
          </p>
          {data.repos.map((repo, index) => (
            <Repo
              key={`${repo.repo}:${index}`}
              repo={repo}
              days={data.days}
              owner={team.role === 'owner'}
              busy={action.busy}
              onAgain={() => again(repo)}
            />
          ))}
        </>
      )}
      <ErrorNote text={action.error} />
    </Section>
  );
}
