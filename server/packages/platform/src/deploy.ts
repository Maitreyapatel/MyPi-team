// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Updating a running MyPi Cloud on one machine, with a way back.
//
// Layout (the runbook's): HOME/releases/<release>/ holds each unpacked release, HOME/current
// points at the one that runs, HOME/previous at the one before. systemd runs the service from
// HOME/current; its socket unit keeps the port open across restarts.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { copyFor, GAVE_BACK, restoreFrom } from './db.js';
import { freeBytes, UserError } from './lib.js';

export interface ReleaseInfo {
  name: string;
  version: string;
  /** The database schema this release brings the data to, and the oldest it may share it with. */
  schema?: number;
  compat?: number;
  features?: string[];
  node?: string;
}
/** What deploy needs from the machine; tests pass stand-ins. */
export interface Machine {
  /** systemctl --user ACTION UNIT... */
  systemctl(action: 'restart' | 'start' | 'stop' | 'reset-failed', ...units: string[]): void;
  /** The version /health reports, or null when it does not answer. */
  health(): Promise<string | null>;
  /** How often systemd restarted the unit after a failure (it only grows). */
  restarts?(unit: string): number;
  /** Wait this long (ms). */
  sleep(ms: number): Promise<void>;
  /** Unpack an archive into a folder. */
  unpack(archive: string, into: string): void;
  /** release.json inside an archive. */
  releaseOf(archive: string): ReleaseInfo;
}
export interface DeployOptions {
  home: string;
  /** The server's data folder (for restoring the copy a failed upgrade made). */
  data: string;
  service: string;
  /** How long to wait for /health to report the expected version (ms). */
  wait?: number;
  say: (line: string) => void;
}
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const link = (path: string) => (existsSync(path) ? readlinkSync(path) : null);
/** Point `name` at `target` in one step (a new link, then rename over the old). */
function pointAt(home: string, name: string, target: string) {
  const tmp = join(home, `.${name}.${process.pid}`);
  rmSync(tmp, { force: true });
  symlinkSync(target, tmp);
  renameSync(tmp, join(home, name));
}
/**
 * Wait for /health to report `version`. Give up early once systemd had to restart the service:
 * a release that fails to start once is not waited for while the site is down.
 */
async function waitFor(machine: Machine, service: string, version: string, wait: number) {
  const unit = `${service}.service`;
  const before = machine.restarts?.(unit) ?? 0;
  for (let waited = 0; waited <= wait; waited += 1_000) {
    if ((await machine.health()) === version) return true;
    if ((machine.restarts?.(unit) ?? 0) > before) return false;
    await machine.sleep(1_000);
  }
  return false;
}
/** Start the service again after a failure: a start limit also stops the socket unit. */
function revive(machine: Machine, service: string) {
  // Only clears a failed state. systemd refuses it for a unit it has unloaded (a clean stop).
  try {
    machine.systemctl('reset-failed', `${service}.service`, `${service}.socket`);
  } catch {
    /* nothing to clear */
  }
  machine.systemctl('start', `${service}.socket`);
  machine.systemctl('restart', `${service}.service`);
}
/**
 * Go back to the release in HOME/previous. When that release cannot use the data (a newer one
 * moved it on), put back the copy the newer server made before it migrated, taken after `since`.
 */
export async function rollback(
  machine: Machine,
  options: DeployOptions,
  since = 0,
): Promise<{ version: string; restored: string | null }> {
  const { home, service, say } = options;
  const previous = link(join(home, 'previous'));
  if (!previous) throw new UserError('There is no previous release to go back to.');
  const info = {
    ...(JSON.parse(readFileSync(join(previous, 'release.json'), 'utf8')) as ReleaseInfo),
    name: basename(previous),
  };
  if (!info.features?.includes('socket-activation'))
    throw new UserError(
      `${info.name} predates socket activation, so it cannot simply take over.`,
      'Follow "Going back before 0.15.2" in docs/runbook.md.',
    );
  const current = link(join(home, 'current'));
  pointAt(home, 'current', previous);
  if (current) pointAt(home, 'previous', current);
  say(`Switched back to ${info.name}.`);
  revive(machine, service);
  if (await waitFor(machine, service, info.version, options.wait ?? 60_000))
    return { version: info.version, restored: null };
  // The older release did not come up. If a migration happened since the deploy started, the
  // data may have moved past it: put back the copy taken before that migration.
  const copy = copyFor(options.data, info.schema, since);
  if (!copy)
    throw new UserError(
      `${info.name} does not answer, and there is no copy from this upgrade to restore.`,
      `Look at: journalctl --user -u ${service}`,
    );
  say(`${info.name} does not answer; restoring ${basename(copy)}.`);
  machine.systemctl('stop', `${service}.socket`, `${service}.service`);
  try {
    const { gaveBack } = restoreFrom(options.data, copy);
    if (gaveBack) say([...GAVE_BACK, `The reason: ${gaveBack}`].join('\n'));
  } finally {
    // Never leave the port closed, even when the restore failed.
    revive(machine, service);
  }
  if (!(await waitFor(machine, service, info.version, options.wait ?? 60_000)))
    throw new UserError(
      `${info.name} still does not answer after the restore.`,
      `Look at: journalctl --user -u ${service}`,
    );
  return { version: info.version, restored: copy };
}
/**
 * Install ARCHIVE and switch to it. On any failure, go back to the release that ran before.
 * Steps: check the checksum and release.json, check free space, unpack beside the others, keep
 * the old release's dashboard files (open tabs still load them), switch `current` in one step,
 * restart the service only (the socket keeps listening), and wait for /health to report it.
 */
