// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A local MyPi Cloud with demo data, for working on the dashboard.
//
//   pnpm build && node scripts/dev-seed.mjs [--port 8787] [--dir .local/dev-seed] [--github]
//
// It starts the built platform in cloud mode with a scratch data folder (emptied on every start),
// makes two people, a team, a private and a team project with notes, a research result and
// comments, and prints how to sign in. The folder is under .local/, which git ignores: a database
// never belongs in the repository.
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
};
const port = Number(arg('port', '8787'));
const dir = resolve(root, arg('dir', '.local/dev-seed'));
const assets = join(root, 'apps', 'dashboard', 'dist');
const built = join(root, 'packages', 'platform', 'dist', 'index.js');
if (!existsSync(built) || !existsSync(join(assets, 'index.html'))) {
  console.error('Build first: pnpm build');
  process.exit(1);
}
if (!dir.startsWith(join(root, '.local') + '/')) {
  // The folder is deleted below; keep that to the ignored scratch area.
  console.error('Choose a data folder under .local/');
  process.exit(1);
}
const { startServer, createCode, createUser, provision, issueToken, createTeam, joinTeam } =
  await import(built);

await rm(dir, { recursive: true, force: true });
const base = `http://127.0.0.1:${port}`;
const server = await startServer({
  // The home page shows the two lines that set up a computer; this one is only an example.
  installUrl: arg('install-url', 'https://cloud.example.com/install.sh'),
  dir,
  port,
  name: 'MyPi Cloud (demo)',
  mode: 'cloud',
  url: base,
  assets,
  // Made-up keys: they only make the "Connect GitHub" button show.
  ...(process.argv.includes('--github') ? { github: { id: 'demo', secret: 'demo' } } : {}),
});
const { db } = server.ctx;
const PASSWORD = 'demo-password-1234';
const DAY = 86_400_000;
const ago = (days) => Date.now() - days * DAY;

