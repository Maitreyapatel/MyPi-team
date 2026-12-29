// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The one place that talks to the server. Rules: the session cookie goes along only to this site,
// every change carries JSON and the x-mypi-csrf header, an error shows the server's own words, and
// a lost sign-in goes back to the sign-in page. The only thing kept in the browser is its own
// pairing key for remote use (IndexedDB, unreadable even by these pages: computer/keys.ts).
export const API = '/app/api/';
export const SIGN_IN = '/signin?next=/app';

/** A failed call, with words fit to show to the person. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
/** What to say when the server gave no message of its own. */
export function fallbackMessage(status: number): string {
  if (status === 403) return 'You are not allowed to do this.';
  if (status === 404) return 'This was not found. It may be gone, or you may not have access.';
  if (status === 429) return 'Too many requests. Wait a minute, then try again.';
  if (status >= 500) return 'The server had a problem. Try again in a moment.';
  return `The request failed (${status}).`;
}
/** The message inside an error answer (`{ error: { message } }`), or a plain fallback. */
export function errorMessage(status: number, body: unknown): string {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === 'string' && message.trim() ? message : fallbackMessage(status);
}
/** Something that is not there, or not any more: the server's words, to show in its place. */
export interface Gone {
  gone: string;
}
/** What a call reads, or `Gone` when the server has no such thing for this person (404). */
export const orGone = <T>(read: Promise<T>): Promise<T | Gone> =>
  read.catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return { gone: error.message };
    throw error;
  });
/** What to show for anything thrown by a call. */
export const messageOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';

const leave = (url: string) =>
  (globalThis as { location?: { assign(url: string): void } }).location?.assign(url);

/** Options for one call: reading sends no body and no extra headers; a change sends both. */
export function requestInit(method: string, body?: unknown): RequestInit {
  if (method === 'GET')
    return { method, credentials: 'same-origin', headers: { accept: 'application/json' } };
  return {
    method,
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-mypi-csrf': '1',
    },
    body: JSON.stringify(body ?? {}),
  };
}
/** The server version this page loaded with, and who wants to hear when it changes. */
let loadedWith: string | null = null;
const updated = new Set<(version: string) => void>();
/** Call `listener` once the server answers with another version than the page loaded with. */
export function onServerUpdate(listener: (version: string) => void) {
  updated.add(listener);
  return () => void updated.delete(listener);
}
/** Note the version a reply came from; a different one means the server was updated. */
export function noteVersion(version: string | null) {
  if (!version) return;
  if (loadedWith === null) loadedWith = version;
  else if (version !== loadedWith) for (const listener of updated) listener(version);
}
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API + path, requestInit(method, body));
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection, then try again.');
  }
  noteVersion(response.headers?.get?.('x-mypi-version') ?? null);
  if (response.status === 401) {
    // The sign-in ended. Go to the sign-in page; the caller keeps waiting meanwhile.
    leave(SIGN_IN);
    return new Promise<T>(() => {});
  }
  const parsed: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, errorMessage(response.status, parsed));
  return parsed as T;
}
/** Build a path with a query: `query('search', { q: 'pnpm' })`. Empty values are left out. */
export function query(path: string, values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== '') params.set(key, String(value));
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}
/** One path segment, safe to put in a path. */
export const part = encodeURIComponent;
export const api = {
  get: <T>(path: string) => call<T>('GET', path),
  post: <T = { ok: true }>(path: string, body?: unknown) => call<T>('POST', path, body),
  put: <T = { ok: true }>(path: string, body?: unknown) => call<T>('PUT', path, body),
  del: <T = { ok: true }>(path: string) => call<T>('DELETE', path),
  /** The address of a file download (a plain link with `download`). */
  file: (path: string) => API + path,
};
