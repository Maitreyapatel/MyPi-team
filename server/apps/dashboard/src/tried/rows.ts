// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What was tried (0.30, client ADR 0009): the attempts the server keeps in run records, as the
// rows of the client's list (`TriedRow`), and its findings. Pure, tested in tests/dashboard.
import type {
  TriedFinding,
  TriedRow,
} from '../../../../vendor/mypi-client/packages/shared/src/research-types.js';
import type { ProjectTriedView, RunView, TriedView } from '../types.js';

/** One server row as a row of the client's list. `id` keeps the server's order (newest first). */
function asRow(
  r: TriedView,
  id: number,
  project: string,
  run: { uid: string; name: string | null; metric: string | null; direction: string | null },
): TriedRow {
  return {
    id,
    project,
    task: run.uid,
    n: r.n,
    runName: run.name,
    metric: run.metric,
    direction: run.direction === 'minimize' || run.direction === 'maximize' ? run.direction : null,
    cause: r.cause,
    change: r.change,
    expected: r.expected,
    measured: r.measured,
    base: r.base,
    noise: null,
    runs: null,
    result: r.result,
    gain: r.gain,
    agent: r.agent,
    model: r.model,
    at: r.at,
    origin: '',
    idea: r.idea,
  };
}
/**
 * A project's attempts (GET projects/:id/tried), each with who ran it. The client's list says
 * "by <name>" for a row from elsewhere (one with an `origin`), and "on your other computer" for
 * one of yours. Here every row is from elsewhere and there is no "this computer", so yours say
 * "by you".
 */
export function projectTried(project: string, rows: ProjectTriedView[]): TriedRow[] {
  return rows.map((r, i) => ({
    ...asRow(r, rows.length - i, project, r.run),
    origin: r.run.uid,
    by: { mine: false, name: r.by.mine ? 'you' : r.by.name },
  }));
}
/** A result's own attempts. Its page says whose run it is, so they say no one. */
export function runTried(project: string, run: RunView): TriedRow[] {
  const rows = Array.isArray(run.data.tried) ? run.data.tried : [];
  const about = {
    uid: run.uid,
    name: run.data.name ?? null,
    metric: run.data.metric ?? null,
    direction: run.data.direction ?? null,
  };
  return rows.map((r, i) => asRow(r, rows.length - i, project, about));
}

// Copied from MyPi `packages/research/src/tried.ts` (`groupTried`, `key`) and `ideas.ts` (`STOP`,
// `words`, `overlap`) at 38f7510: that package reads the client's database, so the page cannot
// import it. tests/dashboard/tried.test.ts compares this copy with the client's own.
const STOP = new Set([
  'the',
  'a',
  'an',
  'to',
  'of',
  'and',
  'or',
  'in',
  'on',
  'for',
  'with',
  'by',
  'it',
  'try',
]);
/** The words `similarity` compares (lower case, without the commonest ones). */
const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !STOP.has(w)),
  );
/** Word-overlap similarity (Jaccard) of two sets from `words`. */
function overlap(x: Set<string>, y: Set<string>): number {
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}
const key = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/**
 * Group a project's rows into findings: the same cause, or the same change when an attempt names
 * no cause, joined at a word overlap of 0.7 or more. A finding measured and never kept is a dead
 * end.
 */
export function groupTried(rows: TriedRow[]): TriedFinding[] {
  const groups: { key: string; words: Set<string>; rows: TriedRow[] }[] = [];
  for (const row of [...rows].sort((a, b) => b.at - a.at || b.id - a.id)) {
    const k = key(row.cause || row.change);
    const w = words(k);
    const group = groups.find((g) => g.key === k || overlap(g.words, w) >= 0.7);
    if (group) group.rows.push(row);
    else groups.push({ key: k, words: w, rows: [row] });
  }
  return groups.map(({ rows: group }) => {
    const gains = group.map((r) => r.gain).filter((g): g is number => g !== null);
    const kept = group.filter((r) => r.result === 'kept').length;
    return {
      cause: group[0]!.cause || group[0]!.change,
      rows: group,
      kept,
      bestGain: gains.length ? Math.max(...gains) : null,
      deadEnd: kept === 0 && group.some((r) => r.measured !== null),
      at: group[0]!.at,
    };
  });
}