async function person(name, operator = false) {
  const email = `${name.toLowerCase()}@example.com`;
  const user = await createUser(db, { email, name, password: PASSWORD });
  provision(server.ctx, user);
  if (operator) db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(user.id);
  const { token } = issueToken(db, String(user.id), 'device', `${name}'s laptop`);
  return { id: String(user.id), name, email, token };
}
/** Call the sync API the way a signed-in computer does. */
async function v1(who, method, path, body) {
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${who.token}`,
      'content-type': 'application/json',
      'x-mypi-api': '2',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}
let n = 0;
/** Push changes as one person; every change must be accepted. */
async function push(who, project, ...ops) {
  const { results } = await v1(who, 'POST', 'push', {
    ops: ops.map((op) => ({ opId: `seed-${Date.now()}-${++n}`, project, ...op })),
  });
  const refused = results.find((r) => !r.ok);
  if (refused) throw new Error(`push refused: ${refused.error}`);
}
const note = (uid, text, type, days, extra = {}) => ({
  kind: 'note',
  uid,
  patch: { text, type, status: 'active', source: 'session', learned: ago(days), ...extra },
});
const vote = (who, uid, value) => ({
  kind: 'vote',
  uid: `${uid}:${who.id}`,
  patch: { note: uid, value },
});
const comment = (uid, on, text) => ({ kind: 'comment', uid, patch: { on, text } });

const ann = await person('Ann', true);
const bob = await person('Bob');
const team = createTeam(db, ann.id, 'Lighthouse');
joinTeam(db, String(team.id), bob.id);

const own = await v1(ann, 'POST', 'projects', {
  name: 'dotfiles',
  remote: 'github.com/ann/dotfiles',
});
const shared = await v1(ann, 'POST', 'projects', {
  name: 'lighthouse-api',
  remote: 'github.com/lighthouse/api',
  team: team.id,
});

// Ann's private project: only she sees it.
await push(
  ann,
  own.id,
  note('n_own1', 'Shell aliases live in zsh/aliases.zsh, one topic per file.', 'convention', 12),
  note('n_own2', 'Run `make link` after adding a new dotfile.', 'command', 9),
  note('n_own3', 'The tmux prefix is Ctrl-a, not Ctrl-b.', 'fact', 3, { status: 'pinned' }),
);

// The team project: notes of every kind, from both people.
await push(
  ann,
  shared.id,
  note('n_pnpm', 'Use pnpm 10 for installs. The lockfile is checked in CI.', 'convention', 20, {
    status: 'pinned',
  }),
  note('n_port', 'The API listens on port 8080 in development.', 'fact', 14),
  note(
    'n_auth',
    'Sessions are cookies, not bearer tokens: decided after the March review.',
    'decision',
    11,
  ),
  note('n_old', 'Deploys happen on Fridays.', 'fact', 30),
  note('n_batch', 'Batch size 64 gives the best throughput on the import job.', 'lesson', 2, {
    source: 'research',
  }),
  note('n_legacy', 'The v1 export endpoint is still used by the mobile app.', 'fact', 25, {
    status: 'retired',
  }),
);
await push(
  bob,
  shared.id,
  note('n_test', 'Run `pnpm test --filter api` before pushing.', 'command', 8),
  note('n_flaky', 'The upload test is flaky when run in parallel: run it alone.', 'lesson', 6),
  note('n_cache', 'Responses under 2 KB are not worth caching: measured, no gain.', 'lesson', 1, {
    source: 'research',
  }),
  note('n_deploy', 'Deploys happen on Tuesdays after the standup.', 'fact', 4),
  // Bob's replacement for Ann's old note.
  { kind: 'note', uid: 'n_old', patch: { status: 'superseded', supersededBy: 'n_deploy' } },
  vote(bob, 'n_pnpm', 1),
  vote(bob, 'n_port', -1),
  comment('c_1', 'note:n_port', 'Is this still true after the proxy change?'),
);
// Two edits of one note at once: the first stays, the second is kept beside it as a conflict.
await push(ann, shared.id, {
  kind: 'note',
  uid: 'n_port',
  patch: { text: 'The API listens on port 9090 in development.' },
  before: { text: 'The API listens on port 8080 in development.' },
});
await push(ann, shared.id, {
  kind: 'note',
  uid: 'n_port',
  patch: { text: 'The API listens on port 7070 in development.' },
  before: { text: 'The API listens on port 8080 in development.' },
});
await push(
  ann,
  shared.id,
  vote(ann, 'n_test', 1),
  vote(ann, 'n_flaky', 1),
  comment('c_2', 'note:n_port', 'It moved to 9090 with the proxy. I fixed the note.'),
);

const REPORT = `# Faster imports

The import job was slow because every row opened its own transaction.

## What we tried

| Experiment | Rows per second | Kept |
| --- | --- | --- |
| Baseline | 1200 | |
| One transaction per batch of 64 | 3900 | yes |
| Batch of 256 | 3950 | no: more memory, no real gain |
| Prepared statements | 4480 | yes |

## What changed

- \`src/import/writer.ts\` groups rows into batches of **64**.
- Statements are prepared once per run.

\`\`\`ts
const insert = db.prepare('INSERT INTO rows VALUES (?, ?, ?)');
for (const batch of chunks(rows, 64)) transaction(db, () => batch.forEach((r) => insert.run(...r)));
\`\`\`

## Next

1. Try a bulk loader for files over 1 GB.
2. Measure on the production machine; see [the benchmark notes](https://example.com/bench) [m:12].
`;
const RUN = `${bob.id}:r_imports`;
await push(bob, shared.id, {
  kind: 'run',
  uid: RUN,
  patch: {
    name: 'Faster imports',
    goal: 'Make the nightly import job at least twice as fast without using more memory.',
    state: 'done',
    metric: 'rows_per_second',
    direction: 'maximize',
    baseline: 1200,
    best: 4480,
    experiments: 9,
    kept: ['One transaction per batch of 64 rows', 'Prepare the insert statement once per run'],
    verdict: 'confirmed',
    branch: 'research/faster-imports',
    playbook: [
      {
        section: 'worked',
        text: 'Batching writes: most of the gain came from fewer transactions.',
      },
      { section: 'worked', text: 'Preparing statements once.' },
      { section: 'failed', text: 'Batches of 256: more memory for no measurable gain.' },
      {
        section: 'avoid',
        text: 'Do not disable fsync: it made the numbers look good and lost data.',
      },
    ],
    findings: [
      'Throughput is limited by transaction count, not by row size.',
      'Above 64 rows per batch the gain is within noise.',
    ],
    report: REPORT,
    finished: ago(1),
  },
});
await push(
  ann,
  shared.id,
  comment('c_3', `run:${RUN}`, 'Nice. Does batch 64 hold for wide rows too?'),
);
await push(
  bob,
  shared.id,
  comment('c_4', `run:${RUN}`, 'Yes, up to about 40 columns. I added a finding.'),
);

// A run in progress. Live cards stay only while their author keeps sending them.
const live = () =>
  v1(ann, 'PUT', 'live', {
    project: shared.id,
    uid: `${ann.id}:r_startup`,
    card: {
      name: 'Shorter cold start',
      goal: 'Cut the API cold start time below 400 ms.',
      state: 'running',
      metric: 'cold_start_ms',
      direction: 'minimize',
      baseline: 910,
      best: 640,
      experiments: 5,
      kept: 2,
    },
  }).catch(() => {});
await live();
const beat = setInterval(live, 60_000);

const code = createCode(db, { uses: 5, label: 'demo' });
console.log(`
MyPi Cloud demo is running.

  Dashboard   ${base}/app
  Sign in     ${ann.email}  /  ${PASSWORD}   (Ann: operator, owner of the team Lighthouse)
              ${bob.email}  /  ${PASSWORD}   (Bob: a member of Lighthouse)
  Beta code   ${code}   (for ${base}/signup)
  Data        ${dir}   (emptied on the next start)

Press Ctrl+C to stop.`);
const stop = async () => {
  clearInterval(beat);
  await server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
