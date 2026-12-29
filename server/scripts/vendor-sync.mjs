#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Copy the public pieces this repository builds on from a MyPi checkout into vendor/, and record
// exactly what was copied in vendor/lock.json.
//
//   node scripts/vendor-sync.mjs                 copy from MYPI_CLIENT_DIR (default ../MyPi), as it is
//   node scripts/vendor-sync.mjs --tag v0.14.0   copy, and insist the checkout is that tag, clean
//   node scripts/vendor-sync.mjs --check         compare vendor/ with the lock (no copying)
//   node scripts/vendor-sync.mjs --check --strict  also insist the lock names a clean tag (for main)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) =>
  args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined;
const client = resolve(root, process.env.MYPI_CLIENT_DIR ?? '../MyPi');
const lockFile = join(root, 'vendor', 'lock.json');

/** What is copied: a folder of the client, and where it lands under vendor/. */
const SETS = [
  // The license of all this, MIT: its text goes wherever a copy goes (0.35.5).
  { from: 'LICENSE', to: 'mypi-client/LICENSE' },
  { from: 'LICENSE', to: 'mypi-protocol/LICENSE' },
  { from: 'packages/protocol/src', to: 'mypi-protocol/src' },
  // The page's Evidence section imports the card's words by relative path (0.33), so the protocol
  // also sits where the page expects it, beside the page as in the client.
  { from: 'packages/protocol/src', to: 'mypi-client/packages/protocol/src' },
  // The client's page, run here as each computer's page (its theme and display helpers are the
  // dashboard's too), at the same paths as in the client so its relative imports hold.
  { from: 'apps/web/src', to: 'mypi-client/apps/web/src' },
  { from: 'apps/web/public/licenses', to: 'mypi-client/apps/web/public/licenses' },
  // The theme script every page loads before its stylesheet (the dashboard's `publicDir`).
  { from: 'apps/web/public/assets', to: 'mypi-client/apps/web/public/assets' },
  // The types the page imports (types only: nothing of the client's runtime comes along).
  { from: 'packages/shared/src/types.ts', to: 'mypi-client/packages/shared/src/types.ts' },
  {
    from: 'packages/shared/src/research-types.ts',
    to: 'mypi-client/packages/shared/src/research-types.ts',
  },
  // The words for run states and attempt results: pure, and imported by the page by relative path.
  { from: 'packages/shared/src/words.ts', to: 'mypi-client/packages/shared/src/words.ts' },
  // Get started's six steps, so the dashboard says them in the same words (types-only imports).
  {
    from: 'packages/shared/src/quickstart.ts',
    to: 'mypi-client/packages/shared/src/quickstart.ts',
  },
  // The user guides, served at /docs and in each computer's Help (the order lives in the apps).
  { from: 'docs/user', to: 'mypi-client/docs/user' },
  // The colour check (`pnpm check:colours`): the dashboard's own CSS uses only the client's tokens.
  { from: 'scripts/check-colours.mjs', to: 'mypi-client/scripts/check-colours.mjs' },
  // What `pnpm check` is made of: steps beside each other, and the note that this exact code passed.
  { from: 'scripts/checks.mjs', to: 'mypi-client/scripts/checks.mjs' },
];
/** Every file under a path, in a stable order (a file is a list of one). */
export function walk(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  return readdirSync(path)
    .sort()
    .flatMap((name) => walk(join(path, name)));
}
const hashes = () =>
  Object.fromEntries(
    SETS.flatMap((set) => walk(join(root, 'vendor', set.to))).map((file) => [
      relative(join(root, 'vendor'), file),
      createHash('sha256').update(readFileSync(file)).digest('hex'),
    ]),
  );
const git = (...a) =>
  execFileSync('git', ['-C', client, ...a], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
const fail = (message) => {
  process.stderr.write(`vendor: ${message}\n`);
  process.exit(1);
};

// Imported by its test: only the walk is needed there.
const main = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (main && flag('check')) {
  if (!existsSync(lockFile)) fail('vendor/lock.json is missing. Run `pnpm vendor:sync`.');
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
  const now = hashes();
  const changed = [...new Set([...Object.keys(lock.files), ...Object.keys(now)])].filter(
    (file) => lock.files[file] !== now[file],
  );
  if (changed.length)
    fail(
      `these copies differ from the lock (edit them in MyPi, then sync):\n  ${changed.join('\n  ')}`,
    );
  if (flag('strict') && (!lock.source.tag || lock.source.dirty))
    fail('the lock points at a working tree, not a tag. Run `pnpm vendor:sync --tag vX.Y.Z`.');
  process.stdout.write(
    `vendor: ${Object.keys(now).length} files match ${lock.source.tag ?? lock.source.commit}\n`,
  );
  process.exit(0);
}

if (main) sync();
function sync() {
  if (!existsSync(join(client, 'packages', 'protocol')))
    fail(`no MyPi checkout at ${client} (set MYPI_CLIENT_DIR).`);
  const tag = value('tag') ?? null;
  const dirty = git('status', '--porcelain', '--', ...SETS.map((s) => s.from)) !== '';
  let commit = null;
  try {
    commit = git('rev-parse', 'HEAD');
  } catch {
    // a checkout with no commits yet
  }
  if (tag) {
    if (git('rev-parse', `${tag}^{commit}`) !== commit)
      fail(`${client} is not at ${tag}. Check it out first.`);
    if (dirty) fail(`${client} has uncommitted changes in the copied folders.`);
  }
  for (const set of SETS) {
    const target = join(root, 'vendor', set.to);
    rmSync(target, { recursive: true, force: true });
    if (!existsSync(join(client, set.from))) continue;
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(client, set.from), target, { recursive: true });
  }
  writeFileSync(
    lockFile,
    `${JSON.stringify({ source: { repo: 'Maitreyapatel/MyPi', tag, commit, dirty }, files: hashes() }, null, 2)}\n`,
  );
  process.stdout.write(
    `vendor: copied from ${client} at ${tag ?? commit?.slice(0, 12) ?? 'a tree without commits'}${dirty ? ' (with uncommitted changes)' : ''}\n`,
  );
}
