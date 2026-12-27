// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer } from '@mypi/platform';
import { CONTACT, PEOPLE, PLACES } from '../../packages/platform/src/contacts.js';
import { SWEEP_MS } from '../../packages/platform/src/github-sweep.js';
import { restoreFrom } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import {
  app,
  cloudServer,
  newOperator,
  signUp,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// Reach out (0.35.1): anyone may write to the people who run the server, without a sign-in. So the first
// tests are of what somebody could do with that. Ann runs the server.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let logs: string[];
const DAY = 86_400_000;
beforeEach(async () => {
  dir = await tempDir();
  logs = [];
  server = await cloudServer(dir.path, { ipHeader: 'x-from' });
  ann = await newOperator(server, 'Ann');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await server.close().catch(() => {});
  await dir.cleanup();
});
const REQUEST = {
  name: 'Chen',
  email: 'chen@acme.example',
  company: 'Acme',
  people: '50',
  place: 'own',
  message: 'We have our own machines.\nCan MyPi run there?',
};
const write = (fields: Record<string, string> = {}, ip = '192.0.2.1') =>
  postForm(`${server.base}/contact`, { ...REQUEST, ...fields }, '', { 'x-from': ip });
interface Request {
  id: string;
  name: string;
  email: string;
  company: string;
  people: string;
  place: string;
  message: string;
  created: number;
  answered: number | null;
}
const list = async (who = ann) =>
  (await app<{ contacts: Request[] }>(server.base, who.cookie, 'GET', 'admin/contacts')).body
    .contacts;
const kept = () => Number(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM contacts').get()!.n);

describe('what a stranger can do with Reach out', () => {
  it('nothing they write runs, hides, or leaves its place', async () => {
    const HTML = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
    // Refused for its people, with everything typed shown again: as text.
    const again = await write({
      name: HTML.slice(0, 59),
      company: HTML,
      message: HTML,
      people: '',
    });
    expect(again.status).toBe(400);
    const page = await again.text();
    expect(page).not.toContain('<script');
    expect(page).not.toContain('<img');
    expect(page).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(again.headers.get('content-security-policy')).toContain("default-src 'none'");
    // Characters nobody sees, a second line where one belongs, and what is no address: refused.
    for (const fields of [
      { name: 'Chen\u202egnirts' },
      { name: 'Ch\u200ben' },
      { company: 'Acme\u2066x' },
      { company: 'Acme\nBcc: everyone@example.com' },
      { email: 'chen@acme.example\r\nBcc: everyone@example.com' },
      { email: 'chen@acme.example, dara@example.com' },
      { email: 'not an address' },
      { name: '' },
      { name: 'x'.repeat(61) },
      { company: '' },
      { company: 'x'.repeat(101) },
      { email: `${'x'.repeat(200)}@example.com` },
      { people: '7' },
      { people: 'constructor' },
      { place: 'mars' },
      { place: '__proto__' },
      { message: 'x'.repeat(CONTACT.message + 1) },
    ] as Record<string, string>[]) {
      server.ctx.hits.clear();
      expect((await write(fields)).status, JSON.stringify(fields).slice(0, 60)).toBe(400);
    }
    expect(kept()).toBe(0);
    // In a message they are taken out, since a person may paste one without knowing.
    server.ctx.hits.clear();
    expect((await write({ message: 'One\u202e\u200b\r\ntwo\u0007\rthree' })).status).toBe(303);
    expect((await list())[0]!.message).toBe('One\ntwo\nthree');
  });

  it('a program that fills in every field gets the same answer, and nothing is kept', async () => {
    const res = await write({ website: 'https://example.com' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/contact?sent=1');
    expect(kept()).toBe(0);
    // No person can see that field, or get to it by the keyboard.
    const page = await fetch(`${server.base}/contact`).then((r) => r.text());
    expect(page).toMatch(
      /<div class="trap" aria-hidden="true">.*<input id="website" name="website" tabindex="-1" autocomplete="off">/,
    );
  });

  it('there is an end to it, for one network and for a day', async () => {
    for (let i = 0; i < CONTACT.perNetwork; i++) expect((await write()).status).toBe(303);
    const more = await write();
    expect(more.status).toBe(429);
    const page = await more.text();
    expect(page).toContain('You have written a few times today. Try again tomorrow.');
    // What they wrote is still there, to keep it somewhere.
    expect(page).toContain('Can MyPi run there?');
    // Another network is another writer, until the day's end for all.
    const insert = server.ctx.db.prepare(
      `INSERT INTO contacts(id, name, email, company, people, place, created)
       VALUES (?, 'x', 'x@example.com', 'x', '10', 'cloud', ?)`,
    );
    for (let i = kept(); i < CONTACT.perDay - 1; i++) insert.run(`c_${i}`, Date.now());
    expect((await write({}, '192.0.2.2')).status).toBe(303);
    const full = await write({}, '192.0.2.3');
    expect(full.status).toBe(429);
    expect(await full.text()).toContain('Many people wrote today. Try again tomorrow.');
    expect(kept()).toBe(CONTACT.perDay);
    // Whoever has an account signs in as always.
    const signin = await postForm(
      `${server.base}/signin`,
      { email: ann.email, password: 'correct horse battery' },
      '',
      { 'x-from': '192.0.2.1' },
    );
    expect(signin.status).toBe(303);
  });

  it('it cannot be sent from another site', async () => {
    const res = await fetch(`${server.base}/contact`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(REQUEST).toString(),
    });
    expect(res.status).toBe(403);
    expect(kept()).toBe(0);
  });

  it('too much at once gets a page, not a program’s answer', async () => {
    const res = await write({ message: 'x'.repeat(70_000) }).catch(() => null);
    // The connection may close under the upload.
    if (res) {
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toContain('text/html');
    }
    expect(kept()).toBe(0);
  });
});

describe('Reach out', () => {
  it('asks little, says what is kept, and thanks without promising a time', async () => {
    const page = await fetch(`${server.base}/contact`).then((r) => r.text());
    for (const words of [...Object.values(PEOPLE), ...Object.values(PLACES)])
      expect(page).toContain(words);
    expect(page).toContain('maxlength="500"');
    expect(page).toContain('href="/privacy"');
    const sent = await write();
    expect(sent.status).toBe(303);
    const thanks = await fetch(`${server.base}/contact?sent=1`).then((r) => r.text());
    expect(thanks).toContain('<h1>Thank you</h1>');
    expect(thanks).not.toMatch(/\b(hours?|days?|soon|shortly|minutes?|tomorrow|week)\b/i);
    // The front page and the sign-up page lead here; so does every page's foot.
    for (const path of ['/', '/signup', '/signin', '/privacy'])
      expect(await fetch(`${server.base}${path}`).then((r) => r.text()), path).toContain(
        'href="/contact"',
      );
  });

  it('comes to the operators and to nobody else', async () => {
    for (const stream of [process.stdout, process.stderr])
      vi.spyOn(stream, 'write').mockImplementation((text) => {
        logs.push(String(text));
        return true;
      });
    const ben = await signUp(server, 'Ben');
    await write({ message: '' });
    await write({ name: 'Dara', people: 'more', place: 'cloud' }, '192.0.2.77');
    const requests = await list();
    // Newest first, in the words the form used.
    expect(requests).toMatchObject([
      { name: 'Dara', people: 'More than 250', place: 'On MyPi Cloud', answered: null },
      {
        name: 'Chen',
        email: 'chen@acme.example',
        company: 'Acme',
        people: '11 to 50',
        place: 'On our own server',
        message: '',
      },
    ]);
    const [dara, chen] = requests as [Request, Request];
    for (const [method, path] of [
      ['GET', 'admin/contacts'],
      ['POST', `admin/contacts/${chen.id}`],
      ['DELETE', `admin/contacts/${chen.id}`],
    ] as const)
      for (const [who, status] of [
        [ben.cookie, 404],
        ['', 401],
      ] as const)
        expect(
          (await app(server.base, who, method, path, method === 'GET' ? undefined : {})).status,
        ).toBe(status);
    expect(await list()).toHaveLength(2);
    // Answered, not answered after all, and deleted.
    const mark = (answered: boolean) =>
      app(server.base, ann.cookie, 'POST', `admin/contacts/${chen.id}`, { answered });
    expect((await mark(true)).status).toBe(200);
    expect((await list())[1]!.answered).toBeGreaterThan(Date.now() - 60_000);
    await mark(false);
    expect((await list())[1]!.answered).toBeNull();
    const gone = () => app(server.base, ann.cookie, 'DELETE', `admin/contacts/${dara.id}`);
    expect((await gone()).status).toBe(200);
    expect((await gone()).status).toBe(404);
    expect((await list()).map((r) => r.name)).toEqual(['Chen']);
    // The log says which one was deleted, by its number, and nothing of what anyone wrote. The
    // network a request came from is nowhere.
    const audit = server.ctx.db.prepare("SELECT * FROM audit WHERE action LIKE 'contact%'").all();
    expect(audit).toMatchObject([{ action: 'contact.delete', actor: ann.id, target: dara.id }]);
    const everything = JSON.stringify(
      ['audit', 'meta', 'contacts', 'flows'].map((table) =>
        server.ctx.db.prepare(`SELECT * FROM ${table}`).all(),
      ),
    );
    expect(everything).not.toContain('192.0.2.77');
    expect(JSON.stringify(audit)).not.toContain('Dara');
    expect(logs.join('')).not.toMatch(/acme\.example|192\.0\.2/);
  });

  it('an operator’s Today says how many wait, and nobody else’s does', async () => {
    const ben = await signUp(server, 'Ben');
    const waiting = async (who: Person) => {
      const { body } = await app<{ needs: { id: string }[] }>(
        server.base,
        who.cookie,
        'GET',
        'today',
      );
      return body.needs.filter((item) => item.id === 'contacts');
    };
    expect(await waiting(ann)).toEqual([]);
    await write();
    expect(await waiting(ann)).toMatchObject([
      { kind: 'review', title: 'One request waits for an answer', href: '#/operator', actions: [] },
    ]);
    await write();
    expect(await waiting(ann)).toMatchObject([{ title: '2 requests wait for an answer' }]);
    // How many, and nothing of what they say.
    expect(JSON.stringify(await waiting(ann))).not.toMatch(/Chen|acme/i);
    expect(await waiting(ben)).toEqual([]);
    for (const { id } of await list())
      await app(server.base, ann.cookie, 'POST', `admin/contacts/${id}`, { answered: true });
    expect(await waiting(ann)).toEqual([]);
  });

  it('goes 90 days after it was answered, and after a year in any case', async () => {
    await server.close();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    server = await cloudServer(dir.path);
    const at = Date.now();
    const insert = server.ctx.db.prepare(
      `INSERT INTO contacts(id, name, email, company, people, place, created, answered)
       VALUES (?, 'x', 'x@example.com', 'x', '10', 'cloud', ?, ?)`,
    );
    insert.run('waits', at - 364 * DAY, null);
    insert.run('a-year', at - 366 * DAY, null);
    insert.run('answered', at - 200 * DAY, at - 89 * DAY);
    insert.run('answered-long-ago', at - 200 * DAY, at - 91 * DAY);
    insert.run('answered-late', at - 366 * DAY, at - 1 * DAY);
    vi.advanceTimersByTime(SWEEP_MS);
    expect(server.ctx.db.prepare('SELECT id FROM contacts ORDER BY id').all()).toEqual([
      { id: 'answered' },
      { id: 'waits' },
    ]);
  });

  it('a restore does not bring back what was deleted, nor who may sign up as it was', async () => {
    await write({ name: 'Chen' });
    await write({ name: 'Dara' });
    const [dara, chen] = (await list()) as [Request, Request];
    await app(server.base, ann.cookie, 'POST', 'admin/who-runs', { name: 'Acme' });
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 14, 'server');
    // Since the copy: one is deleted, one answered, a new one comes; the door is closed.
    await app(server.base, ann.cookie, 'DELETE', `admin/contacts/${dara.id}`);
    await app(server.base, ann.cookie, 'POST', `admin/contacts/${chen.id}`, { answered: true });
    await app(server.base, ann.cookie, 'POST', 'admin/signup', { who: 'closed', perDay: 7 });
    await app(server.base, ann.cookie, 'POST', 'admin/who-runs', { name: 'Acme Hosting' });
    await write({ name: 'Eli' });
    await server.close();
    restoreFrom(join(dir.path, 'server'), copy);
    server = await cloudServer(dir.path);
    const after = await list();
    // Eli's came after the copy, and is not in it, as with everything a restore goes back over.
    expect(after.map((r) => r.name)).toEqual(['Chen']);
    expect(after[0]!.answered).not.toBeNull();
    const { body } = await app<{ signup: object; whoRuns: object }>(
      server.base,
      ann.cookie,
      'GET',
      'admin/overview',
    );
    expect(body.signup).toMatchObject({ who: 'closed', perDay: 7 });
    expect(body.whoRuns).toEqual({ name: 'Acme Hosting', write: '', law: '' });
    // Restored a second time from the same copy: still gone.
    await server.close();
    restoreFrom(join(dir.path, 'server'), copy);
    server = await cloudServer(dir.path);
    expect((await list()).map((r) => r.name)).toEqual(['Chen']);
  });

  it('is not on a server for one organisation', async () => {
    const team = await startServer({ dir: join(dir.path, 'team'), port: 0, name: 'Acme' });
    try {
      const base = `http://127.0.0.1:${team.port}`;
      expect((await fetch(`${base}/contact`)).status).toBe(404);
      expect((await postForm(`${base}/contact`, REQUEST)).status).toBe(404);
      for (const path of ['/', '/signin', '/privacy', '/terms'])
        expect(await fetch(`${base}${path}`).then((r) => r.text()), path).not.toContain('/contact');
    } finally {
      await team.close();
    }
  });
});
