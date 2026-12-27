// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What a team may read of its people's notes (0.34.2). A computer with an older MyPi can put the first
// line of a note its person keeps, or of one about them, into the evidence it sends, and a reason
// in free words into a suggestion. This server knows which notes a team has: the live ones in the
// project and in the team's handbook, not held. So it judges what a record or a card says by those,
// every time it is given out. A card and a suggestion are judged when they arrive as well. A run's
// record is kept as its computer sent it, which released computers count on.
//
// Nobody is told: neither the person who sent it nor who reads it learns that a line went.
import {
  EVIDENCE_LIMITS,
  forTeam,
  withoutHidden,
  type Evidence,
  type EvidenceV1,
  type RecordKind,
} from '@mypi/protocol';
import type { Db, Row } from './db.js';

/** An evidence record with nothing in it. */
export const NO_EVIDENCE: EvidenceV1 = {
  v: 1,
  source: 'run',
  ref: 'probe',
  goal: null,
  repo: null,
  branch: null,
  base: null,
  covers: { commit: null, files: [], total: 0 },
  checks: [],
  measure: null,
  tried: [],
  attempts: 0,
  kept: 0,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [],
  who: { person: null, agent: null, model: null },
  made: 0,
  client: '',
};
/** A note's first line, as a computer reads it before it cuts it. */
const firstLine = (text: string) =>
  text
    .split('\n')
    .find((line) => line.trim())
    ?.trim() ?? '';
/**
 * A line as evidence holds it, cut as a computer cuts it (`fitEvidence`; a test holds this to that): home
 * folders as ~, nothing hidden, one space between words, 200 characters with the ellipsis.
 */
function asLine(text: string): string {
  let line = text;
  // One pass can leave a home folder that the next one finds.
  while (forTeam(line) !== line) line = forTeam(line);
  if (!/^[\x20-\x7e]*$/.test(line)) line = withoutHidden(line);
  line = line.replace(/\s+/g, ' ').trim();
  if (line.length <= EVIDENCE_LIMITS.note) return line;
  // Never half of a character that takes two code units.
  const head = line.slice(0, EVIDENCE_LIMITS.note - 1).replace(/[\ud800-\udbff]$/, '');
  return `${head.trimEnd()}…`;
}

/** The notes a team has in one project, as evidence can name them. */
export interface TeamNotes {
  /** Whether one of them begins with this line. */
  says(line: string): boolean;
  /** Whether the one with this id does. */
  isRule(uid: string, line: string): boolean;
}
/**
 * The notes a project's team has: live ones of the project and of its team's handbook, not held. Null
 * for a project in a private workspace: no team has those, and nobody but their person can say which
 * of them they keep to themselves.
 */
export function teamNotes(db: Db, project: string): TeamNotes | null {
  const place = db
    .prepare(
      `SELECT t.personal, (SELECT h.id FROM projects h
         WHERE h.team = p.team AND h.remote = 'handbook:' || p.team) AS handbook
       FROM projects p JOIN teams t ON t.id = p.team WHERE p.id = ?`,
    )
    .get(project) as Row | undefined;
  if (!place || place.personal) return null;
  const rows = db
    .prepare(
      `SELECT uid, json_extract(data, '$.text') AS text FROM records
       WHERE project IN (?, ?) AND kind = 'note' AND deleted = 0
         AND coalesce(json_extract(data, '$.held'), 0) = 0`,
    )
    .all(project, String(place.handbook ?? project)) as Row[];
  const lines = new Set<string>();
  const rules = new Map<string, string>();
  for (const row of rows) {
    const line = asLine(firstLine(String(row.text ?? '')));
    if (!line) continue;
    lines.add(line);
    rules.set(String(row.uid), line);
  }
  return {
    says: (line) => lines.has(asLine(line)),
    isRule: (uid, line) => !!line && rules.get(uid) === asLine(line),
  };
}

/** Whether a value has the parts of evidence that name notes: an old row may hold anything. */
const namesNotes = (value: unknown): value is Evidence => {
  const e = value as Evidence | null | undefined;
  return Array.isArray(e?.relied?.shared) && (e.v !== 2 || Array.isArray(e.rules));
};

/** Looks at evidence for a project. It reads the project's notes once, for as long as it is held. */
export type Judge = (project: string, e: Evidence) => Evidence;
/**
 * Evidence as a project's team may read it. A line of "Relied on" that is not the first line of a
 * note the team has counts as a private note. A team rule that is not such a note, by its id and
 * its words, is left out, and the others are numbered again. The same object when nothing goes.
 */
export function evidenceJudge(db: Db): Judge {
  const seen = new Map<string, TeamNotes | null>();
  return (project, e) => {
    if (!namesNotes(e)) return e;
    const rules = e.v === 2 ? e.rules : [];
    if (!e.relied.shared.length && !rules.length) return e;
    if (!seen.has(project)) seen.set(project, teamNotes(db, project));
    const notes = seen.get(project);
    const shared = e.relied.shared.filter((note) => notes?.says(note.text));
    const left = rules.filter((rule) => notes?.isRule(rule.uid, rule.first));
    const gone = e.relied.shared.length - shared.length;
    if (!gone && left.length === rules.length) return e;
    const relied = { ...e.relied, shared, private: e.relied.private + gone };
    return e.v === 2
      ? { ...e, relied, rules: left.map((rule, i) => ({ ...rule, n: i + 1 })) }
      : { ...e, relied };
  };
}
/** How a MyPi begins what it writes under a teammate's note, before a reason in free words. */
const REASONS = ['MyPi thinks this note is out of date', 'MyPi suggests a change'];
/**
 * A comment without the reason that an older MyPi gave for it. The model wrote that reason after
 * reading everything its person has, so it can say what a note they keep says. No program reads it.
 */
function withoutReason(data: Record<string, unknown>): Record<string, unknown> {
  const text = String(data.text ?? '');
  const said = REASONS.find((start) => text.startsWith(`${start} (`));
  const suggestion = data.suggestion as Record<string, unknown> | null | undefined;
  const caused = !!suggestion && typeof suggestion === 'object' && 'cause' in suggestion;
  if (!said && !caused) return data;
  const { cause: _cause, ...rest } = caused ? suggestion : {};
  return {
    ...data,
    ...(said ? { text: `${said}.` } : {}),
    ...(caused ? { suggestion: rest } : {}),
  };
}

/** What a record holds, as anyone reads it. */
export type GiveOut = (record: {
  kind: RecordKind | string;
  project: string;
  data: Record<string, unknown>;
}) => Record<string, unknown>;
/**
 * For records: a run's evidence is judged by the notes its team has, and a comment loses its reason.
 * A run in a private workspace stays as it is: only its person reads it, on their own computers. When
 * its project moves to a team, that team reads it judged. The same data when nothing goes.
 */
export function recordJudge(db: Db): GiveOut {
  const judge = evidenceJudge(db);
  const personal = db.prepare(
    'SELECT t.personal FROM projects p JOIN teams t ON t.id = p.team WHERE p.id = ?',
  );
  return ({ kind, project, data }) => {
    if (kind === 'comment') return withoutReason(data);
    if (kind !== 'run' || !namesNotes(data.evidence)) return data;
    if ((personal.get(project) as Row | undefined)?.personal) return data;
    const evidence = judge(project, data.evidence);
    return evidence === data.evidence ? data : { ...data, evidence };
  };
}
