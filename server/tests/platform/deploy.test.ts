// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deploy, realMachine, rollback, type Machine } from '../../packages/platform/src/deploy.js';
import { tempDir } from '../helpers/tmp.js';

// `mypi-cloud deploy`: switch releases in one step, and go back on its own when the new one does
// not come up, restoring the copy a migration made when the old release cannot use the data.
const fixture = fileURLToPath(new URL('../fixtures/server-0.15.1.sqlite', import.meta.url));
let dir: { path: string; cleanup: () => Promise<void> };
let home: string;
let data: string;
const lines: string[] = [];
beforeEach(async () => {
  dir = await tempDir();
  home = join(dir.path, 'mypi-cloud');
  data = join(dir.path, 'data');
  mkdirSync(join(home, 'releases'), { recursive: true });
  mkdirSync(data, { recursive: true });
  copyFileSync(fixture, join(data, 'server.sqlite'));
  release('mypi-cloud-1.0.0', '1.0.0', ['old-1.js']);
  symlinkSync(join(home, 'releases', 'mypi-cloud-1.0.0'), join(home, 'current'));
  lines.length = 0;
});
afterEach(() => dir.cleanup());
/** An unpacked release with a dashboard asset or two. */
function release(
  name: string,
  version: string,
  assets: string[],
  features = ['socket-activation'],
) {
  const top = join(home, 'releases', name);
  mkdirSync(join(top, 'app', 'dashboard', 'assets'), { recursive: true });
  writeFileSync(join(top, 'release.json'), JSON.stringify({ name, version, schema: 2, features }));
  for (const a of assets) writeFileSync(join(top, 'app', 'dashboard', 'assets', a), a);
  return top;
}
/** A release archive with its .sha256, as `release.mjs pack` makes it. */
function archive(name: string, version: string, features = ['socket-activation']) {
  const stage = join(dir.path, 'stage');
  mkdirSync(join(stage, name, 'app', 'dashboard', 'assets'), { recursive: true });
  writeFileSync(join(stage, name, 'release.json'), JSON.stringify({ name, version, features }));
  writeFileSync(join(stage, name, 'app', 'dashboard', 'assets', 'new-2.js'), 'new');
  const file = join(dir.path, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', file, '-C', stage, name]);
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(`${file}.sha256`, `${sum}  ${name}.tar.gz\n`);
  return file;
}
/** A stand-in for systemd and /health: "running" is whatever `current` points at. */
function machine(
  opts: { broken?: string[]; needsRestore?: string; halfway?: boolean; restarting?: boolean } = {},
) {
  const calls: string[] = [];
  let healthCalls = 0;
  const running = () => {
    const info = JSON.parse(readFileSync(join(home, 'current', 'release.json'), 'utf8'));
    return info.version as string;
  };
  const real = realMachine('http://127.0.0.1:9/health');
  const m: Machine & { calls: string[]; readonly healthCalls: number } = {
    calls,
    systemctl(action, ...units) {
      calls.push(`${action} ${units.join(' ')}`);
      // systemd unloads cleanly stopped units, then refuses reset-failed for them.
      if (action === 'reset-failed' && calls.some((c) => c.startsWith('stop ')))
        throw new Error('Unit not loaded.');
      // The new release migrates the data before it fails: it leaves its copy behind.
      if (action === 'restart' && opts.needsRestore && running() !== opts.needsRestore) {
        mkdirSync(join(data, 'backups'), { recursive: true });
        copyFileSync(fixture, join(data, 'backups', `server-before-v2-${Date.now()}.sqlite`));
        // An upgrade that failed half-way leaves a later copy the old release cannot open.
        if (opts.halfway) {
          const later = join(data, 'backups', `server-before-v3-${Date.now()}.sqlite`);
          copyFileSync(fixture, later);
          const db = new DatabaseSync(later);
          db.exec('PRAGMA user_version=3');
          db.close();
          utimesSync(later, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
        }
      }
    },
    restarts: () => (opts.restarting ? healthCalls : 0),
    get healthCalls() {
      return healthCalls;
    },
    async health() {
      healthCalls++;
      const version = running();
      if (opts.broken?.includes(version)) return null;
      if (opts.needsRestore === version) {
        const db = new DatabaseSync(join(data, 'server.sqlite'), { readOnly: true });
        const restored = db.prepare("SELECT 1 FROM meta WHERE key = 'restored'").get();
        db.close();
        if (!restored) return null;
      }
      return version;
    },
    sleep: async () => {},
    unpack: real.unpack,
    releaseOf: real.releaseOf,
  };
  return m;
}
const options = () => ({
  home,
  data,
  service: 'mypi-cloud',
  wait: 3_000,
  say: (l: string) => void lines.push(l),
});
const current = () => readlinkSync(join(home, 'current'));
const previous = () => readlinkSync(join(home, 'previous'));

describe('deploy', () => {
  it('switches in one step, restarts only the service, and keeps the old dashboard files', async () => {
    const m = machine();
    const done = await deploy(m, archive('mypi-cloud-1.1.0', '1.1.0'), options());
    expect(done).toEqual({ version: '1.1.0', rolledBack: false });
    expect(current()).toMatch(/mypi-cloud-1\.1\.0$/);
    expect(previous()).toMatch(/mypi-cloud-1\.0\.0$/);
    expect(m.calls).toEqual(['restart mypi-cloud.service']);
    const assets = join(home, 'current', 'app', 'dashboard', 'assets');
    expect(existsSync(join(assets, 'new-2.js')) && existsSync(join(assets, 'old-1.js'))).toBe(true);
  });

  it('refuses an archive that fails its checksum or predates socket activation', async () => {
    const bad = archive('mypi-cloud-1.1.0', '1.1.0');
    writeFileSync(`${bad}.sha256`, `${'0'.repeat(64)}  x\n`);
    await expect(deploy(machine(), bad, options())).rejects.toThrow('does not match its checksum');
    const old = archive('mypi-cloud-0.15.1', '0.15.1', []);
    await expect(deploy(machine(), old, options())).rejects.toThrow('predates 0.15.2');
    expect(current()).toMatch(/mypi-cloud-1\.0\.0$/);
  });

  it('goes back on its own when the new release does not come up', async () => {
    const m = machine({ broken: ['1.1.0'] });
    const done = await deploy(m, archive('mypi-cloud-1.1.0', '1.1.0'), options());
    expect(done.rolledBack).toBe(true);
    expect(current()).toMatch(/mypi-cloud-1\.0\.0$/);
    // `previous` is as it was (none), never the broken release.
    expect(() => readlinkSync(join(home, 'previous'))).toThrow();
    expect(m.calls).toEqual([
      'restart mypi-cloud.service',
      'reset-failed mypi-cloud.service mypi-cloud.socket',
      'start mypi-cloud.socket',
      'restart mypi-cloud.service',
    ]);
  });

  it('restores the copy the failed upgrade made when the old release cannot use the data', async () => {
    release('mypi-cloud-0.9.0', '0.9.0', []);
    symlinkSync(join(home, 'releases', 'mypi-cloud-0.9.0'), join(home, 'previous'));
    const m = machine({ broken: ['1.1.0'], needsRestore: '1.0.0' });
    const done = await deploy(m, archive('mypi-cloud-1.1.0', '1.1.0'), options());
    expect(current()).toMatch(/mypi-cloud-1\.0\.0$/);
    expect(previous()).toMatch(/mypi-cloud-0\.9\.0$/);
    expect(done.rolledBack).toBe(true);
    expect(m.calls.slice(m.calls.indexOf('stop mypi-cloud.socket mypi-cloud.service'))).toEqual([
      'stop mypi-cloud.socket mypi-cloud.service',
      'reset-failed mypi-cloud.service mypi-cloud.socket',
      'start mypi-cloud.socket',
      'restart mypi-cloud.service',
    ]);
    expect(lines.some((l) => /restoring server-before-v2-/.test(l))).toBe(true);
    const db = new DatabaseSync(join(data, 'server.sqlite'), { readOnly: true });
    expect(db.prepare("SELECT 1 FROM meta WHERE key = 'restored'").get()).toBeTruthy();
    db.close();
  });

  it('restores the copy the old release can open, not one taken half-way', async () => {
    const m = machine({ broken: ['1.1.0'], needsRestore: '1.0.0', halfway: true });
    await deploy(m, archive('mypi-cloud-1.1.0', '1.1.0'), options());
    const restored = lines.find((l) => l.includes('restoring'));
    expect(restored).toMatch(/restoring server-before-v2-/);
  });

  it('stops waiting as soon as systemd had to restart the new release', async () => {
    const m = machine({ broken: ['1.1.0'], restarting: true });
    await deploy(m, archive('mypi-cloud-1.1.0', '1.1.0'), { ...options(), wait: 60_000 });
    expect(current()).toMatch(/mypi-cloud-1\.0\.0$/);
    expect(m.healthCalls).toBeLessThan(10);
  });

  it('rollback refuses to hand the socket to a release that predates it', async () => {
    release('mypi-cloud-0.15.1', '0.15.1', [], []);
    symlinkSync(join(home, 'releases', 'mypi-cloud-0.15.1'), join(home, 'previous'));
    await expect(rollback(machine(), options())).rejects.toThrow('predates socket activation');
    expect(current()).toMatch(/mypi-cloud-1\.0\.0$/);
  });
});
