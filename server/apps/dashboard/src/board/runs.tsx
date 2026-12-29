// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The runs behind a board (0.36, STEP4): those at work, with what was tried and a box to say something to them, and
// starting one on a computer of yours. The server knows no folder and starts nothing: a paired computer does, or the
// person copies the line for its terminal.
import { useCallback, useEffect, useState } from 'react';
import type { GoalPage } from '../../../../vendor/mypi-client/apps/web/src/board/model.js';
import {
  Bare,
  startBody,
  TellRun,
} from '../../../../vendor/mypi-client/apps/web/src/board/parts.js';
import type {
  GoalRunNow,
  RunCard,
} from '../../../../vendor/mypi-client/apps/web/src/board/model.js';
import { CopyLine } from '../../../../vendor/mypi-client/apps/web/src/ui/Copy.js';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import type { WorkRow } from '../../../../vendor/mypi-client/apps/web/src/work/list.js';
import { api, messageOf, part } from '../api.js';
import { useEvery, useLoad } from '../hooks.js';
import { useOpenable } from '../people/computers.js';
import { EVERY } from '../people/model.js';
import { hostFor, within } from '../sessions/fleet.js';
import { useTodayState } from '../today/load.js';
import type { ServerLive, ServerRuns } from '../work/rows.js';

/** The runs in your projects, read again now and then: those at work live in the server's memory. */
export function useRuns() {
  const runs = useLoad(() => api.get<ServerRuns>('runs'), 'work-runs');
  useEvery(EVERY, () => void runs.reload());
  return runs;
}
/** A run at work, as the client's parts of the board draw it. */
export const runNow = (run: ServerLive): GoalRunNow => ({
  uid: run.uid,
  by: run.mine ? 'You' : run.by,
  mine: run.mine,
  project: run.project,
  card: run.card as RunCard,
});
/** Say something to a teammate's run: a direction reaches its agents at once, where its owner allows it. */
export async function tellRun(run: GoalRunNow, text: string, direction: boolean): Promise<boolean> {
  try {
    await api.post(`projects/${part(run.project)}/comments`, {
      on: `run:${run.uid}`,
      text,
      ...(direction ? { direction } : {}),
    });
    toast(direction ? `Sent to ${run.by}'s run as a direction.` : `Sent to ${run.by}.`);
    return true;
  } catch (error) {
    toast(messageOf(error));
    return false;
  }
}
/** What can be done with a row of a list: a teammate's run at work takes a suggestion. */
export const suggest = (live: ServerLive[]) => {
  const runs = new Map(live.map((run) => [`team:${run.uid}`, run]));
  return (row: WorkRow) => {
    const run = runs.get(row.id);
    if (!run || run.mine) return null;
    const now = runNow(run);
    return <TellRun form run={now} onTell={(text, direction) => tellRun(now, text, direction)} />;
  };
};

/** One of your computers that has the goal's project, and can start a run on it from here. */
interface Place {
  link: string;
  name: string;
  /** It cannot isolate the goal's command, and a teammate wrote that. */
  bare: boolean;
}
/**
 * Start a run on it: on a computer that is online, paired with this browser, and has the project. With none, the line
 * for a terminal. `onDone`: something was started.
 */
export function StartRun({ goal, onDone }: { goal: GoalPage; onDone: () => void }) {
  const { views } = useTodayState();
  const open = useOpenable('goals/start');
  const [places, setPlaces] = useState<Place[]>([]);
  const [busy, setBusy] = useState('');
  // Only on a computer that cannot isolate a command of a teammate: whoever starts it there says yes to that.
  const [bare, setBare] = useState(false);
  const key = open.map(({ link }) => link).join();
  const viewOf = useCallback((link: string) => views.find((view) => view.id === link), [views]);
  useEffect(() => {
    let over = false;
    const has = async ({ link }: { link: string }) => {
      const view = viewOf(link);
      if (!view) return null;
      const page = await within(hostFor(view).call('goals/get', { id: goal.id })).catch(() => null);
      return page as { here?: boolean; bare?: boolean } | null;
    };
    void Promise.all(open.map(has)).then((said) => {
      if (over) return;
      setPlaces(
        open.flatMap(({ link, name }, i) =>
          said[i]?.here ? [{ link, name, bare: !!said[i].bare }] : [],
        ),
      );
    });
    return () => void (over = true);
  }, [key, goal.id]);
  if (!places.length)
    return <CopyLine command={`mypi board take ${goal.n} --run`} where="in the project's folder" />;
  const start = async ({ link, name, bare: asks }: Place) => {
    const view = viewOf(link);
    if (!view) return;
    setBusy(link);
    try {
      await within(hostFor(view).call('goals/start', startBody(goal, asks && bare)), 60_000);
      toast(`Your MyPi works on it on ${name}.`);
      onDone();
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy('');
    }
  };
  const take = goal.can.includes('take');
  const label = take ? 'Take it and start' : 'Start a run';
  return (
    <>
      {places
        .filter((place) => place.bare)
        .map(({ link, name }) => (
          <Bare key={link} computer={name} on={bare} busy={!!busy} onChange={setBare} />
        ))}
      <div className="board-buttons">
        {places.map((place, i) => (
          <button
            key={place.link}
            className={take && !i ? 'primary' : undefined}
            disabled={!!busy || (place.bare && !bare)}
            onClick={() => void start(place)}
          >
            {busy === place.link
              ? 'Starting…'
              : places.length > 1
                ? `${label} on ${place.name}`
                : label}
          </button>
        ))}
        {places.length === 1 && <span className="small muted">On {places[0]!.name}</span>}
      </div>
    </>
  );
}
