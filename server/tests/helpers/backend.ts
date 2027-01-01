// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The backend the MyPi client's own team tests run against here: the real platform.
// The client's tests/helpers/backend.ts loads this module when MYPI_TEST_BACKEND points at it.
import { randomBytes } from 'node:crypto';
import { createUser, issueToken, joinTeam, provision } from '@mypi/platform';
import type { RecordKind, TeamRecord } from '@mypi/protocol';
import { cloudServer } from './cloud.js';
import { openSse } from './links.js';
import { api, invite, joinWithAccount, testServer } from './team.js';

type Server = Awaited<ReturnType<typeof testServer>>;
const records = (server: Pick<Server, 'ctx'>) => () =>
  (server.ctx.db.prepare('SELECT * FROM records').all() as Record<string, unknown>[]).map(
    (row): TeamRecord => ({
      kind: String(row.kind) as RecordKind,
      uid: String(row.uid),
      project: String(row.project),
      author: String(row.author),
      updatedBy: String(row.updated_by),
      version: Number(row.version),
      deleted: !!row.deleted,
      data: JSON.parse(String(row.data)) as Record<string, unknown>,
      seq: Number(row.seq),
      created: Number(row.created),
      updated: Number(row.updated),
    }),
  );
/** The topics one signed-in computer sent for a project (0.22): note uid → name. */
const topics = (server: Pick<Server, 'ctx'>) => (token: string, project: string) =>
  Object.fromEntries(
    (
      server.ctx.db
        .prepare('SELECT uid, name FROM note_topics WHERE token = ? AND project = ?')
        .all(/^mpt_([\w-]{12})_/.exec(token)?.[1] ?? '', project) as { uid: string; name: string }[]
    ).map((r) => [r.uid, r.name]),
  );
/** Cloud mode: accounts with a private workspace, made directly (sign-up pages have their own tests). */
async function cloudBackend(dir: string, name: string) {
  // Names of files (0.36) and experts (0.39) are taken from the first day on: the client's tests are not about the day.
  const server = await cloudServer(dir, { name, filesFrom: 0, expertsFrom: 0 });
  const { ctx } = server;
  return {
    base: server.base,
    privateWorkspaces: true,
    async person(personName: string, email: string, join?: { project: string; by: string }) {
      const user = await createUser(ctx.db, {
        email,
        name: personName,
        password: randomBytes(12).toString('hex'),
      });
      provision(ctx, user);
      const id = String(user.id);
      if (join)
        ctx.db
          .prepare(
            "INSERT OR IGNORE INTO members(project, user, role, joined) VALUES (?, ?, 'member', ?)",
          )
          .run(join.project, id, Date.now());
      return { token: issueToken(ctx.db, id, 'device', `${personName}'s laptop`).token, id };
    },
    /** Each computer has a token of its own, and so its own count of calls. */
    signIn: (person: string) => issueToken(ctx.db, person, 'device', 'A computer').token,
    joinTeam: (team: string, person: string) => Promise.resolve(joinTeam(ctx.db, team, person)),
    /** The person's browser on the dashboard: remote use through /app/api, as the pages use it. */
    async browser(person: string) {
      const cookie = `mypi_s=${issueToken(ctx.db, person, 'web', 'Browser').token}`;
      const app = async <T = Record<string, unknown>>(
        method: string,
        path: string,
        body?: unknown,
      ) => {
        const res = await fetch(`${server.base}/app/api/${path}`, {
          method,
          headers: {
            cookie,
            'content-type': 'application/json',
            ...(method === 'GET' ? {} : { origin: server.base, 'x-mypi-csrf': '1' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
      };
      const page = await openSse(`${server.base}/app/api/stream`, { cookie });
      const stream = String((await page.next('hello')).data.stream);
      type Result = { ok: boolean; [key: string]: unknown };
      return {
        links: async () => (await app<{ links: unknown[] }>('GET', 'links')).body.links,
        async call(link: string, signed: Record<string, unknown>) {
          const sent = await app<{
            result?: Result;
            pending?: string;
            error?: { message: string };
          }>('POST', `links/${link}/call`, signed);
          if (sent.body.result) return sent.body.result;
          if (!sent.body.pending)
            return {
              ok: false,
              error: { message: sent.body.error?.message ?? 'offline', code: 'OFFLINE' },
            };
          await page.next('result', (d) => d.call === sent.body.pending, 600_000);
          return (await app<{ result: Result }>('GET', `links/${link}/calls/${sent.body.pending}`))
            .body.result;
        },
        async subscribe(link: string, signed: Record<string, unknown>) {
          const { sub } = (
            await app<{ sub: string }>('POST', `links/${link}/subscriptions`, { stream, ...signed })
          ).body;
          const events = () =>
            page.frames
              .filter((f) => f.event === 'feed' && f.data.sub === sub)
              .flatMap((f) => f.data.events as Record<string, unknown>[]);
          return {
            get events() {
              return events();
            },
            get ended() {
              const end = page.frames.find((f) => f.event === 'ended' && f.data.sub === sub);
              return end ? String(end.data.message) : null;
            },
            async next(match: (event: Record<string, unknown>) => boolean, ms = 10_000) {
              await page.next(
                'feed',
                (d) => d.sub === sub && (d.events as Record<string, unknown>[]).some(match),
                ms,
              );
              return events().find(match)!;
            },
          };
        },
        request: async (lookup: string, key: string, label: string, mac: string) =>
          void (await app('POST', 'requests', { lookup, key, label, mac })),
        async poll(lookup: string) {
          const res = await app('GET', `requests/${lookup}`);
          return res.status === 200 ? res.body : null;
        },
        answer: async (lookup: string, key: string, label: string, mac: string) =>
          (await app('POST', `requests/${lookup}/answer`, { key, label, mac })).body,
        close: () => page.close(),
      };
    },
    records: records(server),
    topics: topics(server),
    close: () => server.close(),
  };
}
export async function startBackend(
  dir: string,
  name = 'Acme',
  options: { privateWorkspaces?: boolean } = {},
) {
  if (options.privateWorkspaces) return cloudBackend(dir, name);
  const server = await testServer(dir, name);
  return {
    base: server.base,
    async person(personName: string, email: string, join?: { project: string; by: string }) {
      const link = join
        ? (
            await api<{ link: string }>(
              server.base,
              join.by,
              'POST',
              `projects/${join.project}/invites`,
              {},
            )
          ).body.link
        : invite(dir, server.base);
      const { token } = await joinWithAccount(link, { name: personName, email });
      const me = await api<{ user: { id: string } }>(server.base, token, 'GET', 'me');
      return { token, id: me.body.user.id };
    },
    records: records(server),
    topics: topics(server),
    close: () => server.close(),
  };
}
