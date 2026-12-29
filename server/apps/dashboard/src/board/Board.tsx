// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The board on the dashboard (0.36, STEP4, `#/board`): the client's own page (vendored board/) with the server's data. What
// only a computer has is not here: a goal that an agent proposed waits on that computer's Today and its own board.
import { useState, type ReactNode } from 'react';
import {
  loose,
  type BoardView,
  type HeadsUp,
  type NewGoal,
} from '../../../../vendor/mypi-client/apps/web/src/board/model.js';
import {
  BoardFoot,
  BoardHead,
  Columns,
  GoalForm,
  HeadsUps,
  Older,
} from '../../../../vendor/mypi-client/apps/web/src/board/parts.js';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { agentsIn, filterRows } from '../../../../vendor/mypi-client/apps/web/src/work/list.js';
import {
  filtered,
  WorkFilters,
  WorkRows,
  type WorkChoice,
} from '../../../../vendor/mypi-client/apps/web/src/work/parts.js';
import { cleanLines } from '../../../../vendor/mypi-protocol/src/agent.js';
import { api, part } from '../api.js';
import { go, useAction, useApp, useEvery, useLoad, useTitle } from '../hooks.js';
import { arrived, EVERY, sendId } from '../people/model.js';
import { to } from '../routes.js';
import type { PersonView, ThreadPage } from '../types.js';
import { ErrorNote, Waiting } from '../ui.js';
import { useLiveHref } from '../work/Work.js';
import { serverRows } from '../work/rows.js';
import { suggest, useRuns } from './runs.js';

function NoBoard({ children }: { children: ReactNode }) {
  return (
    <section className="board-page narrow">
      <h1>Board</h1>
      <div className="empty">{children}</div>
    </section>
  );
}
/** Why there is no board for this person, and how to begin; null when there is one. */
function useWhyNone(board: BoardView | null): ReactNode {
  const { me } = useApp();
  if (!me.teams.some((team) => !team.personal))
    return (
      <>
        <p>A board is for a team: what is worked on, by whom, and what you may take.</p>
        <p>
          <a href={to.teams()}>Teams</a> says how to start or join one.
        </p>
      </>
    );
  if (board && !board.places.length)
    return (
      <>
        <p>Nothing is shared with your team yet, and a goal belongs to a project.</p>
        <p>
          Share the first one: <code>mypi team share</code> in its repository.
        </p>
      </>
    );
  return null;
}
function useBoard(all = false) {
  const board = useLoad(
    () => api.get<BoardView>(all ? 'board?all=1' : 'board'),
    all ? 'board-all' : 'board',
  );
  useEvery(EVERY, () => void board.reload());
  return board;
}
/** Ask the teammate whose agent changes the same file: a thread in the team that has the project. */
async function askUp(up: HeadsUp, question: string) {
  const [person, { projects }] = await Promise.all([
    api.get<PersonView>(`people/${part(up.user)}`),
    api.get<{ projects: { id: string; remote: string }[] }>('projects'),
  ]);
  const project = projects.find((one) => one.id === up.project)?.remote;
  const team =
    person.teams.find((one) => one.projects.some(({ key }) => key === project)) ?? person.teams[0];
  if (!team) throw new Error(`You and ${up.name} are in no team together now.`);
  const body = {
    to: up.user,
    kind: 'ask',
    text: cleanLines(question),
    ...(project ? { project } : {}),
  };
  const place = `up:${up.user}:${up.path}`;
  const { id } = await api.post<ThreadPage>(`teams/${part(team.team.id)}/threads`, {
    id: sendId('th', place, body),
    ...body,
  });
  arrived(place);
  go(to.thread(id));
}

