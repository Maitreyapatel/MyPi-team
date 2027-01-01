// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Today's data on the dashboard: the server's (GET today) and each online computer's, merged
// (merge.ts). Read when the dashboard opens, when Today opens, when a computer comes or goes, and
// after an action. The shell counts what waits and what runs from it too.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { TodayFeed } from '../../../../vendor/mypi-client/packages/shared/src/types.js';
import type { LinkView } from '../../../../vendor/mypi-protocol/src/remote.js';
import type { SessionView } from '../../../../vendor/mypi-protocol/src/sessions.js';
import type { Activity } from '../../../../packages/platform/src/today.js';
import { api, messageOf, query } from '../api.js';
import { hostFor, onPresence, paired, watchComputers, within } from '../sessions/fleet.js';
import { computerName } from '../shell.js';
import { mergeToday, type ComputerToday, type MergedToday } from './merge.js';
import { pairsFor, startsOn, type GoalPlace } from './start.js';

/** What `GET today` answers: Today as a computer says it, and what changed in your projects. */
type CloudToday = TodayFeed & { recent: Activity[] };
const VISIT = 'mypi.today.lastVisit';
/** When the person last left Today (a day ago the first time). */
export function lastVisit() {
  try {
    return Number(localStorage.getItem(VISIT)) || Date.now() - 86_400_000;
  } catch {
    return Date.now() - 86_400_000;
  }
}
/** The person leaves Today now: "since" counts from here next time. */
export function leftToday() {
  try {
    localStorage.setItem(VISIT, String(Date.now()));
  } catch {
    /* a private window forgets */
  }
}
export interface TodayState {
  /** The merged list; null until the first read. */
  merged: MergedToday | null;
  /** What changed in the person's projects since then. */
  recent: CloudToday['recent'];
  /** The person's computers, with whether each is online. */
  views: LinkView[];
  /**
   * Where Get started's goal step leads (0.32): the first online computer that answered and lets
   * this browser start a run (its first-run page), else one it could once paired, else null.
   */
  startOn: GoalPlace | null;
  error: string;
  /** When it was last read (0 before). */
  at: number;
  reload: () => Promise<void>;
  /** Take an item off at once while its action runs; `back` puts it back (it failed). */
  hide: (id: string, back?: boolean) => void;
}
/** Ask one computer for its Today, or its sessions when it is older; null when it cannot answer. */
async function ask(
  view: LinkView,
  since: number,
  mine: boolean,
): Promise<ComputerToday | { silent: string } | null> {
  if (view.mode === 'off' || !view.online || !mine) return null;
  const host = hostFor(view);
  const name = computerName(view);
  const can = (route: string) => host.can(route);
  try {
    if (host.can('today'))
      return {
        link: view.id,
        name,
        today: (await within(host.call('today', { since }))) as TodayFeed,
        can,
      };
    // A computer before 0.28: what its sessions say.
    if (host.can('sessions/list')) {
      const list = (await within(host.call('sessions/list', {}))) as { live: SessionView[] };
      return { link: view.id, name, today: null, sessions: list.live, can };
    }
    return null;
  } catch {
    return { silent: name };
  }
}
/** `defaultLink`: your default computer (0.39), where Get started opens first. */
export function useToday(me: string, defaultLink: string | null = null): TodayState {
  const [state, setState] = useState<Omit<TodayState, 'reload' | 'hide'>>({
    merged: null,
    recent: [],
    views: [],
    startOn: null,
    error: '',
    at: 0,
  });
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const online = useRef(new Map<string, boolean>());
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    const since = lastVisit();
    try {
      const [cloud, views] = await Promise.all([
        api.get<CloudToday>(query('today', { since })),
        api
          .get<{ links: LinkView[] }>('links')
          .then((r) => r.links)
          .catch(() => [] as LinkView[]),
      ]);
      const pairs = await Promise.all(views.map(paired));
      // Hear a paired computer come or go, online or not.
      if (pairs.some(Boolean)) watchComputers();
      const answers = await Promise.all(views.map((view, i) => ask(view, since, !!pairs[i])));
      const computers = answers.filter((a): a is ComputerToday => !!a && 'link' in a);
      const silent = answers.flatMap((a) => (a && 'silent' in a ? [a.silent] : []));
      const merged = mergeToday(cloud, computers, { me, computers: views.length, silent });
      if (mine !== turn.current) return;
      online.current = new Map(views.map((v) => [v.id, v.online]));
      // Done is done once no list has the item any more.
      setHidden((was) => new Set([...was].filter((id) => merged.from.has(id))));
      setState({
        merged,
        recent: cloud.recent,
        views,
        startOn: startsOn(computers, defaultLink) ?? pairsFor(views, pairs),
        error: '',
        at: Date.now(),
      });
    } catch (error) {
      if (mine === turn.current) setState((was) => ({ ...was, error: messageOf(error) }));
    }
  }, [me, defaultLink]);
  useEffect(() => {
    void reload();
    let soon: ReturnType<typeof setTimeout> | undefined;
    // A computer came or went: read again in a moment (presence frames come in bursts).
    const off = onPresence((link, now) => {
      if (online.current.get(link) === now) return;
      clearTimeout(soon);
      soon = setTimeout(() => void reload(), 1500);
    });
    return () => {
      off();
      clearTimeout(soon);
    };
  }, [reload]);
  const hide = useCallback(
    (id: string, back = false) =>
      setHidden((was) => {
        const next = new Set(was);
        if (back) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );
  const merged = state.merged && {
    ...state.merged,
    feed: {
      ...state.merged.feed,
      needs: state.merged.feed.needs.filter((item) => !hidden.has(item.id)),
    },
  };
  return { ...state, merged, reload, hide };
}
export const TodayContext = createContext<TodayState | null>(null);
/** Today's data, shared by the shell and the page. */
export function useTodayState(): TodayState {
  const today = useContext(TodayContext);
  if (!today) throw new Error('Today is missing.');
  return today;
}
