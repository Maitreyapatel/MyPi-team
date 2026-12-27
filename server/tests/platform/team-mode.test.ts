// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/tmp.js';
import { api, invite, joinWithAccount, testServer } from '../helpers/team.js';

// The team edition: one organisation whose projects are invite-only. Being in the organisation
// does not show you a project you were not invited to, anywhere.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof testServer>>;
beforeEach(async () => {
  dir = await tempDir();
  server = await testServer(dir.path);
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
const dashboard = async <T>(cookie: string, path: string) =>
  (await fetch(`${server.base}/app/api/${path}`, { headers: { cookie } }).then((r) =>
    r.json(),
  )) as T;

describe('team mode', () => {
  it('an organisation member sees only the projects they were invited to', async () => {
    const alice = await joinWithAccount(invite(dir.path, server.base), {
      name: 'Alice',
      email: 'alice@example.com',
    });
    const carol = await joinWithAccount(invite(dir.path, server.base, false), {
      name: 'Carol',
      email: 'carol@example.com',
    });
    const project = (
      await api<{ id: string }>(server.base, alice.token, 'POST', 'projects', {
        name: 'secret-rocket',
        remote: 'github.com/acme/secret-rocket',
      })
    ).body.id;
    await api(server.base, alice.token, 'POST', 'push', {
      ops: [
        {
          opId: 'team-mode-op-1',
          kind: 'note',
          uid: 'n1',
          project,
          patch: { text: 'Launch is in June', type: 'fact', status: 'active', source: 'session' },
        },
      ],
    });
    type Detail = { projects: { name: string; notes: number }[]; members: { name: string }[] };
    // Both are in the organisation; only Alice is in the project.
    // The organisation is invite-only, and says so (the dashboard words it from this).
    const mine = await api<{ teams: { slug: string; open: boolean }[] }>(
      server.base,
      carol.token,
      'GET',
      'me',
    );
    expect(mine.body.teams).toMatchObject([{ slug: 'org', open: false }]);
    const sync = await api<Detail>(server.base, carol.token, 'GET', 'teams/org');
    expect(sync.body.members.map((m) => m.name).sort()).toEqual(['Alice', 'Carol']);
    expect(sync.body.projects).toEqual([]);
    const web = await dashboard<Detail>(carol.cookie, 'teams/org');
    expect(web.projects).toEqual([]);
    expect(JSON.stringify([sync.body, web])).not.toContain('secret-rocket');
    const search = await dashboard<{ notes: unknown[] }>(carol.cookie, 'search?q=launch');
    expect(search.notes).toEqual([]);
    expect((await dashboard<Detail>(alice.cookie, 'teams/org')).projects).toMatchObject([
      { name: 'secret-rocket', notes: 1 },
    ]);
    // After an invite to the project, Carol sees it.
    const link = (
      await api<{ link: string }>(
        server.base,
        alice.token,
        'POST',
        `projects/${project}/invites`,
        {},
      )
    ).body.link;
    const joined = await fetch(link, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: server.base,
        cookie: carol.cookie,
      },
      body: new URLSearchParams({ action: 'join' }).toString(),
    });
    expect(joined.status).toBe(200);
    expect((await dashboard<Detail>(carol.cookie, 'teams/org')).projects).toMatchObject([
      { name: 'secret-rocket' },
    ]);
  });
});
