// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInvite, joinTeam, serverCli, startServer } from '@mypi/platform';
import { restoreFrom } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import { cloudServer, freePort, type Cloud } from '../helpers/cloud.js';
import { later } from '../helpers/later.js';
import { acme, Computer, newPerson, signInOf, type Acme } from '../helpers/threads.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// What a restore must not give back (0.35, restore-keep.ts): whoever lost a way in since the copy does not
// get it again. And what it must not take: nobody and nothing else is lost by that.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
let copies = 0;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
const data = () => join(dir.path, 'server');
/** A copy of the data as it is now. */
const copyNow = () => snapshot(server.ctx.db, join(dir.path, `copies-${++copies}`), 14, 'server');
async function start() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const again = await startServer({ dir: data(), port, mode: 'cloud', url: base });
  server = { ...again, base, code: server.code };
}
/** Close the server, put a copy back and start again. */
async function restore(copy: string, between: () => Promise<unknown> | void = () => {}) {
  await server.close();
  await between();
  restoreFrom(data(), copy);
  await start();
}
/** The same person's computer, or another of theirs, at the server as it is now. */
const now = (who: Computer, token = who.token) => new Computer(server, who.who, token);
const reaches = async (who: Computer) => (await now(who).v1('GET', 'me')).status;
/** The people of the team and of Ben's project, by name, as someone in them reads it. */
const people = (table: 'team_members' | 'members', of: 'team' | 'project', id: string) =>
  (
    server.ctx.db
      .prepare(
        `SELECT u.name, m.role FROM ${table} m JOIN users u ON u.id = m.user WHERE m.${of} = ?
         ORDER BY u.name`,
      )
      .all(id) as { name: string; role: string }[]
  ).map(({ name, role }) => `${name} ${role}`);

