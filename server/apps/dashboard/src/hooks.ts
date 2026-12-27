// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Loading data, running a change, the current route, and what every screen knows about the person.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { messageOf } from './api.js';
import { rememberFocus } from './focus.js';
import { movedTo, parseRoute, type Route } from './routes.js';
import { serverName } from './shell.js';
import type { Me } from './types.js';

const onHash = (changed: () => void) => {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
};
/** The route in the address bar; changes when the hash does. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(onHash, () => window.location.hash);
  // An address from before 0.29 opens where its page is now, and the address bar says so.
  useEffect(() => {
    const now = movedTo(hash);
    if (now) window.location.replace(now);
  }, [hash]);
  return useMemo(() => parseRoute(hash), [hash]);
}
/** Go to a place in the app (`to.project(id)` and friends). */
export const go = (hash: string) => {
  window.location.hash = hash;
};
/** Change the address in place, as a filter does: Back leads to the page before, not the filter. */
export const replace = (hash: string) => {
  window.location.replace(hash);
};

export interface Loaded<T> {
  data: T | null;
  /** Why the last try failed, in words for the person. */
  error: string;
  loading: boolean;
  /** Ask again; what is on screen stays until the answer comes. */
  reload: () => Promise<void>;
  set: (data: T) => void;
}
/** Load something for a key. A new key starts empty; `reload` keeps what is shown meanwhile. */
export function useLoad<T>(load: () => Promise<T>, key: string): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string }>({
    key,
    data: null,
    error: '',
  });
  const [loading, setLoading] = useState(true);
  const latest = useRef(load);
  latest.current = load;
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    setLoading(true);
    try {
      const data = await latest.current();
      if (mine === turn.current) setState({ key, data, error: '' });
    } catch (error) {
      if (mine === turn.current)
        setState((old) => ({
          key,
          data: old.key === key ? old.data : null,
          error: messageOf(error),
        }));
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }, [key]);
  useEffect(() => {
    void reload();
    return () => {
      turn.current++;
    };
  }, [reload]);
  const set = useCallback((data: T) => setState({ key, data, error: '' }), [key]);
  const fresh = state.key === key;
  return {
    data: fresh ? state.data : null,
    error: fresh ? state.error : '',
    loading,
    reload,
    set,
  };
}
/**
 * Run one change at a time: `busy` while it runs, `error` when the server said no. A second call
 * while one runs is ignored, so controls need not be disabled meanwhile (a disabled control loses
 * the keyboard's focus). Mark them with `aria-disabled={busy}` instead.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const run = useCallback(async (work: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    const restoreFocus = rememberFocus();
    setBusy(true);
    setError('');
    try {
      await work();
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
      restoreFocus();
    }
  }, []);
  return { busy, error, run, clear: useCallback(() => setError(''), []) };
}
/** Call `work` every `ms` while the page is visible. */
export function useEvery(ms: number, work: () => void) {
  const latest = useRef(work);
  latest.current = work;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') latest.current();
    }, ms);
    return () => window.clearInterval(timer);
  }, [ms]);
}

/** Name the browser tab after what is on screen. */
export function useTitle(name?: string | null) {
  const server = serverName(useContext(AppContext)?.me);
  useEffect(() => {
    document.title = name ? `${name} · ${server}` : server;
  }, [name, server]);
}

export interface App {
  me: Me;
  /** Read the person and their workspaces again (after a team is made, left or deleted). */
  reloadMe: () => Promise<void>;
}
export const AppContext = createContext<App | null>(null);
export function useApp(): App {
  const app = useContext(AppContext);
  if (!app) throw new Error('The app context is missing.');
  return app;
}
