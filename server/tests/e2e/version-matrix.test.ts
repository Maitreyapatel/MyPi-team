// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { joinTeam } from '@mypi/platform';
import { ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud } from '../helpers/cloud.js';
import { acme, Computer, type Acme } from '../helpers/threads.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// The cloud keeps working with the two previous minor versions of MyPi, and the patch before. This runs the published
// client releases themselves (from the download folder) against this server: install, sign in,
// share a project note. MYPI_CLIENT_ARCHIVES names the folder (default: the live download folder).
// Then a teammate asks its person's MyPi something, and rules arrive from a newer computer of theirs
// (0.35): the release knows neither, and goes on as before.
const archives =
  process.env.MYPI_CLIENT_ARCHIVES ?? join(homedir(), 'mypi-cloud', 'downloads', 'files');
const current = JSON.parse(readFileSync(join(ROOT, 'vendor', 'lock.json'), 'utf8')) as {
  source: { tag: string | null };
};
const platform = `${process.platform}-${process.arch}`;
/**
 * The newest published patch of each of the two minor versions before this client's. For a patch
 * release also the one before it: people go on running that one for a while.
 */
function previous(): string[] {
  if (!existsSync(archives)) return [];
  // MYPI_MATRIX_FROM names the release this becomes, when the vendored client is not of it yet.
  const tag = process.env.MYPI_MATRIX_FROM ?? current.source.tag ?? 'v0.16.0';
  const [major, minor, patch] = tag.slice(1).split('.').map(Number);
  const published = readdirSync(archives)
    .map((name) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(name))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => m.slice(1).map(Number) as [number, number, number])
    .filter(([a, ,]) => a === major)
    .filter(([a, b, c]) =>
      existsSync(join(archives, `v${a}.${b}.${c}`, `mypi-${a}.${b}.${c}-${platform}.tar.gz`)),
    );
  return [minor!, minor! - 1, minor! - 2].flatMap((m) => {
    const patches = published
      .filter(([, b, c]) => b === m && (b !== minor || c < patch!))
      .sort((x, y) => y[2] - x[2]);
    return patches.length ? [`${major}.${m}.${patches[0]![2]}`] : [];
  });
}
const versions = previous();
const browser = join(ROOT, 'tests', 'helpers', 'fake-browser.mjs');
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let team: Acme;
const run = (env: Env, bin: string, cwd: string, ...args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(bin, args, { env, cwd, timeout: 90_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${args.join(' ')}: ${stderr || error.message}`)) : resolve(stdout),
    ),
  );

describe.skipIf(!versions.length)(
  `released clients (${versions.join(', ')}) and this server`,
  () => {
    beforeAll(async () => {
      dir = await tempDir('mypi-version-matrix-');
      server = await cloudServer(dir.path);
      team = await acme(server);
    }, 60_000);
    afterAll(async () => {
      await server?.close();
      await dir?.cleanup();
    });

    it.each(versions)(
      'MyPi %s installs, signs in and shares a project note, beside threads and rules it does not know',
      async (version) => {
        const who = await signUp(server, `User${version.replace(/\./g, '')}`);
        const root = join(dir.path, version);
        const env = testEnv(root, {
          MYPI_TEAM_KEYRING: 'off',
          BROWSER: browser,
          FAKE_COOKIE: who.cookie,
        });
        mkdirSync(env.HOME, { recursive: true });
        const folder = join(archives, `v${version}`);
        execFileSync(
          'sh',
          [join(folder, 'install.sh'), join(folder, `mypi-${version}-${platform}.tar.gz`)],
          {
            env: { ...env, MYPI_NODE: process.execPath },
            stdio: 'ignore',
          },
        );
        const bin = join(env.HOME, '.local', 'bin', 'mypi');
        const repo = await gitRepo(join(root, 'api'), { 'README.md': '# api\n' });
        git(repo, 'remote', 'add', 'origin', `git@github.com:acme/api-${version}.git`);
        try {
          expect(await run(env, bin, repo, '--version')).toContain(`mypi ${version}`);
          expect(await run(env, bin, repo, 'login', server.base)).toContain('Signed in');
          await run(env, bin, repo, 'settings', 'team-publish-delay', '0');
          const text = `Released ${version} shares this note`;
          await run(env, bin, repo, 'remember', '--project', text);
          await run(env, bin, repo, 'cloud', 'on');
          const notes = (
            server.ctx.db.prepare("SELECT data FROM records WHERE kind = 'note'").all() as {
              data: string;
            }[]
          ).map((r) => String((JSON.parse(r.data) as { text: string }).text));
          expect(notes).toContain(text);
          // The server knows which MyPi this computer runs (the test helper signed in one more).
          const clients = (
            server.ctx.db
              .prepare("SELECT client FROM tokens WHERE user = ? AND kind = 'device'")
              .all(who.id) as { client: string | null }[]
          ).map((t) => t.client);
          expect(clients).toContain(`mypi/${version}`);

          // The person's newer computer keeps rules in their own project, and turns their MyPi on.
          // A teammate asks it something: the release's live line hears an event it does not know.
          const { db } = server.ctx;
          joinTeam(db, team.team, who.id);
          const newer = new Computer(server, who);
          newer.set({ what: 'page', text: 'I own the build.' });
          newer.set({ what: 'project', project: `github.com/acme/api-${version}`, use: 'never' });
          await newer.sync();
          await newer.put(team.team, {});
          const thread = (await team.ann.ask(team.team, who.id, 'Which build do you use?')).body.id;
          const rows = () =>
            JSON.stringify([
              db.prepare("SELECT * FROM records WHERE kind = 'agent' ORDER BY uid").all(),
              ...['threads', 'thread_messages', 'thread_claims', 'team_agents'].map((table) =>
                db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
              ),
            ]);
          const before = rows();
          const later = `Released ${version} shares this one too`;
          await run(env, bin, repo, 'remember', '--project', later);
          await run(env, bin, repo, 'cloud', 'on');
          expect(await run(env, bin, repo, 'cloud')).toContain(`User${version.replace(/\./g, '')}`);
          const texts = (
            db.prepare("SELECT data FROM records WHERE kind = 'note' AND deleted = 0").all() as {
              data: string;
            }[]
          ).map((r) => String((JSON.parse(r.data) as { text: string }).text));
          expect(texts).toEqual(expect.arrayContaining([text, later]));
          // It touched neither the rules nor the thread, which waits for a computer that knows it.
          expect(rows()).toBe(before);
          expect((await team.ann.read(thread)).body.state).toBe('waiting');
        } finally {
          await run(env, bin, repo, 'daemon', 'stop').catch(() => {});
        }
      },
      180_000,
    );
  },
);
