// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Every computer this browser is paired with, reached through the hub: its sessions (Work) and
// its Today. Each call is signed like any call from its page; nothing about sessions is stored here
// or on the server. The dashboard keeps one stream and one host per computer while it is open.
import { useEffect, useState } from 'react';
import type { WebHost } from '../../../../vendor/mypi-client/apps/web/src/host.js';
import type { LinkView } from '../../../../vendor/mypi-protocol/src/remote.js';
import type { SessionView } from '../../../../vendor/mypi-protocol/src/sessions.js';
import { api } from '../api.js';
import { trusted } from '../computer/keys.js';
import { openStream, relayHost, type PageStream } from '../computer/relay.js';
import { computerPage } from '../routes.js';
import type { ComputerProject } from '../work/rows.js';

/**
 * What one computer says about its sessions. `unsorted`: asked for one project, a computer before
 * 0.29 sent every session without its project, so none can be shown as that project's.
 * `projects`: its projects as its `cloud/status` lists them, when it can say.
 */
export type FleetRow =
  | {
      view: LinkView;
      state: 'ok';
      live: SessionView[];
      recent: SessionView[];
      projects?: ComputerProject[];
    }
  | { view: LinkView; state: 'off' | 'offline' | 'unpaired' | 'old' | 'unsorted' }
  | { view: LinkView; state: 'error'; message: string };
/** A computer's sessions page, or one session on it. */
export const sessionHref = (link: string, session?: string) =>
  computerPage(link, `#/sessions${session ? `/${encodeURIComponent(session)}` : ''}`);
const ASK_MS = 10_000;
/** `work`, or a refusal once `ms` pass without an answer. */
export const within = <T>(work: Promise<T>, ms = ASK_MS) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('It did not answer in time.')), ms),
    ),
  ]);

let stream: PageStream | null = null;
const hosts = new Map<string, WebHost>();
const listeners = new Set<(link: string, online: boolean) => void>();
/** The page's one stream to the server: presence of each computer, and answers that took long. */
export function watchComputers(): PageStream {
  if (!stream) {
    stream = openStream();
    stream.on('presence', (data) => {
      for (const listener of listeners) listener(String(data.link), !!data.online);
    });
  }
  return stream;
}
/** Hear when a computer comes or goes (`watchComputers` opens the stream). */
export function onPresence(listener: (link: string, online: boolean) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** The host that calls one computer through the hub; one per computer for the page. */
export function hostFor(view: LinkView): WebHost {
  let host = hosts.get(view.id);
  if (!host) {
    host = relayHost(view, watchComputers(), () => {});
    hosts.set(view.id, host);
  }
  return host;
}
/** Whether this browser is paired with the computer (its key is the one the server knows). */
export const paired = async (view: LinkView) =>
  (await trusted(view.id).catch(() => undefined))?.computerKey === view.key;
/** Each computer's projects, asked at most every five minutes: they change only with a sync or merge. */
const projectLists = new Map<
  string,
  { at: number; list: Promise<ComputerProject[] | undefined> }
>();
/** A computer's projects as its `cloud/status` lists them; undefined when it cannot say. */
export function projectsOn(view: LinkView): Promise<ComputerProject[] | undefined> {
  if (!view.ops.includes('cloud/status')) return Promise.resolve(undefined);
  const known = projectLists.get(view.id);
  if (known && Date.now() - known.at < 300_000) return known.list;
  const list = within(
    hostFor(view).call('cloud/status', {}) as Promise<{ projects?: ComputerProject[] }>,
  ).then(
    (status) => status.projects,
    () => {
      projectLists.delete(view.id);
      return undefined;
    },
  );
  projectLists.set(view.id, { at: Date.now(), list });
  return list;
}

/**
 * Every computer and what it says about its sessions. `every` (ms) reads them again while the
 * page is visible; 0 reads once (and again when a computer comes or goes). `project` (a computer's
 * id for it) asks for that project's sessions alone; null waits until it is known. With `server`,
 * the project's id here, each computer is asked by the id it says it gives the project (0.29).
 */
export function useFleet(every = 20_000, project?: string | null, server?: string) {
  const [rows, setRows] = useState<FleetRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (project === null) return;
    let stopped = false;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const rowFor = async (view: LinkView): Promise<FleetRow> => {
      if (view.mode === 'off') return { view, state: 'off' };
      if (!(await paired(view))) return { view, state: 'unpaired' };
      if (!view.online) return { view, state: 'offline' };
      if (!view.ops.includes('sessions/list')) return { view, state: 'old' };
      try {
        const asked = projectsOn(view);
        // The id this computer says it gives the project; the one worked out here for an older one.
        const own = (server && (await asked)?.find((p) => p.id === server)?.scope) || project;
        const list = await within(
          hostFor(view).call('sessions/list', own ? { project: own } : {}) as Promise<{
            live: SessionView[];
            recent: SessionView[];
          }>,
        );
        const projects = await asked;
        if (!own)
          return {
            view,
            state: 'ok',
            live: list.live,
            recent: list.recent,
            ...(projects && { projects }),
          };
        // Each session says its project from 0.29; an older computer sends all of them, unsaid.
        const all = [...list.live, ...list.recent];
        if (all.length && all.every((s) => s.scope === undefined))
          return { view, state: 'unsorted' };
        const ours = (s: SessionView) => s.scope === own;
        return {
          view,
          state: 'ok',
          live: list.live.filter(ours),
          recent: list.recent.filter(ours),
          ...(projects && { projects }),
        };
      } catch (e) {
        return { view, state: 'error', message: (e as Error).message };
      }
    };
    const load = async () => {
      try {
        const { links } = await api.get<{ links: LinkView[] }>('links');
        const next = await Promise.all(links.map(rowFor));
        if (!stopped) {
          setRows(next);
          setError('');
        }
      } catch (e) {
        if (!stopped) setError((e as Error).message);
      }
    };
    // A computer came or went: read again in a moment (presence frames come in bursts).
    const off = onPresence(() => {
      clearTimeout(soon);
      soon = setTimeout(() => void load(), 1500);
    });
    void load();
    const timer = every
      ? setInterval(() => {
          if (document.visibilityState === 'visible') void load();
        }, every)
      : undefined;
    return () => {
      stopped = true;
      off();
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, [every, project, server]);
  return { rows, error };
}
