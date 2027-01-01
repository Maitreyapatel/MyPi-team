// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { forgetWords, holdLock, openDb, settings } from './db.js';
import {
  COPY_DAYS,
  errorMessage,
  forgetOldCopies,
  getMeta,
  setMeta,
  snapshot,
  UserError,
} from './lib.js';
import type { Mode } from './ctx.js';
import type { GithubEnv } from './github-app.js';
import { createPlatform } from './platform.js';
import { megabytes, neededForNew } from './room.js';

export interface ServerOptions {
  dir: string;
  port?: number | undefined;
  host?: string | undefined;
  url?: string | undefined;
  name?: string | undefined;
  cert?: string | undefined;
  key?: string | undefined;
  trustProxy?: boolean | undefined;
  ipHeader?: string | undefined;
  oldestApi?: number | undefined;
  mode?: Mode | undefined;
  /** Who may sign up on a new server. After that an operator says it, on the Operator page. */
  signup?: 'code' | 'open' | undefined;
  /** The environment's keys for "Sign in with GitHub". They win over those pasted by an operator. */
  github?: { id: string; secret: string } | undefined;
  fetch?: typeof fetch | undefined;
  /** The environment's settings for the GitHub App (MYPI_GITHUB_*). Default: none. */
  githubEnv?: GithubEnv | undefined;
  assets?: string | undefined;
  /** The address of the client's one-line installer, shown in the dashboard. */
  installUrl?: string | undefined;
  /** The signed client release list on this machine, and where clients download it. */
  clientRelease?: string | undefined;
  clientDownload?: string | undefined;
  /** More folders that get the daily copy (for example on another disk). */
  backupTo?: string[] | undefined;
  /** Told when a daily copy fails: an address that takes a POST, such as an ntfy topic. */
  alertUrl?: string | undefined;
  /** Listen on this inherited socket (systemd socket activation) instead of a port. */
  fd?: number | undefined;
  /** How long an idle connection stays open, in ms (above the proxy's, when behind one). */
  keepAlive?: number | undefined;
  /** How long a stop waits for requests in flight before closing them, in ms. */
  drain?: number | undefined;
  /**
   * How long a stop keeps answering, with "Connection: close" on each reply, before it stops
   * taking connections, in ms. Clients then leave their kept-alive connections cleanly instead of
   * sending on one at the moment it is closed (a reset).
   */
  announce?: number | undefined;
  /** The data folder's lock, when the caller already holds it (see `holdLock`). */
  lock?: { release(): void } | undefined;
  /** Offer remote use (default: on in cloud mode, off in team mode). */
  remote?: boolean | undefined;
  /** From when on names of files may come here, in ms (platform.ts says the default). */
  filesFrom?: number;
  /** From when on people's experts are kept here, in ms (platform.ts says the default). */
  expertsFrom?: number;
}
/** The last daily copy to one folder: when it worked, or when and why it failed. */
export interface BackupState {
  target: string;
  ok: boolean;
  at: number;
  error?: string | undefined;
  /** When it last worked, for a failing folder. */
  lastCopy?: number | undefined;
}
/** Start the team server. Resolves once it listens. */
export async function startServer(options: ServerOptions) {
  // One server per data folder; `restore` waits for none to be running.
  const lock = options.lock ?? holdLock(options.dir);
  if (!lock)
    throw new UserError(
      'Another server is using this data folder.',
      'Stop it first, or start this one with another --dir.',
    );
  const db = openDb(options.dir);
  try {
    forgetWords(db);
  } catch (error) {
    // A full disk, say. The server works without it, and the next start tries again.
    process.stderr.write(
      `mypi server: what was deleted before is not wiped yet: ${errorMessage(error)}\n`,
    );
  }
  if (options.name) setMeta(db, 'name', options.name);
  if (options.url) setMeta(db, 'url', options.url.replace(/\/+$/, ''));
  const tls = !!(options.cert && options.key);
  const platform = createPlatform({
    db,
    tls,
    mode: options.mode,
    url: options.url,
    signup: options.signup,
    github: options.github,
    fetch: options.fetch,
    dir: options.dir,
    githubEnv: options.githubEnv,
    assets: options.assets,
    installUrl: options.installUrl,
    clientRelease: options.clientRelease,
    clientDownload: options.clientDownload,
    trustProxy: options.trustProxy,
    ipHeader: options.ipHeader,
    oldestApi: options.oldestApi,
    remote: options.remote,
    filesFrom: options.filesFrom,
    expertsFrom: options.expertsFrom,
  });
  const { ctx, handler } = platform;
  let closing = false;
  const failed = (error: unknown) =>
    void process.stderr.write(`mypi server: ${String((error as Error)?.stack ?? error)}\n`);
  const answer = (req: IncomingMessage, res: ServerResponse) => {
    if (closing) res.setHeader('connection', 'close');
    // One request never stops the server for everyone: what nobody caught ends with that request (0.35.3),
    // and what is written to an answer after its end is a line in the log (0.35.4).
    res.on('error', failed);
    handler(req, res).catch((error: unknown) => {
      failed(error);
      res.destroy();
    });
  };
  const server = tls
    ? createHttps({ cert: readFileSync(options.cert!), key: readFileSync(options.key!) }, answer)
    : createHttp(answer);
  // A computer's answer to a remote call can be 4 MB; give a slow uplink time to send it.
  server.requestTimeout = 120_000;
  // Behind a proxy that keeps connections open longer, close idle ones later than it does: a
  // connection Node closes while the proxy sends on it turns into a 502.
  server.keepAliveTimeout = options.keepAlive ?? 5_000;
  server.headersTimeout = Math.max(15_000, server.keepAliveTimeout + 1_000);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    if (options.fd !== undefined) server.listen({ fd: options.fd }, resolve);
    else server.listen(options.port ?? 8420, options.host ?? '127.0.0.1', resolve);
  });
  // From here on: a connection the system could not hand over. The server stays for all others.
  server.on('error', failed);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : (options.port ?? 8420);
  // Daily copies stay next to the data; `backupTo` adds a second place (another disk).
  // `missingOnly`: at start, copy only where today's copy is not there yet.
  const backup = async (missingOnly = false) => {
    // Nobody is here yet: an empty copy would only look like one.
    if (missingOnly && !db.prepare('SELECT 1 FROM users LIMIT 1').get()) return null;
    const made: (string | null)[] = [];
    const targets = [join(options.dir, 'backups'), ...(options.backupTo ?? [])];
    const today = `server-${new Date().toISOString().slice(0, 10)}.sqlite`;
    const states = new Map(
      (getMeta<BackupState[]>(db, 'backups') ?? []).map((state) => [state.target, state]),
    );
    for (const [i, target] of targets.entries()) {
      const copy = join(target, today);
      if (missingOnly && existsSync(copy)) {
        made.push(copy);
        states.set(target, { target, ok: true, at: statSync(copy).mtimeMs });
        continue;
      }
      const result = await snapshot(db, target, COPY_DAYS.daily, 'server', i === 0).catch(
        (error: unknown) => {
          const message = errorMessage(error);
          process.stderr.write(`mypi server: backup to ${target} failed: ${message}\n`);
          const before = states.get(target);
          states.set(target, {
            target,
            ok: false,
            at: Date.now(),
            error: message,
            lastCopy: before?.ok ? before.at : before?.lastCopy,
          });
          void alert(`${settings(db).name}: the daily copy to ${target} failed. ${message}`);
          return null;
        },
      );
      if (result) states.set(target, { target, ok: true, at: Date.now() });
      made.push(result);
    }
    // A disk that gets short is said before it matters: past this, nobody new comes in (room.ts).
    const free = ctx.free();
    if (ctx.mode === 'cloud' && free < neededForNew(ctx))
      void alert(
        `MyPi Cloud: ${megabytes(free)} are free on the disk of the data. New accounts wait until there is more.`,
      );
    // Copies keep what people deleted, so none stays longer than the privacy page says.
    for (const [i, target] of targets.entries()) if (made[i]) forgetOldCopies(target);
    // Shown on the operator page, so a failing second copy does not go unseen for days.
    setMeta(
      db,
      'backups',
      [...states.values()].filter((s) => targets.includes(s.target)),
    );
    return made[0] ?? null;
  };
  const alert = async (line: string) => {
    if (!options.alertUrl) return;
    await fetch(options.alertUrl, {
      method: 'POST',
      body: line,
      signal: AbortSignal.timeout(10_000),
    }).catch((error: unknown) =>
      process.stderr.write(`mypi server: the alert did not go: ${errorMessage(error)}\n`),
    );
  };
  const daily = setInterval(() => void backup(), 86_400_000);
  daily.unref();
  return {
    ctx,
    port,
    url:
      settings(db).url ||
      `${tls ? 'https' : 'http'}://${options.host && options.host !== '0.0.0.0' ? options.host : '127.0.0.1'}:${port}`,
    backup,
    /**
     * Stop gracefully: take no new connections, end the event streams (clients reconnect), let
     * requests in flight finish, close the rest after `drain` ms, then close the database. With
     * socket activation, systemd keeps the listening socket, so new connections wait for the next
     * process instead of failing.
     */
    async close() {
      clearInterval(daily);
      closing = true;
      if (options.announce) await new Promise((r) => setTimeout(r, options.announce));
      const drained = new Promise<void>((resolve) => server.close(() => resolve()));
      platform.close();
      server.closeIdleConnections();
      const idle = setInterval(() => server.closeIdleConnections(), 100);
      const cap = setTimeout(() => server.closeAllConnections(), options.drain ?? 10_000);
      await drained;
      clearInterval(idle);
      clearTimeout(cap);
      db.close();
      lock.release();
    },
  };
}
