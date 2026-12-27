// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The computer page's host: every call is signed with this browser's paired key and relayed
// through the server to the memory, which checks it and answers. Feeds (the events, a session's
// transcript) and late answers come on one event stream for the whole page.
import { ApiError } from '../../../../vendor/mypi-client/apps/web/src/api.js';
import type { WebHost } from '../../../../vendor/mypi-client/apps/web/src/host.js';
import {
  newCallId,
  signText,
  STANDING_POLICIES,
  type LinkView,
  type PresenceFrame,
  type RemoteResult,
} from '../../../../vendor/mypi-protocol/src/remote.js';
import { browserKey } from './keys.js';

type Listener = (data: Record<string, unknown>) => void;
/** The page's one event stream: presence, feed batches, late results. */
export function openStream() {
  const source = new EventSource('/app/api/stream');
  const listeners = new Map<string, Set<Listener>>();
  let id = '';
  let ready: (value: string) => void = () => {};
  let current = new Promise<string>((resolve) => (ready = resolve));
  const on = (event: string, listener: Listener) => {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
      source.addEventListener(event, (message) => {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse((message as MessageEvent<string>).data) as Record<string, unknown>;
        } catch {
          return;
        }
        for (const l of listeners.get(event) ?? []) l(data);
      });
    }
    set.add(listener);
    return () => void set.delete(listener);
  };
  // Each (re)connection gets a new stream id; feeds tied to the old one are gone.
  on('hello', (data) => {
    id = String(data.stream);
    ready(id);
  });
  source.addEventListener('error', () => {
    if (!id) return;
    id = '';
    current = new Promise<string>((resolve) => (ready = resolve));
  });
  return { on, id: () => current, close: () => source.close() };
}
export type PageStream = ReturnType<typeof openStream>;

