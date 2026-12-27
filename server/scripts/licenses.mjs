// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What a release says about its license: the header on our files, LICENSE for this version, and the list
// of what others made that is inside (THIRD_PARTY_NOTICES.md).
//   node scripts/licenses.mjs            write what is missing (after `pnpm build`)
//   node scripts/licenses.mjs --check    only compare: part of `pnpm check`, and of packing a release
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const checking = process.argv.includes('--check');
const read = (path) => readFileSync(join(root, path), 'utf8');
const problems = [];
/** Write a file that is not as it should be, or say so when only checking. */
function hold(path, wanted, say) {
  if (existsSync(join(root, path)) && read(path) === wanted) return;
  if (checking) problems.push(`${path}: ${say} Run \`node scripts/licenses.mjs\`.`);
  else writeFileSync(join(root, path), wanted);
}

// --- The header ------------------------------------------------------------------------------------
const HEADER = [
  'MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.',
  'SPDX-License-Identifier: BUSL-1.1',
];
/** Our own files. `vendor/` is the MyPi app's, under MIT. */
const OURS = ['apps', 'packages', 'scripts', 'tests'];
export function withHeader(path, text) {
  const lines = path.endsWith('.css')
    ? HEADER.map((line) => `/* ${line} */`)
    : HEADER.map((line) => `// ${line}`);
  const start = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0;
  if (text.startsWith(`${lines.join('\n')}\n`, start)) return text;
  return `${text.slice(0, start)}${lines.join('\n')}\n${text.slice(start)}`;
}
/** Every file under our folders: by git, or by looking where there is none (a downloaded copy). */
function ourFiles() {
  try {
    const list = ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...OURS];
    return execFileSync('git', list, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n');
  } catch {
    const walk = (dir) =>
      readdirSync(join(root, dir), { withFileTypes: true })
        .filter((entry) => !['node_modules', 'dist'].includes(entry.name))
        .flatMap((entry) =>
          entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`],
        );
    return OURS.flatMap(walk);
  }
}
function headers() {
  for (const path of ourFiles())
    if (/\.(ts|tsx|mjs|css)$/.test(path) && existsSync(join(root, path)))
      hold(path, withHeader(path, read(path)), 'has no license header.');
}

// --- LICENSE ---------------------------------------------------------------------------------------
/** The Business Source License may not be changed below its fields. This is what it has to be there. */
const STANDARD = 'dc7e1658391c2beb5507ea5781e19a473889ad34961f1bce3b1365a1d4662623';
const standardOf = (text) =>
  createHash('sha256')
    .update(text.slice(text.indexOf('\nNotice\n')).replace(/\s+/g, ' ').trim())
    .digest('hex');
function license() {
  const { version } = JSON.parse(read('package.json'));
  const text = read('LICENSE');
  hold(
    'LICENSE',
    text.replace(/^(Licensed Work: +MyPi Team Server ).*$/m, `$1${version}`),
    `does not name this version, ${version}.`,
  );
  if (standardOf(text) !== STANDARD)
    problems.push(
      'LICENSE: the standard text below the fields was changed. The license forbids it.',
    );
  for (const path of ['.', 'apps/cloud', 'apps/dashboard', 'packages/platform'])
    if (JSON.parse(read(`${path}/package.json`)).license !== 'BUSL-1.1')
      problems.push(`${path}/package.json: "license" has to be "BUSL-1.1".`);
}

// --- What others made ------------------------------------------------------------------------------
/** Licenses that may be inside. Another one stops the release until someone has read it. */
const KNOWN = ['MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0'];
const FONTS = [
  { file: /^bricolage-grotesque/, name: 'Bricolage Grotesque', text: 'BricolageGrotesque-OFL.txt' },
  { file: /^jetbrains-mono/, name: 'JetBrains Mono', text: 'JetBrainsMono-OFL.txt' },
];
const DIST = 'apps/dashboard/dist';
const block = (text) => `\`\`\`text\n${text.trim()}\n\`\`\``;
function notices() {
  const list = 'apps/dashboard/.bundled.json';
  if (!existsSync(join(root, list))) throw new Error('Build first: pnpm build.');
  const packages = JSON.parse(read(list)).map(({ name, dir }) => {
    const info = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const file = readdirSync(dir).find((entry) => /^licen[cs]e/i.test(entry));
    if (!KNOWN.includes(info.license))
      problems.push(`${name}: its license, ${String(info.license)}, is not one we know.`);
    if (!file) problems.push(`${name}: it has no license text.`);
    // Vite's file goes on with the licenses of its own parts, none of which are in the pages.
    const text = file
      ? readFileSync(join(dir, file), 'utf8').split(/\n#+ Licenses of bundled/)[0]
      : '';
    return { name, version: info.version, license: info.license, text };
  });
  const fonts = new Set();
  for (const file of readdirSync(join(root, DIST, 'assets')).filter((f) => /\.woff2?$/.test(f))) {
    const font = FONTS.find((known) => known.file.test(file));
    if (font) fonts.add(font);
    else problems.push(`${DIST}/assets/${file}: a font whose license nobody named.`);
  }
  const parts = [
    `# What others made

MyPi Team Server is under the license in [LICENSE](LICENSE). These parts of it are not. Each one is under its
own license, and this file has the texts. It is written by \`scripts/licenses.mjs\` from what is really inside.
`,
    `## The MyPi app (MIT)

Everything in \`vendor/\` comes from the open-source MyPi app, https://github.com/Maitreyapatel/MyPi.

${block(read('vendor/mypi-client/LICENSE'))}
`,
    ...packages.map(
      ({ name, version, license: id, text }) => `## ${name} ${version} (${id})\n\n${block(text)}\n`,
    ),
    ...FONTS.filter((font) => fonts.has(font)).map(
      (font) =>
        `## ${font.name}, a font (SIL Open Font License 1.1)\n\n${block(
          read(`vendor/mypi-client/apps/web/public/licenses/${font.text}`),
        )}\n`,
    ),
  ];
  hold('THIRD_PARTY_NOTICES.md', parts.join('\n'), 'is not what is inside now.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  headers();
  license();
  notices();
  if (problems.length) {
    process.stderr.write(`${problems.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write(checking ? 'The licenses are in order.\n' : 'Wrote what was missing.\n');
}