export function BoardPage({ show }: { show?: 'older' | 'results' | undefined }) {
  if (show === 'results') return <ResultsPage />;
  if (show === 'older') return <OlderPage />;
  return <Goals />;
}
function Goals() {
  useTitle('Board');
  const board = useBoard();
  const runs = useRuns();
  const liveHref = useLiveHref();
  const [open, setOpen] = useState(false);
  const action = useAction();
  const none = useWhyNone(board.data);
  if (none) return <NoBoard>{none}</NoBoard>;
  if (!board.data) return <Waiting error={board.error} retry={() => void board.reload()} />;
  const { cards, places, me, headsUp } = board.data;
  const live = runs.data ? serverRows({ live: runs.data.live, runs: [] }, 'team', liveHref) : [];
  const rest = loose(live, cards);
  const add = async (project: string, goal: NewGoal) => {
    const added = await action.run(async () => {
      await api.post(`projects/${part(project)}/goals`, {
        id: sendId('g', 'board', { project, ...goal }),
        ...goal,
      });
      arrived('board');
      await board.reload();
    });
    if (!added) return;
    toast('It is on the board.');
    setOpen(false);
  };
  return (
    <section className="board-page">
      <BoardHead
        board={board.data}
        runs={rest.length}
        onNew={open ? undefined : () => setOpen(true)}
      />
      <ErrorNote text={board.error} />
      {open && (
        <GoalForm
          places={places}
          me={me}
          busy={action.busy}
          error={action.error}
          onSend={(project, goal) => void add(project, goal)}
          onCancel={() => {
            action.clear();
            setOpen(false);
          }}
        />
      )}
      <HeadsUps ups={headsUp} onAsk={askUp} />
      <Columns board={board.data} runs={rest} hrefOf={to.goal} runsHref={to.board('results')} />
      <BoardFoot older={to.board('older')} results={to.board('results')} />
    </section>
  );
}
const Crumb = ({ children }: { children: ReactNode }) => (
  <p className="crumb small muted">
    <a href={to.board()}>Board</a> › {children}
  </p>
);
function OlderPage() {
  useTitle('Set aside, and done before');
  const board = useBoard(true);
  const none = useWhyNone(board.data);
  if (none) return <NoBoard>{none}</NoBoard>;
  if (!board.data) return <Waiting error={board.error} retry={() => void board.reload()} />;
  return (
    <section className="board-page narrow">
      <Crumb>Not on it</Crumb>
      <header className="board-head">
        <div>
          <h1>Set aside, and done before</h1>
          <p className="muted">Open one to bring it back.</p>
        </div>
      </header>
      <ErrorNote text={board.error} />
      <Older board={board.data} hrefOf={to.goal} />
    </section>
  );
}
/** The runs in your teams' projects, as Work had them until 0.36: those at work with no goal, and the results. */
function ResultsPage() {
  useTitle('Results from before');
  const [choice, setChoice] = useState<WorkChoice>({});
  const board = useBoard();
  const runs = useRuns();
  const liveHref = useLiveHref();
  const none = useWhyNone(null);
  if (none) return <NoBoard>{none}</NoBoard>;
  if (!runs.data) return <Waiting error={runs.error} retry={() => void runs.reload()} />;
  const known = new Set(board.data?.cards.map((card) => card.run?.uid));
  const live = runs.data.live.filter((run) => !known.has(run.uid));
  const all = serverRows({ runs: runs.data.runs, live }, 'team', liveHref);
  const rows = filterRows(all, choice);
  return (
    <section className="board-page narrow">
      <Crumb>Results</Crumb>
      <header className="board-head">
        <div>
          <h1>Results from before</h1>
          <p className="muted">
            What your team&apos;s runs came to in the last 30 days, also those that no goal on the
            board stands for.
          </p>
        </div>
      </header>
      <ErrorNote text={runs.error} />
      {(all.length > 0 || filtered(choice)) && (
        <WorkFilters choice={choice} onChange={setChoice} agents={agentsIn(all)} />
      )}
      {rows.length > 0 ? (
        <WorkRows rows={rows} more={suggest(live)} />
      ) : (
        <p className="muted">
          {filtered(choice)
            ? 'Nothing matches these filters.'
            : 'Nobody on your team has a run going or a shared result yet.'}
        </p>
      )}
      <p className="small muted">Older results are under Work on the page of their project.</p>
    </section>
  );
}
