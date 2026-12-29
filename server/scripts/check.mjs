// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Everything a change has to pass (`pnpm check`): the copies in vendor/ and the build first, then types, lint,
// format, licenses, docs, words and colours beside the tests. It prints the time of each step and the slowest
// test files.
//   pnpm check            all of it, unless this exact code passed today; only words changed: a short check
//   pnpm check --again    all of it, also when it passed
//   pnpm check:quick      while working: types, and lint, format and tests for what changed. No note, no push
//   pnpm check --rounds N    only the tests, N times over: is one of them unreliable? No note
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  changedHere,
  codeIn,
  passed,
  passedButForWords,
  runRounds,
  runSteps,
  scratch,
  summary,
  testReport,
  testsFor,
  whatFailed,
  writePass,
} from '../vendor/mypi-client/scripts/checks.mjs';
import { appIsBuilt, beside, client } from './check-beside.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const has = (flag) => process.argv.includes(flag);
const { name } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const node = (script, ...args) => ['node', `scripts/${script}`, ...args];
const vitest = (...args) => ['pnpm', 'exec', 'vitest', 'run', ...args];
const began = Date.now();
const at = (when) => new Date(when).toTimeString().slice(0, 5);

const VENDOR = { name: 'copies', run: node('vendor-sync.mjs', '--check') };
const BUILD = { name: 'build', run: ['pnpm', 'build'], after: ['copies'] };
const TYPES = { name: 'types', run: ['pnpm', 'typecheck'] };
const WORDS = [
  { name: 'docs', run: node('check-docs.mjs') },
  { name: 'style', run: node('check-style.mjs') },
];
// The public copy of this code has none.
const REPO = existsSync(resolve(root, 'tests', 'repository'))
  ? [{ name: 'repository tests', run: ['pnpm', 'test:repo'], after: ['build'] }]
  : [];

function finish(result, tests) {
  summary(result.took, tests, (Date.now() - began) / 1000);
  if (!result.failed.length) return true;
  whatFailed(result);
  process.exitCode = 1;
  return false;
}

/** While working: the tests of what changed. tests/e2e and the app's own tests wait for the full check. */
async function quick() {
  const files = changedHere(root).filter((file) => !file.startsWith('vendor/'));
  const code = files.filter((file) => /\.(ts|tsx|mjs|js)$/.test(file));
  const tests = testsFor(files, { apps: 'tests/platform/', dashboard: 'tests/dashboard/' });
  const report = testReport();
  const steps = [VENDOR, TYPES, ...WORDS];
  // Some tests open the dashboard as it was built. It has types of its own, too.
  const never = !existsSync(resolve(root, 'apps/cloud/dist'));
  const page = code.some((file) => file.startsWith('apps/dashboard/'));
  if (never) steps.push(BUILD);
  else if (page) steps.push({ ...BUILD, run: ['pnpm', '--filter', './apps/dashboard', 'build'] });
  const after = never || page ? ['build'] : [];
  if (code.length) steps.push({ name: 'lint', run: ['pnpm', 'exec', 'eslint', ...code] });
  if (files.length)
    steps.push({
      name: 'format',
      run: ['pnpm', 'exec', 'prettier', '--check', '--ignore-unknown', ...files],
    });
  if (files.some((file) => /^(scripts|bin|ops|tests\/repository)\//.test(file)))
    steps.push(...REPO.map((step) => ({ ...step, after })));
  if (tests.length)
    steps.push({
      name: 'tests',
      live: true,
      after,
      env: { TMPDIR: scratch({ memory: true }) },
      run: vitest(...report.args, '--project=platform', '--project=quiet', ...tests),
    });
  console.log(
    tests.length ? `The tests of what changed: ${tests.join(' ')}` : 'No tests for this.',
  );
  finish(await runSteps(root, steps), report.read(root));
}

/** The programs as they are built: what a release holds, and quicker to start than their sources. */
const programs = (app) => ({ MYPI_TEST_SERVER: 'built', MYPI_TEST_BUILT: app ? '1' : '' });

async function full() {
  const code = codeIn(root);
  const companions = beside();
  const before = !has('--again') && code.clean && passed(name, code.tree, companions);
  if (before) {
    console.log(
      `This exact code passed the full check at ${at(before.at)}. \`pnpm check --again\` runs it once more.`,
    );
    return;
  }
  const words = !has('--again') && passedButForWords(root, name, companions);
  const report = testReport();
  const format = { name: 'format', run: ['pnpm', 'format:check'] };
  const licenses = { name: 'licenses', run: ['pnpm', 'licenses:check'], after: ['build'] };
  const built = companions.app !== null && appIsBuilt();
  if (words)
    console.log(`Only words changed since the full check at ${at(words.at)}: a short check.`);
  else if (companions.app !== null && !built)
    console.log(
      `The app in ${client} is not built from what lies there now, so its tests start from the sources. \`pnpm build\` there makes them quicker.`,
    );
  const tests = {
    name: 'tests',
    live: true,
    after: ['build'],
    // The database flushes every change, so its files lie in memory where there is room.
    env: { ...programs(built), TMPDIR: scratch({ memory: true }) },
    run: vitest(...report.args),
  };
  const steps = words
    ? [VENDOR, BUILD, format, licenses, ...WORDS, ...REPO]
    : [
        ...[
          VENDOR,
          BUILD,
          TYPES,
          { name: 'lint', run: ['pnpm', 'lint'] },
          format,
          licenses,
          ...WORDS,
        ],
        ...[{ name: 'colours', run: ['pnpm', 'check:colours'] }, ...REPO, tests],
      ];
  const result = await runSteps(root, steps);
  const seen = report.read(root);
  if (!finish(result, seen)) return;
  const now = codeIn(root);
  if (!code.clean || !now.clean || now.tree !== code.tree) {
    console.log('The folder holds changes that are not committed, so this pass is not noted.');
    return;
  }
  writePass(name, {
    ...code,
    with: companions,
    at: Date.now(),
    // A pass for words alone counts as long as the full one it stands on.
    ...(words ? { full: words.at } : {}),
    seconds: Math.round((Date.now() - began) / 1000),
    tests: seen && { passed: seen.passed, skipped: seen.skipped },
  });
}
const rounds = process.argv.indexOf('--rounds');
if (rounds > 0) {
  const env = programs(beside().app !== null && appIsBuilt());
  const run = (args) => vitest(...args);
  if (!(await runRounds(root, Number(process.argv[rounds + 1]), { env, run, memory: true })))
    process.exitCode = 1;
} else await (has('--quick') ? quick() : full());
