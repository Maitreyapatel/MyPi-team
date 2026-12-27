// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Evidence on the dashboard (0.33): the words for a run's Evidence section and a team's Evidence
// panel. A record's word and its "Not checked" lines come from the vendored card's own functions,
// so they read as on the card. Pure functions, tested in tests/dashboard/evidence.test.ts.
import {
  cardNumber,
  cardStatus,
  cardSummary,
  type CardStatus,
} from '../../../vendor/mypi-protocol/src/evidence-card.js';
import type { Evidence } from '../../../vendor/mypi-protocol/src/evidence.js';
import { agentLabel } from './format.js';
import type { EvidenceMedian, EvidenceNumbers } from './types.js';

/** A piece of a line: plain text, or a command, a path or a commit, shown as code. */
export interface Part {
  text: string;
  code: boolean;
}
/** What markdown would read as anything but text: the card's renderer puts a `\` before each. */
const ESCAPED = '\\`*_[]<>|~&$#';
/**
 * A line the card's renderer wrote for markdown, as plain parts: a code span becomes code, an
 * escape becomes its character, and the zero-width spaces that keep GitHub from making a link go.
 * Nothing in it becomes an element or a link: the parts are shown as text.
 */
export function plainParts(line: string): Part[] {
  const parts: Part[] = [];
  let text = '';
  const flush = () => {
    if (text) parts.push({ text: text.replace(/\u200b/g, ''), code: false });
    text = '';
  };
  const run = (at: number) => {
    let n = 0;
    while (line[at + n] === '`') n++;
    return n;
  };
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === '\\' && i + 1 < line.length && ESCAPED.includes(line[i + 1]!)) {
      text += line[i + 1];
      i += 2;
    } else if (ch === '`') {
      // A code span closes at the next run of exactly as many backticks.
      const fence = run(i);
      let close = i + fence;
      while (close < line.length && !(line[close] === '`' && run(close) === fence))
        close += line[close] === '`' ? run(close) : 1;
      if (close >= line.length) {
        text += '`'.repeat(fence);
        i += fence;
        continue;
      }
      let code = line.slice(i + fence, close);
      // The renderer pads a span that starts or ends with a backtick with one space each side.
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim())
        code = code.slice(1, -1);
      flush();
      parts.push({ text: code, code: true });
      i = close + fence;
    } else {
      text += ch;
      i++;
    }
  }
  flush();
  return parts;
}

/** The words of a check's kind, after its command. */
const KIND: Record<Evidence['checks'][number]['kind'], string> = {
  test: 'tests',
  bench: 'benchmark',
  lint: 'lint',
  types: 'type check',
  build: 'build',
  coverage: 'coverage',
  other: 'check',
};
const OPINION: Record<NonNullable<Evidence['opinion']>['verdict'], string> = {
  pass: 'agrees',
  fail: 'disagrees',
  error: 'could not give one',
  kept: 'disagrees, and the change was kept anyway',
};
/** A run's evidence, as its page shows it. */
export interface EvidenceView {
  status: CardStatus;
  /** Why it is partial or none, one line each, as the card says it. */
  reasons: Part[][];
  /** The commit and the files the checks covered. */
  covers: Part[];
  checks: { command: string; kind: string; result: Evidence['checks'][number]['result'] }[];
  /** The second opinion in one line, or null when there was none. */
  opinion: string | null;
  /** What nobody checked, one line each, as the card says it. */
  notChecked: Part[][];
  /**
   * Version 2 (0.34): the team rules for these files, by their number on the card, and whether
   * each reached the agent. Empty for version 1.
   */
  rules: { n: number; first: string; author: string | null; paths: string[]; had: boolean }[];
}
/**
 * A run's evidence for its page, judged from the record alone (`{by: 'record'}`). `pr`: the pull
 * request of its posted card, which the card's "Not checked" lines name in the repeat command.
 */
export function evidenceView(e: Evidence, pr: number | null): EvidenceView {
  const lines = cardSummary(e, { now: { by: 'record' }, title: null, pr, notes: 'count' });
  const split = lines.indexOf('Not checked:');
  const item = (line: string) => plainParts(line.replace(/^- /, ''));
  const commit = e.covers.commit ? e.covers.commit.slice(0, 7) : null;
  const n = e.covers.total;
  const files = `${cardNumber(n)} changed ${n === 1 ? 'file' : 'files'}`;
  const covers: Part[] = commit
    ? [
        { text: 'Covers commit ', code: false },
        { text: commit, code: true },
        { text: n ? `, with ${files}.` : '.', code: false },
      ]
    : [
        {
          text: n
            ? `Covers ${files} that ${n === 1 ? 'was' : 'were'} not committed.`
            : 'Covers no commit.',
          code: false,
        },
      ];
  const o = e.opinion;
  const model = o?.model ? agentLabel(o.model) : null;
  return {
    status: cardStatus(e, { by: 'record' }).status,
    reasons: lines.slice(1, split < 0 ? undefined : split).map(item),
    covers,
    checks: e.checks.map((check) => ({
      command: check.command,
      kind: KIND[check.kind] ?? KIND.other,
      result: check.result,
    })),
    opinion: o ? `Second opinion${model ? ` (${model})` : ''}: ${OPINION[o.verdict]}.` : null,
    notChecked: split < 0 ? [] : lines.slice(split + 1).map(item),
    rules:
      e.v === 2
        ? e.rules.map(({ n, first, author, paths, had }) => ({ n, first, author, paths, had }))
        : [],
  };
}

// ─── A team's numbers ──────────────────────────────────────────────────────────────────────────

/** A count as the card writes numbers: "1,234". */
const count = (n: number) => cardNumber(n);
/** Hours at 3 significant digits: "4.25 hours", "1 hour", "130 hours". */
export function hoursText(hours: number): string {
  const n = cardNumber(hours);
  return `${n} ${n === '1' ? 'hour' : 'hours'}`;
}
/** A median, or "Too few to say (3)" when fewer than five pull requests make it. */
export const medianText = (median: EvidenceMedian) =>
  median.hours === null ? `Too few to say (${count(median.count)})` : hoursText(median.hours);
/**
 * Where every pull request opened went: "12 opened, 9 approved, 2 still open, 1 closed without
 * approval". Drafts and those closed without approval are named, never dropped.
 */
export function countsText(n: EvidenceNumbers): string {
  if (!n.opened) return 'no pull request opened';
  return [
    `${count(n.opened)} opened`,
    `${count(n.approved)} approved`,
    ...(n.open ? [`${count(n.open)} still open`] : []),
    ...(n.drafts ? [`${count(n.drafts)} still ${n.drafts === 1 ? 'a draft' : 'drafts'}`] : []),
    ...(n.closed ? [`${count(n.closed)} closed without approval`] : []),
  ].join(', ');
}
/** How many carry a card, and how many of those read complete. */
export function cardsText(n: EvidenceNumbers): string {
  if (!n.opened) return '';
  if (!n.cards) return 'None carries an evidence card yet.';
  if (n.cards === 1)
    return n.complete
      ? '1 carries an evidence card, and it reads complete.'
      : '1 carries an evidence card, and it does not read complete.';
  return `${count(n.cards)} carry an evidence card, and ${count(n.complete)} of them read complete.`;
}
