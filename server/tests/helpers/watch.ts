// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A watch that got worse on a real computer (client 0.31, ADR 0010 there). The repository gets a
// spec whose metric prints the number in value.txt, and a watch of it on its branch. The first
// measurement learns the noise; a commit that makes the number clearly worse trips it. No model is
// called, and the computer's own service measures, in clean copies of the repository.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { mypi, type Env } from './cli.js';
import { git } from './tmp.js';

// Each copy counts its own runs, so the noise is the same fixed sequence every time.
const METRIC = `const fs = require('fs');
const n = fs.existsSync('.runs') ? Number(fs.readFileSync('.runs', 'utf8')) : 0;
fs.writeFileSync('.runs', String(n + 1));
const noise = [0, 1, -1, 0.5, -0.5][n % 5];
console.log(JSON.stringify({ latency_ms: Number(fs.readFileSync('value.txt', 'utf8')) + noise }));
`;
const SPEC = `# Goal
Keep the latency low.

# Metric
command: node metric.js
parse: json:latency_ms
direction: minimize

# Scope
editable: value.txt
read-only: metric.js
`;
/** A watch as `mypi research watches --json` lists it (the fields used here). */
export interface WatchSeen {
  id: string;
  name: string;
  state: string;
  measuring: boolean;
  lastCommit: string | null;
  trippedCommit: string | null;
  investigation: string | null;
}
export const watchesOn = async (env: Env, repo: string) =>
  JSON.parse(await mypi(env, repo, 'research', 'watches', '--json')) as WatchSeen[];
/** The watch named `name` once it has measured `commit` and let go. */
async function measured(env: Env, repo: string, name: string, commit: string) {
  let seen: WatchSeen[] = [];
  for (let i = 0; i < 480; i++) {
    seen = await watchesOn(env, repo);
    const watch = seen.find((w) => w.name === name);
    if (watch && watch.lastCommit === commit && !watch.measuring) return watch;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the watch did not measure ${commit}: ${JSON.stringify(seen)}`);
}
async function commit(repo: string, files: Record<string, string>, message: string) {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(repo, name)), { recursive: true });
    await writeFile(join(repo, name), content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}
/**
 * Watch the spec `name` in `repo` on the computer `env` runs, then make it clearly worse: the
 * watch trips. Returns the watch that got worse.
 */
export async function tripWatch(env: Env, repo: string, name = 'speed'): Promise<WatchSeen> {
  const good = await commit(
    repo,
    {
      'metric.js': METRIC,
      'value.txt': '100\n',
      '.gitignore': '.runs\n',
      [`.mypi/research/${name}.md`]: SPEC,
    },
    'add a latency check',
  );
  // Its first measurement is now: it learns the value and the noise.
  await mypi(env, repo, 'research', 'watch', name);
  await measured(env, repo, name, good);
  const bad = await commit(repo, { 'value.txt': '130\n' }, 'take the slower path');
  await mypi(env, repo, 'research', 'watch', name, '--now');
  const watch = await measured(env, repo, name, bad);
  if (watch.state !== 'tripped' || watch.trippedCommit !== bad)
    throw new Error(`the watch did not trip on ${bad}: ${JSON.stringify(watch)}`);
  return watch;
}