async function post<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`/app/api/${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-mypi-csrf': '1' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}
async function get<T>(path: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`/app/api/${path}`, { credentials: 'same-origin' });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}
/** Reads the page asks for often; identical ones in flight are sent once. */
const HOT = new Set([
  'status',
  'home',
  'research/list',
  'research/questions',
  'research/snapshot',
  'memory/list',
  'chat/get',
  'team/view',
  'sessions/list',
  'sessions/get',
]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The host for one memory's page, kept up to date by its presence frames. */
export function relayHost(
  view: LinkView,
  stream: PageStream,
  onPresence: (p: PresenceFrame) => void,
) {
  let presence: PresenceFrame = {
    link: view.id,
    online: view.online,
    nonce: view.nonce,
    clock: view.clock,
    mode: view.mode,
    version: view.version,
    ops: view.ops,
  };
  // The computer's clock minus ours, so a call's time is the computer's time.
  let offset = view.clock ? view.clock - Date.now() : 0;
  const waiters = new Set<() => void>();
  stream.on('presence', (data) => {
    if (data.link !== view.id) return;
    presence = data as unknown as PresenceFrame;
    if (presence.clock) offset = presence.clock - Date.now();
    for (const wake of [...waiters]) wake();
    onPresence(presence);
  });
  /** Wait (up to `ms`) until the memory is online, with a nonce other than `not`. */
  const online = async (ms: number, not?: string | null) => {
    const until = Date.now() + ms;
    while (!(presence.online && presence.nonce && presence.nonce !== not)) {
      if (Date.now() > until) return false;
      await new Promise<void>((resolve) => {
        const wake = () => {
          waiters.delete(wake);
          resolve();
        };
        waiters.add(wake);
        setTimeout(wake, 1000);
      });
    }
    return true;
  };
  const sign = async (op: string, args: unknown) => {
    const { pair, id } = await browserKey();
    const envelope = JSON.stringify({
      v: 1,
      link: view.id,
      nonce: presence.nonce ?? '',
      id: newCallId(),
      op,
      args,
      at: Date.now() + offset,
    });
    return { key: id, envelope, sig: await signText(pair.privateKey, envelope) };
  };
  const results = new Map<string, () => void>();
  stream.on('result', (data) => {
    if (data.link === view.id) results.get(String(data.call))?.();
  });
  /** Send one signed call; wait for its answer however it comes. */
  const send = async (signed: Awaited<ReturnType<typeof sign>>): Promise<RemoteResult> => {
    const sent = await post<{
      result?: RemoteResult;
      pending?: string;
      error?: { message: string };
    }>(`links/${view.id}/call`, signed);
    if (sent.body.result) return sent.body.result;
    if (!sent.body.pending)
      return {
        ok: false,
        error: {
          message: sent.body.error?.message ?? `The call failed (${sent.status}).`,
          code: sent.status === 409 ? 'OFFLINE' : 'ERROR',
        },
      };
    const call = sent.body.pending;
    // The answer is announced on the stream; ask now and then too, in case the stream dropped.
    for (let i = 0; i < 400; i++) {
      await new Promise<void>((resolve) => {
        results.set(call, resolve);
        setTimeout(resolve, 3000);
      });
      results.delete(call);
      const fetched = await get<{ result?: RemoteResult; pending?: string }>(
        `links/${view.id}/calls/${call}`,
      );
      if (fetched.body.result) return fetched.body.result;
      if (fetched.status === 404) break;
    }
    return { ok: false, error: { message: 'The computer did not answer.', code: 'OFFLINE' } };
  };
  const inFlight = new Map<string, Promise<unknown>>();
  const call = async (route: string, body: unknown) => {
    const run = async () => {
      if (!presence.online && !(await online(10_000)))
        throw new ApiError(
          `${view.computer} is offline.`,
          'Its memory and run details are on it. Synced notes and results are in the dashboard.',
        );
      let signed = await sign(route, body);
      let result = await send(signed);
      // Refused before it ran (a newer daemon there, or a clock far off): sign again and resend.
      if (!result.ok && result.error.code === 'STALE') {
        await online(10_000, JSON.parse(signed.envelope).nonce as string);
        signed = await sign(route, body);
        result = await send(signed);
      }
      // The connection dropped before the answer. The same envelope to the same daemon gets
      // its first answer (it remembers ids); a new daemon refuses it unrun.
      if (!result.ok && result.error.code === 'OFFLINE') {
        const was = JSON.parse(signed.envelope).nonce as string;
        if (await online(30_000)) {
          if (presence.nonce === was) result = await send(signed);
          else
            throw new ApiError(
              `${view.computer} restarted before it answered.`,
              'Check whether it happened, then try again.',
            );
        }
      }
      if (result.ok) return result.value;
      throw new ApiError(result.error.message, result.error.fix);
    };
    if (!HOT.has(route)) return run();
    const key = `${route} ${JSON.stringify(body)}`;
    const shared = inFlight.get(key) ?? run().finally(() => inFlight.delete(key));
    inFlight.set(key, shared);
    return shared;
  };
  /**
   * One signed feed on the page's stream. It subscribes again (with `args()` read afresh, so the
   * page resumes from what it has) when the feed ends, the stream reconnects, or the computer
   * comes back; after a refusal it waits longer each time.
   */
  const feed: NonNullable<WebHost['feed']> = (topic, args, onEvent, onState) => {
    let sub = '';
    let stopped = false;
    let busy = false;
    let wait = 1000;
    const subscribe = async () => {
      if (busy || stopped || sub || !presence.online) return;
      busy = true;
      try {
        const id = await stream.id();
        const signed = await sign('subscribe', { ...args(), topic });
        const res = await post<{ sub?: string }>(`links/${view.id}/subscriptions`, {
          stream: id,
          ...signed,
        });
        if (res.body.sub && !stopped) {
          sub = res.body.sub;
          onState(true);
        } else onState(false);
      } catch {
        onState(false);
      } finally {
        busy = false;
      }
    };
    const again = () => {
      const delay = wait;
      wait = Math.min(wait * 2, 30_000);
      void sleep(delay).then(subscribe);
    };
    const offs = [
      stream.on('feed', (data) => {
        if (data.sub !== sub) return;
        wait = 1000;
        for (const event of data.events as Record<string, unknown>[]) onEvent(event);
      }),
      stream.on('ended', (data) => {
        if (data.sub !== sub) return;
        sub = '';
        onState(false);
        again();
      }),
      stream.on('presence', (data) => {
        if (data.link !== view.id) return;
        if (!data.online) {
          sub = '';
          onState(false);
        } else if (!sub) void subscribe();
      }),
      // A new page stream (after a dropped or lagging connection): feeds start again on it.
      stream.on('hello', () => {
        sub = '';
        void subscribe();
      }),
      stream.on('behind', () => onState(false)),
    ];
    void subscribe();
    return () => {
      stopped = true;
      for (const off of offs) off();
      if (sub)
        void fetch(`/app/api/links/${view.id}/subscriptions/${sub}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'x-mypi-csrf': '1' },
        });
    };
  };
  const host: WebHost = {
    kind: 'remote',
    computer: view.computer,
    start: () => Promise.resolve(true),
    call,
    feed,
    events(since, onEvent, onState) {
      let last = since;
      return feed(
        'events',
        () => (last ? { since: last } : {}),
        (event) => {
          if (typeof event.seq === 'number') last = Math.max(last, event.seq);
          onEvent(event as never);
        },
        onState,
      );
    },
    can: (route) => presence.ops.includes(route),
    canSet: (setting) =>
      presence.mode === 'full' && !(STANDING_POLICIES as readonly string[]).includes(setting),
    storageKey: (name) => `mypi.${view.id}.${name}`,
  };
  return host;
}
