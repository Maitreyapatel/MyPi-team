// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Today on MyPi Cloud: what needs you, what is running and what happened since you left, from the
// server and every online computer at once (today/merge.ts). The client's own parts draw it, as on
// each computer's page. There is no box to start something here: that needs a computer (S9). Get
// started's goal step opens a computer's first-run page instead, or pairs first (today/start.ts).
import { useEffect, useRef } from 'react';
import type {
  TodayAction,
  TodayItem,
} from '../../../vendor/mypi-client/packages/shared/src/types.js';
import {
  GetStartedCard,
  startShown,
} from '../../../vendor/mypi-client/apps/web/src/today/GetStarted.js';
import {
  NeedsYou,
  RunningNow,
  SinceYesterday,
} from '../../../vendor/mypi-client/apps/web/src/today/parts.js';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { ABOUT } from '../../../packages/platform/src/about.js';
import { api, messageOf } from './api.js';
import { activityText, groupActivity } from './format.js';
import { useApp, useEvery, useLoad, useTitle } from './hooks.js';
import { LastWeek } from './results/LastWeek.js';
import { to } from './routes.js';
import { hostFor } from './sessions/fleet.js';
import { leftToday, useTodayState, type TodayState } from './today/load.js';
import { cloudStart } from './today/start.js';
import { Ago, Waiting } from './ui.js';
import type { Setup } from './types.js';

/** Do an item's action where it belongs: on its computer, or on the server. */
export async function act(today: TodayState, item: TodayItem, action: TodayAction) {
  const link = today.merged?.from.get(item.id) ?? null;
  const view = link ? today.views.find((v) => v.id === link) : undefined;
  today.hide(item.id);
  try {
    if (link) {
      if (!view) throw new Error('That computer is no longer in your list. Read Today again.');
      const host = hostFor(view);
      const reply = (await host.call(action.route, action.body)) as { batch?: string } | null;
      const batch = reply?.batch;
      toast(
        action.done ?? 'Done.',
        batch && host.can('memory/undo')
          ? {
              label: 'Undo',
              run: () =>
                void host.call('memory/undo', { batch }).then(
                  () => toast('Undone.'),
                  (error: Error) => toast(error.message),
                ),
            }
          : undefined,
      );
    } else {
      // A goal is followed, or not any more, by a PUT, as its page does it (0.36).
      const send = /^goals\/[^/]+\/follow$/.test(action.route) ? api.put : api.post;
      await send(action.route, action.body);
      toast(action.done ?? 'Done.');
    }
    void today.reload();
  } catch (error) {
    today.hide(item.id, true);
    toast(messageOf(error));
  }
}
/** What changed in your projects since then, as the server's activity log says. */
function Changes({ today }: { today: TodayState }) {
  if (!today.recent.length) return null;
  return (
    <div className="today-changes">
      <h3>In your projects</h3>
      <ul className="rows">
        {groupActivity(today.recent)
          .slice(0, 8)
          .map((row, i) => (
            <li key={i} className="row">
              <span className="row-main">
                <span>
                  {row.actor ?? 'Someone'} {activityText(row.action, row.times)}
                </span>
              </span>
              <span className="row-side small muted">
                <a className="quiet" href={to.project(row.project)}>
                  {row.projectName}
                </a>
                · <Ago at={row.at} />
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
export function Today() {
  const { me } = useApp();
  useTitle('Today');
  const today = useTodayState();
  const setup = useLoad(() => api.get<Setup>('setup'), 'setup');
  const { reload } = today;
  // Fresh when it opens (unless the shell just read it), and again now and then while open.
  const read = useRef(today.at);
  useEffect(() => {
    if (Date.now() - read.current > 10_000) void reload();
    return leftToday;
  }, [reload]);
  useEvery(60_000, () => void reload());
  const feed = today.merged?.feed;
  if (!feed) return <Waiting error={today.error} retry={() => void reload()} />;
  const waiting = feed.needs.length;
  // The goal step opens the first-run page of a computer that lets this browser start a run, or
  // asks to pair with one that would.
  const teams = me.teams.filter((team) => !team.personal);
  const start =
    setup.data &&
    cloudStart(
      me.server,
      setup.data,
      today.startOn,
      teams.length > 0,
      teams.some((team) => team.role !== 'member'),
    );
  // Each computer's actions are already only those it offers this browser.
  const needs = (
    <NeedsYou
      items={feed.needs}
      can={() => true}
      act={(item, action) => act(today, item, action)}
    />
  );
  return (
    <section className="today">
      <header className="today-head">
        <h1>Today</h1>
        <p className="muted">
          {new Date().toLocaleDateString(undefined, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}{' '}
          ·{' '}
          {waiting
            ? `${waiting} thing${waiting === 1 ? ' needs' : 's need'} you`
            : 'nothing needs you'}
        </p>
        {feed.offline?.length ? (
          <p className="small muted">
            {feed.offline.length === 1
              ? `${feed.offline[0]} is`
              : `${feed.offline.length} computers are`}{' '}
            offline. What only they know shows when they are back.
          </p>
        ) : null}
      </header>
      {/* What waits for the person comes before what they might do one day (0.35.1). */}
      {waiting > 0 && needs}
      {startShown(start) && (
        <GetStartedCard
          start={start}
          docHref={(doc) => `/docs/${doc}`}
          onHide={() =>
            void api.post<Setup>('setup', { hidden: true }).then(
              (next) => setup.set(next),
              (error: Error) => toast(error.message),
            )
          }
          intro={
            setup.data?.done.includes('install') ? null : <p className="muted">{ABOUT.lead}</p>
          }
          footer={
            <p className="small muted">
              {me.server.mode === 'cloud'
                ? "What is sent: each project's name and address, project notes, run results, notes about you and session summaries. Notes about you and summaries stay in your private workspace, never a team. Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it."
                : "What is sent: project notes, run results and their progress, and each project's name and git address."}{' '}
              The people who run this server can read what is sent. Your code and your conversations
              stay on your computer. <a href="/privacy">Read the privacy notes</a>
            </p>
          }
        />
      )}
      {waiting === 0 && needs}
      <LastWeek />
      {feed.running.length ? (
        <RunningNow running={feed.running} />
      ) : (
        <section className="today-part" aria-labelledby="today-running">
          <h2 id="today-running">Running now</h2>
          <p className="muted">Nothing is running on your computers or in your projects.</p>
        </section>
      )}
      <SinceYesterday since={feed.since} summary={me.server.remote !== false}>
        <Changes today={today} />
      </SinceYesterday>
    </section>
  );
}
