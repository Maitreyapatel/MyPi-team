// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team's measure of its threads (0.35, STEP3 A10), on its Results page: what was
// asked through people's MyPis and what came of it, in the five weeks before this one. Counts of
// work, never of people: the server leaves out whatever could show what one person did, says no exact
// number, and nothing of a week that goes on. A team of fewer than three has none.
import { api, part } from './api.js';
import { useLoad } from './hooks.js';
import { weekDay } from './rule-weeks.js';
import { groupsOf, nextNumbers, ofTenText, timeText } from './thread-weeks.js';
import type { TeamWorkspace, ThreadWeeks } from './types.js';
import { Section, Waiting } from './ui.js';

const FEW = 'Too few to say';
/** A number, or a dash that is read out as what it means. */
const Cell = ({ n }: { n: number | null }) => (
  <td>
    {n ?? (
      <>
        <span aria-hidden="true">–</span>
        <span className="sr-only">{FEW}</span>
      </>
    )}
  </td>
);
function Tile({ label, value, detail }: { label: string; value: string | null; detail: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={value === null ? 'few' : undefined}>{value ?? FEW}</dd>
      <dd className="detail">{detail}</dd>
    </div>
  );
}
/** `quiet`: nothing at all until there are numbers, for a page that is empty otherwise. */
export function TeamThreads({ team, quiet = false }: { team: TeamWorkspace; quiet?: boolean }) {
  const loaded = useLoad(
    () => api.get<ThreadWeeks>(`teams/${part(team.id)}/thread-weeks`),
    `team-threads:${team.id}`,
  );
  const { data } = loaded;
  if (data && !data.sums) return null;
  const groups = data ? groupsOf(data) : [];
  if (quiet && !groups.length) return null;
  return (
    <Section title="Questions and requests">
      <p className="muted small">
        What people asked each other through their MyPis, and what came of it, in the five weeks
        before this one. Counts of work, never of people.
      </p>
      {!data ? (
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      ) : !groups.length ? (
        <p>
          No numbers yet. The next can come on {nextNumbers(data.weeks)}, when this week is over, if
          several people asked and several were asked.
        </p>
      ) : (
        <>
          <dl className="stat-tiles evidence-tiles">
            <Tile
              label="Answered by a MyPi"
              value={ofTenText(data.ofTen)}
              detail="Of the questions asked, with no person interrupted. An answer taken back does not count."
            />
            <Tile
              label="Time to a pull request"
              value={timeText(data.hours)}
              detail="From the request, on average."
            />
          </dl>
          <div className="thread-weeks">
            <table>
              <caption className="sr-only">
                Questions and requests, week by week and all five together
              </caption>
              <thead>
                <tr>
                  <th scope="col">Week of</th>
                  {data.weeks.map((week) => (
                    <th key={week} scope="col">
                      {weekDay(week)}
                    </th>
                  ))}
                  <th scope="col">All five</th>
                </tr>
              </thead>
              {groups.map(({ name, rows }) => (
                <tbody key={name}>
                  <tr>
                    <th scope="colgroup" colSpan={data.weeks.length + 2}>
                      {name}
                    </th>
                  </tr>
                  {rows.map(({ label, sum }) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      {sum.weeks.map((n, i) => (
                        <Cell key={data.weeks[i]} n={n} />
                      ))}
                      <Cell n={sum.all} />
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <p className="muted small">
            A week’s numbers come once, when it is over. They are rounded, and a little off on
            purpose, so nobody’s own part can be worked out. A dash: too few, or too few people
            behind them.
          </p>
        </>
      )}
    </Section>
  );
}
