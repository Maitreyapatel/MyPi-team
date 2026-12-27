// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import type { EvidenceV1 } from '@mypi/protocol';
import {
  cardsText,
  countsText,
  evidenceView,
  hoursText,
  medianText,
  plainParts,
} from '../../apps/dashboard/src/evidence.js';
import type { EvidenceNumbers } from '../../apps/dashboard/src/types.js';

// Evidence on the dashboard (0.33): a run's evidence in the vendored card's own words, as plain
// text and code, and a team's numbers in the words the panel uses.
const sha = (n: number) => n.toString(16).padStart(40, '0');
const record = (over: Partial<EvidenceV1> = {}): EvidenceV1 => ({
  v: 1,
  source: 'run',
  ref: 'faster-tests',
  goal: 'Make the tests faster.',
  repo: 'github.com/acme/api',
  branch: 'feature/faster',
  base: sha(1),
  covers: { commit: 'abc1234'.padEnd(40, '0'), files: [], total: 12 },
  checks: [
    { command: 'pnpm test', kind: 'test', result: 'passed', why: null, afterLastEdit: true, at: 1 },
  ],
  measure: null,
  tried: [],
  attempts: 1,
  kept: 1,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [],
  who: { person: 'Ann', agent: 'pi', model: null },
  made: 1,
  client: '0.33.0',
  ...over,
});
const text = (parts: { text: string; code: boolean }[]) =>
  parts.map((p) => (p.code ? `[${p.text}]` : p.text)).join('');

describe('a line the card wrote, as plain parts', () => {
  it('turns code spans into code, and undoes escapes', () => {
    expect(plainParts('The type check (`pnpm tsc`) did not run on this code.')).toEqual([
      { text: 'The type check (', code: false },
      { text: 'pnpm tsc', code: true },
      { text: ') did not run on this code.', code: false },
    ]);
    // A fence longer than the backticks inside, padded where the code starts with one.
    expect(plainParts('Run `` `make` check `` now')).toEqual([
      { text: 'Run ', code: false },
      { text: '`make` check', code: true },
      { text: ' now', code: false },
    ]);
    expect(plainParts('a \\*b\\* \\<i\\> @\u200bann #\u200b12')).toEqual([
      { text: 'a *b* <i> @ann #12', code: false },
    ]);
    // A backtick that opens nothing stays as it is.
    expect(plainParts('one ` alone')).toEqual([{ text: 'one ` alone', code: false }]);
  });
});

describe('a run’s evidence', () => {
  it('reads complete, with the commit, the files, the checks and no gap', () => {
    const view = evidenceView(record(), null);
    expect(view.status).toBe('complete');
    expect(view.reasons).toEqual([]);
    expect(text(view.covers)).toBe('Covers commit [abc1234], with 12 changed files.');
    expect(view.checks).toEqual([{ command: 'pnpm test', kind: 'tests', result: 'passed' }]);
    expect(view.opinion).toBeNull();
    expect(view.notChecked).toEqual([]);
  });

  it('reads partial with the card’s own reasons and "Not checked" lines', () => {
    const view = evidenceView(
      record({
        covers: { commit: 'abc1234'.padEnd(40, '0'), files: [], total: 1 },
        checks: [
          ...record().checks,
          {
            command: 'pnpm lint',
            kind: 'lint',
            result: 'failed',
            why: null,
            afterLastEdit: true,
            at: 2,
          },
        ],
        opinion: { model: 'claude-code/opus', verdict: 'pass', reasons: [], commit: null },
        gaps: [
          { kind: 'check-not-run', check: 'types', command: 'pnpm tsc' },
          { kind: 'no-opinion' },
          { kind: 'not-repeated' },
        ],
      }),
      12,
    );
    expect(view.status).toBe('partial');
    expect(view.reasons.map(text)).toEqual(['[pnpm lint] failed.']);
    expect(text(view.covers)).toBe('Covers commit [abc1234], with 1 changed file.');
    expect(view.opinion).toBe('Second opinion (Claude Code · opus): agrees.');
    expect(view.notChecked.map(text)).toEqual([
      'The type check ([pnpm tsc]) did not run on this code.',
      'No second opinion, and not repeated on a second computer. To repeat it: [mypi evidence repeat 12]',
    ]);
  });

  it('reads none when no check passed, and says so in the card’s words', () => {
    const view = evidenceView(
      record({ checks: [], covers: { commit: null, files: [], total: 3 }, gaps: [] }),
      null,
    );
    expect(view.status).toBe('none');
    expect(view.reasons.map(text)).toEqual(['MyPi saw no check of this change.']);
    expect(text(view.covers)).toBe('Covers 3 changed files that were not committed.');
  });

  it('keeps hostile text as text: code stays code, and nothing is unescaped into markup', () => {
    const hostile = '<img src=x onerror=alert(1)> [a](https://evil.example) **b**';
    const view = evidenceView(
      record({
        checks: [
          ...record().checks,
          { ...record().checks[0]!, command: hostile, result: 'failed' },
        ],
        gaps: [{ kind: 'result-hidden', command: hostile }],
        opinion: { model: hostile, verdict: 'fail', reasons: [], commit: null },
      }),
      null,
    );
    expect(view.checks[1]!.command).toBe(hostile);
    expect(view.reasons).toEqual([
      [
        { text: hostile, code: true },
        { text: ' failed.', code: false },
      ],
    ]);
    expect(view.notChecked[0]).toEqual([
      { text: 'The result of ', code: false },
      { text: hostile, code: true },
      { text: ' is unknown: the shell hid its exit code.', code: false },
    ]);
    expect(view.opinion).toBe(`Second opinion (${hostile}): disagrees.`);
  });
});

