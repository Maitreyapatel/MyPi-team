// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  ApiError,
  errorMessage,
  messageOf,
  noteVersion,
  onServerUpdate,
  query,
  requestInit,
  SIGN_IN,
} from '../../apps/dashboard/src/api.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Replace fetch; returns the calls it got. */
function server(answer: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(answer());
  });
  return calls;
}
const headers = (init: RequestInit) => init.headers as Record<string, string>;
afterEach(() => vi.unstubAllGlobals());

describe('the dashboard API client', () => {
  it('reads with the session cookie for this site only, and no body', async () => {
    const calls = server(() => json(200, { ok: true }));
    await expect(api.get('me')).resolves.toEqual({ ok: true });
    expect(calls[0]!.url).toBe('/app/api/me');
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.credentials).toBe('same-origin');
    expect(calls[0]!.init.body).toBeUndefined();
    expect(headers(calls[0]!.init)['x-mypi-csrf']).toBeUndefined();
  });

  it('sends JSON and the CSRF header with every change', async () => {
    const calls = server(() => json(200, { ok: true }));
    await api.post('teams', { name: 'Lighthouse' });
    await api.del('devices/d1');
    await api.post('signout');
    for (const { init } of calls) {
      expect(init.credentials).toBe('same-origin');
      expect(headers(init)['content-type']).toBe('application/json');
      expect(headers(init)['x-mypi-csrf']).toBe('1');
    }
    expect(calls.map((c) => c.init.method)).toEqual(['POST', 'DELETE', 'POST']);
    expect(calls[0]!.init.body).toBe('{"name":"Lighthouse"}');
    // A change without fields still sends a JSON object.
    expect(calls[1]!.init.body).toBe('{}');
    expect(calls[2]!.init.body).toBe('{}');
  });

  it('shows the server’s own message for an error', async () => {
    server(() => json(409, { error: { message: 'A team needs an owner.' } }));
    const error = await api.del('teams/t1/members/me').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect(messageOf(error)).toBe('A team needs an owner.');
  });

  it('falls back to plain words when the answer has no message', async () => {
    server(() => new Response('<html>bad gateway</html>', { status: 502 }));
    await expect(api.get('me')).rejects.toThrow('The server had a problem. Try again in a moment.');
    expect(errorMessage(404, null)).toMatch(/not found/);
    expect(errorMessage(403, { error: {} })).toBe('You are not allowed to do this.');
    expect(errorMessage(429, { error: { message: '  ' } })).toMatch(/Too many requests/);
    expect(errorMessage(400, { error: { message: 42 } })).toBe('The request failed (400).');
    expect(messageOf('not an error')).toBe('Something went wrong. Try again.');
  });

  it('says so when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    const error = await api.get('me').catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(0);
    expect(messageOf(error)).toMatch(/Could not reach the server/);
  });

  it('sends the browser to sign in on 401, and shows no error meanwhile', async () => {
    server(() => json(401, { error: { message: 'Sign in again.' } }));
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    const settled = vi.fn();
    void api.get('me').then(settled, settled);
    await new Promise((done) => setTimeout(done, 20));
    expect(assign).toHaveBeenCalledExactlyOnceWith(SIGN_IN);
    expect(SIGN_IN).toBe('/signin?next=/app');
    // The call neither resolves nor rejects: the page is on its way out.
    expect(settled).not.toHaveBeenCalled();
  });

  it('builds query strings and leaves empty values out', () => {
    expect(query('search', { q: 'two words' })).toBe('search?q=two+words');
    expect(query('projects/p1/notes', { status: 'held', limit: 50, before: undefined })).toBe(
      'projects/p1/notes?status=held&limit=50',
    );
    expect(query('search', { q: '' })).toBe('search');
    expect(api.file('account/export')).toBe('/app/api/account/export');
  });

  it('keeps reads free of a body even if one is passed', () => {
    expect(requestInit('GET', { x: 1 }).body).toBeUndefined();
  });

  it('says when the server was updated while the page was open', () => {
    const seen: string[] = [];
    const stop = onServerUpdate((v) => seen.push(v));
    noteVersion('1.0.0'); // the version the page loaded with
    noteVersion('1.0.0');
    noteVersion(null);
    expect(seen).toEqual([]);
    noteVersion('1.1.0');
    expect(seen).toEqual(['1.1.0']);
    stop();
    noteVersion('1.2.0');
    expect(seen).toEqual(['1.1.0']);
  });
});