describe('a restore gives nobody back what was taken from them', () => {
  it('a sign-in that was revoked; everyone else goes on as before', async () => {
    const id = (await a.ann.ask(a.team, a.ben.who.id, 'Private')).body.id;
    const [stolen, kept] = [a.ben.second('stolen'), a.ben.second('desk')];
    const copy = await copyNow();
    await a.ben.v1('POST', 'auth/revoke', { id: signInOf(stolen.token) });
    // One that is new since the copy is not in it, as ever.
    const since = a.ben.second('since');
    await restore(copy);
    expect(await reaches(stolen)).toBe(401);
    expect(await reaches(since)).toBe(401);
    for (const who of [kept, a.ben, a.ann, a.chen, a.dara, a.gus, a.eve])
      expect(await reaches(who), who.who.name).toBe(200);
    expect((await now(a.ben).read(id)).status).toBe(200);
    expect((await now(a.ann).app('GET', 'me')).status).toBe(200);
  });

  it('someone who was removed from the team, or from a project, or left', async () => {
    await a.share('n_key', 'The staging key rotates on Mondays.');
    const copy = await copyNow();
    await a.dara.v1('DELETE', `teams/${a.team}/members/${a.chen.who.id}`);
    await a.ben.v1('DELETE', `projects/${a.api}/members/${a.gus.who.id}`);
    // Finn is new since, and not in the copy: they come again by an invite, as ever.
    const finn = await newPerson(server, 'Finn');
    joinTeam(server.ctx.db, a.team, finn.id);
    await restore(copy);
    expect(people('team_members', 'team', a.team)).toEqual([
      'Ann member',
      'Ben member',
      'Dara owner',
    ]);
    expect(people('members', 'project', a.api)).toEqual(['Ben owner']);
    // Chen asks nothing, and reads nothing.
    expect((await now(a.chen).ask(a.team, a.ben.who.id, 'When?')).status).toBe(404);
    const read = await now(a.chen).v1<{ records: { uid: string }[] }>('GET', 'pull');
    expect(JSON.stringify(read.body)).not.toContain('n_key');
    expect(await reaches(a.chen)).toBe(200);
    // Someone who leaves by themselves is out of it as well.
    const next = await copyNow();
    await now(a.ann).app('DELETE', `teams/${a.team}/members/me`);
    await restore(next);
    expect(people('team_members', 'team', a.team)).toEqual(['Ben member', 'Dara owner']);
  });

  it('someone who was removed and came back since is in it', async () => {
    const copy = await copyNow();
    await a.dara.v1('DELETE', `teams/${a.team}/members/${a.chen.who.id}`);
    joinTeam(server.ctx.db, a.team, a.chen.who.id);
    await restore(copy);
    expect(people('team_members', 'team', a.team)).toContain('Chen member');
    // They were not let into the project again.
    expect(people('members', 'project', a.api)).toEqual(['Ben owner', 'Gus member']);
  });

  it('an account that was deleted, by either way, with its threads; and one that was disabled', async () => {
    const asked = (await a.ann.ask(a.team, a.ben.who.id, 'WORDS-OF-ANN')).body.id;
    const other = (await a.chen.ask(a.team, a.ben.who.id, 'Still here?')).body.id;
    a.ann.set({ what: 'page', text: 'PAGE-OF-ANN' });
    await a.ann.sync();
    const copy = await copyNow();
    const gone = await a.ann.app('POST', 'account/delete', { confirm: a.ann.who.email });
    expect(gone.status).toBe(200);
    await serverCli(['users', 'delete', a.eve.who.email, '--dir', data()]);
    await serverCli(['users', 'disable', a.gus.who.email, '--dir', data()]);
    await restore(copy);
    for (const who of [a.ann, a.eve, a.gus]) {
      expect(await reaches(who), who.who.name).toBe(401);
      expect((await now(who).app('GET', 'me')).status).toBe(401);
    }
    // For Ben the thread is as gone as it was, and his computer hears so. Chen's is still there.
    expect((await now(a.ben).read(asked)).status).toBe(404);
    const list = (await now(a.ben).list()).body;
    expect(list.gone).toEqual([asked]);
    expect(list.threads.map((t) => t.id)).toEqual([other]);
    // Nothing of the two accounts came back with the copy: not a name, an email, a page or a word.
    const { db } = server.ctx;
    for (const { name } of db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'")
      .all() as { name: string }[]) {
      const rows = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all());
      for (const word of ['OF-ANN', a.ann.who.email, '"Ann"', a.eve.who.email, '"Eve"'])
        expect(rows, `${name}: ${word}`).not.toContain(word);
    }
    expect(people('team_members', 'team', a.team)).toEqual([
      'Ben member',
      'Chen member',
      'Dara owner',
    ]);
    // Gus is only disabled: enabled again, everything is there.
    await serverCli(['users', 'enable', a.gus.who.email, '--dir', data()]);
    expect(people('members', 'project', a.api)).toContain('Gus member');
  });

  it('an old password, a used invite or reset link, a GitHub sign-in, a role, and running the server', async () => {
    const { db } = server.ctx;
    const [invite, reset, open] = [
      createInvite(db, { team: a.team, by: a.dara.who.id }),
      createInvite(db, { kind: 'reset', user: a.ann.who.id, by: null }),
      createInvite(db, { team: a.team, by: a.dara.who.id }),
    ];
    db.prepare("UPDATE team_members SET role = 'admin' WHERE user = ?").run(a.chen.who.id);
    db.prepare("UPDATE members SET role = 'owner' WHERE user = ?").run(a.gus.who.id);
    db.prepare('UPDATE users SET operator = 1 WHERE id IN (?, ?)').run(a.ben.who.id, a.dara.who.id);
    const link = db.prepare(
      "INSERT INTO identities(provider, subject, user, created) VALUES ('github', ?, ?, 1)",
    );
    link.run('77', a.ben.who.id);
    link.run('78', a.chen.who.id);
    const copy = await copyNow();
    const NEW = { password: 'a brand new password' };
    expect((await postForm(`${server.base}/i/${reset.token}`, NEW)).status).toBe(200);
    db.prepare('UPDATE invites SET used = 5, used_by = ? WHERE id = ?').run(
      a.eve.who.id,
      invite.id,
    );
    const role = { role: 'member' };
    const teamRole = await a.dara.app('POST', `teams/${a.team}/members/${a.chen.who.id}`, role);
    expect(teamRole.status).toBe(200);
    const projectRole = await a.ben.v1('POST', `projects/${a.api}/members/${a.gus.who.id}`, role);
    expect(projectRole.status).toBe(200);
    const unlinked = await a.ben.app('DELETE', 'account/github', {
      password: 'correct horse battery',
    });
    expect(unlinked.status).toBe(200);
    await serverCli(['users', 'unoperator', a.ben.who.email, '--dir', data()]);
    await restore(copy);
    const signIn = (password: string) =>
      postForm(`${server.base}/signin`, { email: a.ann.who.email, password });
    expect((await signIn('correct horse battery')).status).toBe(401);
    expect((await signIn(NEW.password)).status).toBe(303);
    const page = async (token: string) => (await fetch(`${server.base}/i/${token}`)).text();
    for (const { token } of [invite, reset]) expect(await page(token)).toContain('already used');
    expect(await page(open.token)).not.toContain('already used');
    expect(people('team_members', 'team', a.team)).toContain('Chen member');
    expect(people('members', 'project', a.api)).toEqual(['Ben owner', 'Chen member', 'Gus member']);
    expect(server.ctx.db.prepare('SELECT subject FROM identities').all()).toEqual([
      { subject: '78' },
    ]);
    const operators = server.ctx.db.prepare('SELECT name FROM users WHERE operator = 1').all();
    expect(operators).toEqual([{ name: 'Dara' }]);
  });

  it('a team keeps an owner when the one in the copy has left since', async () => {
    const copy = await copyNow();
    const owner = { role: 'owner' };
    await a.dara.app('POST', `teams/${a.team}/members/${a.ben.who.id}`, owner);
    await a.dara.app('DELETE', `teams/${a.team}/members/me`);
    await restore(copy);
    expect(people('team_members', 'team', a.team)).toEqual([
      'Ann member',
      'Ben owner',
      'Chen member',
    ]);
    // Finn owned it by then, and is not in the copy: it goes to who has been in it longest.
    const next = await copyNow();
    const finn = await newPerson(server, 'Finn');
    joinTeam(server.ctx.db, a.team, finn.id, 'owner');
    await now(a.ben).app('POST', 'account/delete', { confirm: a.ben.who.email });
    await restore(next);
    expect(people('team_members', 'team', a.team)).toEqual(['Ann owner', 'Chen member']);
    expect(people('members', 'project', a.api)).toEqual(['Chen owner', 'Gus member']);
  });

  it('a team that was deleted comes back without who had left it; a project nobody stayed in does not', async () => {
    const side = (
      await a.ann.v1<{ id: string }>('POST', 'projects', {
        name: 'side',
        remote: 'github.com/ann/side',
      })
    ).body.id;
    const copy = await copyNow();
    await a.dara.v1('DELETE', `teams/${a.team}/members/${a.chen.who.id}`);
    await a.dara.app('DELETE', `teams/${a.team}`);
    await a.ann.v1('DELETE', `projects/${side}/members/me`);
    await restore(copy);
    expect(people('team_members', 'team', a.team)).toEqual([
      'Ann member',
      'Ben member',
      'Dara owner',
    ]);
    expect(people('members', 'project', a.api)).toEqual(['Ben owner', 'Gus member']);
    expect(server.ctx.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(side)).toBeUndefined();
  });

  it('nor does a second restore, of a copy from before the first one’s', async () => {
    const stolen = a.ben.second('stolen');
    const first = await copyNow();
    await a.ann.ask(a.team, a.ben.who.id, 'Between the two');
    const second = await copyNow();
    await a.dara.v1('DELETE', `teams/${a.team}/members/${a.chen.who.id}`);
    await a.ben.v1('POST', 'auth/revoke', { id: signInOf(stolen.token) });
    await serverCli(['users', 'disable', a.gus.who.email, '--dir', data()]);
    for (const copy of [second, first]) {
      await restore(copy);
      expect(people('team_members', 'team', a.team)).not.toContain('Chen member');
      expect(await reaches(stolen)).toBe(401);
      expect(await reaches(a.gus)).toBe(401);
      for (const who of [a.ann, a.ben, a.chen]) expect(await reaches(who)).toBe(200);
    }
  });
});