describe('a run’s evidence, version 2 (0.34)', () => {
  it('lists the team rules for its files by their number, and whether the agent had each', () => {
    const v1 = record();
    expect(evidenceView(v1, null).rules).toEqual([]);
    const rules = [
      {
        n: 1,
        uid: 'n_a',
        first: 'Reset the database.',
        author: 'Ann',
        paths: ['tests/'],
        had: true,
      },
      { n: 2, uid: 'n_b', first: 'Name tests well.', author: null, paths: ['src/'], had: false },
    ];
    const view = evidenceView({ ...v1, v: 2, rules, knows: [{ name: 'Bob', why: 'x' }] }, 4);
    expect(view.rules).toEqual(rules.map(({ uid: _, ...rule }) => rule));
    // The rest reads as version 1 does.
    expect({ ...view, rules: [] }).toEqual(evidenceView(v1, 4));
  });
});

describe('a team’s numbers', () => {
  const numbers = (over: Partial<EvidenceNumbers> = {}): EvidenceNumbers => ({
    opened: 12,
    approved: 9,
    open: 2,
    drafts: 0,
    closed: 1,
    cards: 7,
    complete: 5,
    withCard: { hours: 4.254, count: 6 },
    withoutCard: { hours: null, count: 3 },
    ...over,
  });

  it('says hours at 3 significant digits, and "Too few to say" under five', () => {
    expect(hoursText(4.254)).toBe('4.25 hours');
    expect(hoursText(1)).toBe('1 hour');
    expect(hoursText(0.5)).toBe('0.5 hours');
    expect(hoursText(130.4)).toBe('130 hours');
    expect(hoursText(1234.5)).toBe('1,235 hours');
    expect(medianText({ hours: 26.666, count: 8 })).toBe('26.7 hours');
    expect(medianText({ hours: null, count: 3 })).toBe('Too few to say (3)');
    expect(medianText({ hours: null, count: 0 })).toBe('Too few to say (0)');
  });

  it('names where every pull request went: drafts and closed ones too', () => {
    expect(countsText(numbers())).toBe(
      '12 opened, 9 approved, 2 still open, 1 closed without approval',
    );
    expect(countsText(numbers({ open: 0, drafts: 2, closed: 1, approved: 9, opened: 12 }))).toBe(
      '12 opened, 9 approved, 2 still drafts, 1 closed without approval',
    );
    expect(countsText(numbers({ opened: 0 }))).toBe('no pull request opened');
  });

  it('says how many carry a card, and how many of those read complete', () => {
    expect(cardsText(numbers())).toBe('7 carry an evidence card, and 5 of them read complete.');
    expect(cardsText(numbers({ cards: 1, complete: 1 }))).toBe(
      '1 carries an evidence card, and it reads complete.',
    );
    expect(cardsText(numbers({ cards: 0, complete: 0 }))).toBe(
      'None carries an evidence card yet.',
    );
    expect(cardsText(numbers({ opened: 0 }))).toBe('');
  });
});
