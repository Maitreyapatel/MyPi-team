// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A goal's page on the dashboard (0.36, STEP4, `#/board/<id>`): the client's own page (vendored board/Goal.tsx) with the
// server's data. A run starts only on a computer (runs.tsx), and only a computer says that a check passed.
import { useState, type ReactNode } from 'react';
import {
  pullAddress,
  type GoalAct,
  type GoalPage as Page,
  type NewGoal,
} from '../../../../vendor/mypi-client/apps/web/src/board/model.js';
import {
  Acts,
  Change,
  DoneWhen,
  Follow,
  GoalForm,
  GoalHead,
  Happened,
  Offered,
  Refused,
  RunLeft,
  runnable,
  running,
  Steps,
  TellRun,
  Tried,
  Ways,
} from '../../../../vendor/mypi-client/apps/web/src/board/parts.js';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, orGone, part } from '../api.js';
import { go, useAction, useEvery, useLoad, useTitle } from '../hooks.js';
import { YourComputer } from '../people/computers.js';
import { EVERY } from '../people/model.js';
import { to } from '../routes.js';
import { Waiting } from '../ui.js';
import { useLiveHref } from '../work/Work.js';
import { runNow, StartRun, tellRun, useRuns } from './runs.js';

export function GoalPage({ id }: { id: string }) {
  const path = `goals/${part(id)}`;
  const goal = useLoad(() => orGone(api.get<Page>(path)), `goal:${id}`);
  useEvery(EVERY, () => void goal.reload());
  const runs = useRuns();
  const liveHref = useLiveHref();
  const projects = useLoad(
    () =>
      api.get<{ projects: { id: string; remote: string }[] }>('projects').then((r) => r.projects),
    'goal-projects',
  );
  const { busy, error, run } = useAction();
  const [editing, setEditing] = useState(false);
  const { data } = goal;
  useTitle(data && 'text' in data ? data.text : 'Board');
  if (!data || 'gone' in data)
    return (
      <section className="board-page narrow">
        <p className="crumb small">
          <a href={to.board()}>Board</a>
        </p>
        {data ? (
          <p className="notice warn">{data.gone}</p>
        ) : (
          <Waiting error={goal.error} retry={() => void goal.reload()} />
        )}
      </section>
    );
  /** Whatever was done, the answer is the goal as it is now. One that moved on meanwhile is read again. */
  const act = async (what: GoalAct, more: object = {}, done?: string) => {
    const did = await run(async () =>
      goal.set(await api.post<Page>(`${path}/act`, { act: what, ...more })),
    );
    if (!did) await goal.reload();
    else if (done) toast(done);
    return did;
  };
  const live = runs.data?.live.find((one) => one.uid === data.run?.uid);
  const now = live && runNow(live);
  const result = runs.data?.runs.find((one) => one.uid === data.run?.uid);
  let left: ReactNode = null;
  if (live && now) left = <Tried run={now} goal={data} href={liveHref(live)} />;
  else if (result) left = <RunLeft href={to.run(result.project, result.uid)} />;
  else if (data.run?.ended) left = <RunLeft href={to.project(data.project, 'work')} />;
  const mine = data.owner === data.me;
  const mayRun =
    runnable(data) &&
    (data.can.includes('take') || (mine && data.column === 'work' && !running(data)));
  const remote = projects.data?.find((one) => one.id === data.project)?.remote;
  return (
    <section className="board-page narrow">
      <GoalHead goal={data} board={to.board()}>
        <Follow
          goal={data}
          busy={busy}
          onFollow={(on) =>
            void run(async () => {
              await api.put(`${path}/follow`, { on });
              await goal.reload();
            })
          }
        />
      </GoalHead>
      <Steps column={data.column} />
      <Refused why={error || goal.error} />
      <Offered goal={data} busy={busy} onAct={(what) => void act(what)} />
      <div className="board-two">
        <div className="board-stack">
          {editing ? (
            <GoalForm
              goal={data}
              places={[{ ...data.place, people: data.people }]}
              me={data.me}
              busy={busy}
              onSend={(_project, { text, why, check }: NewGoal) =>
                void act('edit', { text, why: why ?? null, check }, 'Changed.').then(
                  (done) => done && setEditing(false),
                )
              }
              onCancel={() => setEditing(false)}
            />
          ) : (
            <DoneWhen goal={data} busy={busy} onAct={(what, more) => void act(what, more)} />
          )}
          {!editing && (
            <Ways goal={data} busy={busy} onTake={() => void act('take', {}, 'It is yours now.')}>
              {mayRun && <StartRun goal={data} onDone={() => void goal.reload()} />}
            </Ways>
          )}
          {left}
          {now && !now.mine && (
            <TellRun run={now} onTell={(text, direction) => tellRun(now, text, direction)} />
          )}
          {now?.mine && (
            <p className="small muted">
              Whether teammates&apos; suggestions reach its agents is set on{' '}
              <YourComputer route="team/steer" hash={to.goal(id)} />.
            </p>
          )}
        </div>
        <div className="board-stack">
          <Happened goal={data} />
          <Change goal={data} pullHref={pullAddress(remote, data.pull?.number)} />
          {!editing && (
            <Acts
              goal={data}
              busy={busy}
              onAct={(what, more) => act(what, more)}
              onEdit={() => setEditing(true)}
              onDelete={() =>
                run(() => api.del(path)).then((gone) => {
                  if (!gone) return;
                  toast('Deleted.');
                  go(to.board());
                })
              }
            />
          )}
        </div>
      </div>
    </section>
  );
}
