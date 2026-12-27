// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUser, joinTeam, openDb, serverCli, startServer } from '@mypi/platform';
import { ORG } from '../../packages/platform/src/db.js';
import { ASK, FREE_PEOPLE, pastFree } from '../../packages/platform/src/free-people.js';
import { setMeta } from '../../packages/platform/src/lib.js';
import { todayFeed } from '../../packages/platform/src/today.js';
import { cloudServer, freePort, signUp } from '../helpers/cloud.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// A server of one's own is free for up to ten people of an organization (LICENSE). Past that its owners
// read whom to ask. It is a line, never a lock, and the server tells no one.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof startServer>>;
let calls: string[];
const data = () => join(dir.path, 'server');
const start = async () => {
  server = await startServer({
    dir: data(),
    port: 0,
    name: 'Acme',
    fetch: (url) => {
      calls.push(String(url));
      return Promise.reject(new Error('This server calls nobody.'));
    },
  });
};
/** People in the organization, without the slow part: no password, so nobody signs in as them. */
async function people(n: number, as: 'owner' | 'member' = 'member') {
  const made: string[] = [];
  for (let i = 0; i < n; i++) {
    const at = Number(
      (server.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n,
    );
    const user = await createUser(server.ctx.db, {
      name: `Person ${at + 1}`,
      email: `p${at + 1}@acme.example`,
      password: null,
    });
    joinTeam(server.ctx.db, ORG, String(user.id), as);
    made.push(String(user.id));
  }
  return made;
}
const line = (who: string) =>
  todayFeed(server.ctx, who, 0).needs.find((item) => item.id === 'people');
/** What an admin command prints. */
async function said(...args: string[]) {
  const out: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    out.push(String(text));
    return true;
  });
  try {
    await serverCli([...args, '--dir', data()], { program: 'mypi-team' });
  } finally {
    spy.mockRestore();
  }
  return out.join('');
}

beforeEach(async () => {
  dir = await tempDir();
  calls = [];
  await start();
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});

describe('more than ten people on a server of one’s own', () => {
  it('says nothing up to ten, and from eleven on whom to ask, to owners only', async () => {
    const [owner] = await people(1, 'owner');
    const [member] = await people(FREE_PEOPLE - 1);
    expect(line(owner!)).toBeUndefined();
    const [eleventh] = await people(1);
    expect(line(owner!)).toMatchObject({
      title: '11 people use this server',
      detail: `MyPi Team is free for up to 10 people of an organization. For more, ask us within 30 days: ${ASK}`,
      href: ASK,
    });
    for (const other of [member!, eleventh!]) expect(line(other)).toBeUndefined();
    // Whoever cannot sign in does not use it.
    server.ctx.db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(eleventh!);
    expect(line(owner!)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('turns nobody away for it: the eleventh comes in by an invite like the tenth', async () => {
    await people(FREE_PEOPLE);
    const base = `http://127.0.0.1:${server.port}`;
    const printed = await said('invite', `--url=${base}`);
    expect(printed).toContain('10 people use this server. MyPi Team is free for up to 10 people');
    const token = /\/i\/(mpi_\S+)/.exec(printed)![1]!;
    const joined = await postForm(`${base}/i/${token}`, {
      action: 'create',
      name: 'Dara',
      email: 'dara@acme.example',
      password: 'correct horse battery',
    });
    expect(joined.status).toBeLessThan(400);
    expect(pastFree(server.ctx.db)?.title).toBe('11 people use this server');
    expect(await said('users')).toContain(`For more, ask us within 30 days: ${ASK}`);
  });

  it('an invite says nothing while there is room for one more', async () => {
    await people(FREE_PEOPLE - 1);
    expect(await said('invite', '--url=https://mypi.acme.example')).not.toContain('is free for');
    expect(await said('users')).not.toContain('is free for');
  });

  it('an agreement moves the number, and nobody is ever locked out', async () => {
    const [owner] = await people(1, 'owner');
    await people(51);
    // More than fifty were turned away before 0.35.5. The license says that nobody is.
    expect(line(owner!)?.title).toBe('52 people use this server');
    setMeta(server.ctx.db, 'people_agreed', 52);
    expect(line(owner!)).toBeUndefined();
    // One more: then the line speaks of the agreement.
    await people(1);
    expect(line(owner!)?.title).toBe('53 people use this server');
    expect(pastFree(server.ctx.db)?.detail).toBe(
      `Your agreement is for 52 people. For more, ask us within 30 days: ${ASK}`,
    );
  });

  it('MyPi Cloud has limits of its own, and never this line', async () => {
    const other = await tempDir();
    const cloud = await cloudServer(other.path);
    try {
      const ann = await signUp(cloud, 'Ann');
      for (let i = 0; i < 12; i++)
        await createUser(cloud.ctx.db, { name: `P${i}`, email: `p${i}@x.example`, password: null });
      expect(todayFeed(cloud.ctx, ann.id, 0).needs.map((item) => item.id)).not.toContain('people');
    } finally {
      await cloud.close();
      await other.cleanup();
    }
  });
});

describe('start --people', () => {
  const bin = fileURLToPath(new URL('../../apps/cloud/src/bin.ts', import.meta.url));
  /** The program as a person starts it, until it runs or gives up. */
  function run(...args: string[]) {
    return new Promise<string>((resolve) => {
      const child = spawn(
        process.execPath,
        ['--conditions=development', '--import', 'tsx', bin, 'start', ...args],
        { env: { ...process.env, MYPI_SERVER_PROGRAM: 'mypi-team' } },
      );
      let out = '';
      const add = (text: Buffer) => {
        out += String(text);
        if (out.includes('is running at')) child.kill('SIGTERM');
      };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      child.once('exit', () => resolve(out));
    });
  }
  const agreed = () => {
    const db = openDb(data());
    const row = db.prepare("SELECT value FROM meta WHERE key = 'people_agreed'").get();
    db.close();
    return row ? Number((row as { value: string }).value) : null;
  };

  it('keeps the number of an agreement, and takes only a number that makes sense', async () => {
    await server.close();
    const port = String(await freePort());
    const where = ['--mode', 'team', '--dir', data(), '--port', port];
    for (const wrong of ['9', '12.5', 'many'])
      expect(await run(...where, '--people', wrong)).toContain(
        '--people is a whole number of people, from 10 on.',
      );
    expect(agreed()).toBeNull();
    expect(await run(...where, '--people', '40')).toContain('is running at');
    expect(agreed()).toBe(40);
    // The next start keeps it, and ten takes it back.
    await run(...where);
    expect(agreed()).toBe(40);
    await run(...where, '--people', '10');
    expect(agreed()).toBe(10);
  }, 60_000);

  it('is not for MyPi Cloud', async () => {
    const other = join(dir.path, 'cloud');
    const port = String(await freePort());
    const out = await run('--mode', 'cloud', '--dir', other, '--port', port, '--people', '40');
    expect(out).toContain('--people is for a server in team mode.');
  }, 60_000);
});