export async function deploy(
  machine: Machine,
  archive: string,
  options: DeployOptions,
): Promise<{ version: string; rolledBack: boolean }> {
  const { home, service, say } = options;
  const started = Date.now();
  const sum = `${archive}.sha256`;
  if (!existsSync(archive) || !existsSync(sum))
    throw new UserError(`${archive} and its .sha256 file are both needed.`);
  if (readFileSync(sum, 'utf8').split(/\s+/)[0] !== sha256(archive))
    throw new UserError(`${basename(archive)} does not match its checksum.`);
  const info = machine.releaseOf(archive);
  if (!info.features?.includes('socket-activation'))
    throw new UserError(`${info.name} cannot run under the socket unit (it predates 0.15.2).`);
  const releases = join(home, 'releases');
  const target = join(releases, info.name);
  if (freeBytes(home) < statSync(archive).size * 4 + 50_000_000)
    throw new UserError(`Not enough free disk space in ${home} to unpack ${info.name}.`);
  if (existsSync(target)) say(`${info.name} is already unpacked; using it.`);
  else machine.unpack(archive, releases);
  const current = link(join(home, 'current'));
  const before = link(join(home, 'previous'));
  if (current && resolve(current) === resolve(target))
    throw new UserError(`${info.name} is already the running release.`);
  // Keep the previous dashboard's files: a tab opened before the switch may still ask for them.
  const oldAssets = current ? join(current, 'app', 'dashboard', 'assets') : null;
  const newAssets = join(target, 'app', 'dashboard', 'assets');
  if (oldAssets && existsSync(oldAssets) && existsSync(newAssets))
    for (const name of readdirSync(oldAssets))
      if (!existsSync(join(newAssets, name)))
        cpSync(join(oldAssets, name), join(newAssets, name), { recursive: true });
  if (current) pointAt(home, 'previous', current);
  pointAt(home, 'current', target);
  say(`Switched to ${info.name}; restarting ${service}.`);
  machine.systemctl('restart', `${service}.service`);
  if (await waitFor(machine, service, info.version, options.wait ?? 60_000)) {
    prune(home);
    say(`${info.name} is running.`);
    return { version: info.version, rolledBack: false };
  }
  say(`${info.name} did not report healthy in time; going back.`);
  if (!current) throw new UserError('There was no release before this one to go back to.');
  try {
    await rollback(machine, options, started);
  } finally {
    // A failed deploy leaves things as they were: `previous` never points at the broken release.
    if (before) pointAt(home, 'previous', before);
    else rmSync(join(home, 'previous'), { force: true });
  }
  say(`Back on the release that ran before; ${info.name} stays unpacked in ${releases}.`);
  return { version: info.version, rolledBack: true };
}
/** Keep the running release, the one before it, and the newest other one; delete the rest. */
export function prune(home: string, keep = 3) {
  const releases = join(home, 'releases');
  const kept = new Set(
    [link(join(home, 'current')), link(join(home, 'previous'))]
      .filter(Boolean)
      .map((p) => resolve(p!)),
  );
  const others = readdirSync(releases)
    .map((name) => join(releases, name))
    .filter((path) => !kept.has(resolve(path)))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const path of others.slice(Math.max(0, keep - kept.size)))
    rmSync(path, { recursive: true, force: true });
}
/** The real machine: systemctl --user, /health over http, tar. */
export function realMachine(healthUrl: string): Machine {
  return {
    systemctl(action, ...units) {
      // reset-failed complains about units systemd unloaded; that is not worth showing.
      const errors = action === 'reset-failed' ? 'ignore' : 'inherit';
      execFileSync('systemctl', ['--user', action, ...units], {
        stdio: ['ignore', 'inherit', errors],
      });
    },
    async health() {
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3_000) });
        if (!res.ok) return null;
        return ((await res.json()) as { version?: string }).version ?? null;
      } catch {
        return null;
      }
    },
    restarts(unit) {
      const out = execFileSync(
        'systemctl',
        ['--user', 'show', '-p', 'NRestarts', '--value', unit],
        {
          encoding: 'utf8',
        },
      );
      return Number(out.trim()) || 0;
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    unpack(archive, into) {
      execFileSync('tar', ['-xzf', archive, '-C', into], { stdio: 'inherit' });
    },
    releaseOf(archive) {
      const top = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
        .split('\n')
        .find((n) => /^[^/]+\/release\.json$/.test(n));
      if (!top) throw new UserError(`${basename(archive)} has no release.json.`);
      const info = JSON.parse(
        execFileSync('tar', ['-xzOf', archive, top], { encoding: 'utf8' }),
      ) as ReleaseInfo;
      return { ...info, name: dirname(top) };
    },
  };
}