describe('a restore takes nobody and nothing else', () => {
  it('brings back the people that a bad upgrade lost: no one said that they left', async () => {
    const before = [
      people('team_members', 'team', a.team),
      people('members', 'project', a.api),
    ] as const;
    const copy = await copyNow();
    await restore(copy, () => {
      const db = new DatabaseSync(join(data(), 'server.sqlite'));
      db.exec(`DELETE FROM team_members; DELETE FROM members; DELETE FROM identities;
        UPDATE users SET disabled = 1, password = NULL, operator = 0`);
      db.close();
    });
    expect(people('team_members', 'team', a.team)).toEqual(before[0]);
    expect(people('members', 'project', a.api)).toEqual(before[1]);
    for (const who of [a.ann, a.ben, a.chen, a.dara]) expect(await reaches(who)).toBe(200);
  });

  it('puts a copy of another server back as it is', async () => {
    const elsewhere = await tempDir();
    const other = await cloudServer(elsewhere.path);
    const b = await acme(other);
    const copy = await snapshot(other.ctx.db, join(elsewhere.path, 'copies'), 14, 'server');
    await other.close();
    await restore(copy);
    for (const who of [b.ann, b.ben, b.chen, b.dara]) expect(await reaches(who)).toBe(200);
    expect(people('team_members', 'team', b.team)).toHaveLength(4);
    await elsewhere.cleanup();
  });

  it('puts the right copy back after a wrong, older one, with everyone who is new in it', async () => {
    const old = await copyNow();
    await later();
    const gus = a.gus;
    // Between the two copies: Eve joins the team, and Ann signs in at another computer.
    joinTeam(server.ctx.db, a.team, a.eve.who.id);
    const desk = a.ann.second('desk');
    await desk.v1('GET', 'me');
    await later();
    const right = await copyNow();
    await later();
    await restore(old);
    expect(await reaches(desk)).toBe(401);
    // What is taken away while the wrong one ran stays so.
    await now(a.ben).v1('DELETE', `projects/${a.api}/members/${gus.who.id}`);
    await restore(right);
    expect(people('team_members', 'team', a.team)).toContain('Eve member');
    expect(await reaches(desk)).toBe(200);
    expect(people('members', 'project', a.api)).toEqual(['Ben owner', 'Chen member']);
  });

  it('works over data from before 0.35, and from before any of this', async () => {
    const copy = await copyNow();
    for (const release of ['0.34.0', '0.13']) {
      await restore(copy, () => {
        const file = join(data(), 'server.sqlite');
        copyFileSync(new URL(`../fixtures/server-${release}.sqlite`, import.meta.url), file);
      });
      expect(people('team_members', 'team', a.team)).toHaveLength(4);
      expect(await reaches(a.ben)).toBe(200);
    }
  });
});

describe('a restore stands also when it cannot tell what was taken away', () => {
  it('puts the copy in place, and says that it could not', async () => {
    const copy = await copyNow();
    await server.close();
    // The data that is replaced is there, and not as this release knows it.
    const db = new DatabaseSync(join(data(), 'server.sqlite'));
    db.exec('ALTER TABLE thread_gone RENAME COLUMN started TO begun');
    db.close();
    const done = restoreFrom(data(), copy);
    expect(done.gaveBack).toMatch(/started/);
    await start();
    expect(await reaches(a.ann)).toBe(200);
    // One that could be read says nothing of it.
    const next = await copyNow();
    await server.close();
    expect(restoreFrom(data(), next).gaveBack).toBeNull();
    await start();
  }, 60_000);
});
