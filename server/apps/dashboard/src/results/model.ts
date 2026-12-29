// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The words of a team's Results (0.37): on the page, and in the text that is copied from it. Pure functions, tested in
// tests/dashboard/results.test.ts. A word here says no more than the server counted (results-measure.ts), and names nobody.
import { goalNumber, type LinePart } from '../../../../vendor/mypi-protocol/src/goal-words.js';
import type { TeamResults } from '../../../../packages/platform/src/results.js';
import type {
  Sums,
  Value,
  Waiting,
  Weeks,
  Why,
} from '../../../../packages/platform/src/results-measure.js';
import { plural } from '../format.js';

export type { TeamResults, Weeks };
export type Line = TeamResults['finished'][number];
export type Wait = TeamResults['waiting'][number];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const PERIODS: readonly { weeks: Weeks; label: string }[] = [
  { weeks: 1, label: 'Last week' },
  { weeks: 4, label: '4 weeks' },
  { weeks: 12, label: '12 weeks' },
];
/** "Dec 21": a day as the server counts it (UTC). */
export const dayOf = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** "Dec 21 to Dec 27", and for one that still goes on "Dec 7 to today". */
export const periodText = ({ weeks, from, to }: TeamResults['period']) =>
  `${dayOf(from)} to ${weeks === 1 ? dayOf(to - 1) : 'today'}`;

// ─── The first sentence ─────────────────────────────────────────────────────────────────────────

/** Which lines of the list a number stands for. */
export type Show = 'all' | 'checked' | 'partly' | 'none' | 'back';
export interface Said {
  text: string;
  /** The number leads to these lines. */
  show?: Show;
}
const says = (text: string, show?: Show): Said => (show ? { text, show } : { text });
const are = (n: number) => (n === 1 ? 'is' : 'are');
/** What was finished and whether it was checked, in two or three sentences. */
export function headline({ finished, checked, partly, none, back }: Sums): Said[] {
  if (!finished) return [says('Nothing was finished in this time, as far as MyPi knows.')];
  const out = [
    says(plural(finished, 'piece'), 'all'),
    says(` of work ${finished === 1 ? 'was' : 'were'} finished. `),
  ];
  if (checked === finished)
    out.push(
      ...(finished === 1
        ? [says('It is checked.')]
        : [says(`All ${finished}`, 'checked'), says(' are checked.')]),
    );
  else if (none === finished)
    out.push(says(`${finished === 1 ? 'It is' : 'They are'} not checked, as far as MyPi knows.`));
  else {
    const some: Said[][] = [
      ...(checked ? [[says(`${checked}`, 'checked'), says(` ${are(checked)} checked`)]] : []),
      ...(partly
        ? [
            [
              says(`${partly}`, 'partly'),
              says(checked ? ' only in part' : ` ${are(partly)} checked in part`),
            ],
          ]
        : []),
      ...(none ? [[says(`${none}`, 'none'), says(' not, as far as MyPi knows')]] : []),
    ];
    some.forEach((said, i) =>
      out.push(...(i ? [says(i === some.length - 1 ? ' and ' : ', ')] : []), ...said),
    );
    out.push(says('.'));
  }
  if (back)
    out.push(
      says(' '),
      says(`${back}`, 'back'),
      says(` ${back === 1 ? 'was' : 'were'} taken back later.`),
    );
  return out;
}
export const saidText = (said: readonly Said[]) => said.map(({ text }) => text).join('');
/** "The week before: 8 finished, 6 checked." */
export const beforeText = (before: NonNullable<TeamResults['before']>) =>
  `The week before: ${before.finished} finished${before.finished ? `, ${before.checked} checked` : ''}.`;

// ─── A line ─────────────────────────────────────────────────────────────────────────────────────

/** What a line is called: its goal's sentence or its run's name, or its pull request, since no title of one is kept. */
export const titleOf = ({ title, pull, branch }: Pick<Line, 'title' | 'pull' | 'branch'>): string =>
  title ?? ([pull && `#${pull.number}`, branch].filter(Boolean).join(' ') || 'A piece of work');
/** "1,240 → 310 ms", with the number's name before it unless it is the title already. */
export function valueText({ name, unit, from, to }: Value, title = ''): string {
  const steps =
    from === null
      ? goalNumber(to, unit)
      : `${goalNumber(from, unit === '%' ? '%' : '')} → ${goalNumber(to, unit)}`;
  return name && name !== title ? `${name}: ${steps}` : steps;
}
const WHY: Record<Why, string> = {
  before: 'changed after its check',
  unknown: 'its check passed, on which commit is not known',
  part: 'only a part of it was checked',
  one: 'one of its checks failed',
  failed: 'its own check failed last',
  refused: 'who was to look at it said: not yet',
  repeat: 'its check did not pass on another computer',
  unconfirmed: 'its run did not confirm it',
  again: 'no check known since it was opened again',
};
/** Whether it was checked, and how. What nobody told MyPi of is "no check known". */
type Told = Pick<Line, 'proof' | 'approved'> & Partial<Pick<Line, 'reopened'>>;
export function proofWords(one: Told): LinePart[] {
  const parts = checkWords(one);
  // It went in, and somebody was not content.
  return one.reopened ? [...parts, { text: '· its goal was opened again after that' }] : parts;
}
function checkWords({ proof, approved }: Told): LinePart[] {
  const { state, by, command, of, why } = proof;
  const times = of
    ? `${of[0]} of ${of[1]} in a fresh copy`
    : by === 'fresh'
      ? 'in a fresh copy'
      : '';
  if (state === 'checked') {
    if (by === 'look') return [{ text: 'a person looked at it' }];
    if (by === 'card') return [{ text: 'its evidence is complete' }];
    return command
      ? [{ code: command }, { text: ['passed', times].filter(Boolean).join(', ') }]
      : [{ text: `its check passed${times ? `, ${times}` : ' in a session'}` }];
  }
  const said = why ? WHY[why] : 'no check known';
  return [{ text: approved && !why ? `${said}, approved by a reviewer` : said }];
}
const plain = (parts: readonly LinePart[]) =>
  parts.map((p) => ('text' in p ? p.text : 'code' in p ? p.code : '')).join(' ');
export const proofText = (one: Told) => plain(proofWords(one));
/** Its mark before the line, and the same in words. */
export const markOf = ({ proof, back }: Pick<Line, 'proof' | 'back'>) =>
  back !== null
    ? ({ tone: 'back', sign: '↩', word: 'Taken back' } as const)
    : proof.state === 'checked'
      ? ({ tone: 'good', sign: '✓', word: 'Checked' } as const)
      : proof.state === 'partly'
        ? ({ tone: 'part', sign: '~', word: 'Checked in part' } as const)
        : ({ tone: 'none', sign: '–', word: 'Not checked' } as const);
export const showing = (show: Show) => (line: Pick<Line, 'proof' | 'back'>) =>
  show === 'all' || (show === 'back' ? line.back !== null : line.proof.state === show);

const NEXT: Record<Waiting['next'], string> = {
  review: 'waits for a review',
  merge: 'approved, and not merged',
  draft: 'its pull request is a draft',
  pull: 'no pull request seen',
  unseen: 'MyPi does not see whether it was merged',
};
/** What it waits for, and how long. Where MyPi sees no pull requests, it says since when it is checked, and nothing more. */
export const waitText = ({ at, next }: Pick<Wait, 'at' | 'next'>, now: number) => {
  const days = Math.floor((now - at) / DAY);
  const long = days < 1 ? 'less than a day' : plural(days, 'day');
  return next === 'unseen' ? `checked ${long} ago, ${NEXT[next]}` : `${NEXT[next]}, for ${long}`;
};
/** "3 h 10 min", from two days on "3 days". */
export function timeText(hours: number): string {
  if (hours >= 48) return plural(Math.round(hours / 24), 'day');
  const minutes = Math.round(hours * 60);
  const [h, min] = [Math.floor(minutes / 60), minutes % 60];
  return h ? `${h} h${min ? ` ${min} min` : ''}` : `${min} min`;
}
export const FEW = 'Too few to say';
export const medianTime = ({ hours }: { hours: number | null }) =>
  hours === null ? FEW : timeText(hours);
/** The rules line, or null when there is nothing to say. */
export function rulesText({
  made,
  again,
}: Pick<TeamResults['rules'], 'made' | 'again'>): string | null {
  const said = [
    made && `${plural(made, 'new team rule')}`,
    again && (again === 1 ? 'a rule was said again once' : `rules were said again ${again} times`),
  ].filter(Boolean);
  if (!said.length) return null;
  const text = said.join(', ');
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}
/** How much was tried, or null. */
export const triesText = ({ measured, kept }: TeamResults['tries']): string | null =>
  measured
    ? `MyPi’s runs measured ${plural(measured, 'attempt')} and kept ${kept}. ${measured > kept ? 'Nobody has to try the rest again.' : ''}`.trim()
    : null;

// ─── The page as a whole ────────────────────────────────────────────────────────────────────────

/** Whether there is nothing at all to show yet, in no week and no list. */
export const isNew = (r: TeamResults) =>
  !r.weeks.some((week) => week.checked + week.other) &&
  !r.waiting.length &&
  !r.without.length &&
  !r.looked.length &&
  !r.rules.made &&
  !r.tries.measured &&
  !r.earlier.length &&
  !r.review.opened;
/** A list as a few lines of text, and how many more there are of `all`. */
function listed(title: string, lines: string[], most: number, all = lines.length): string[] {
  if (!lines.length) return [];
  const more = all - Math.min(most, lines.length);
  return [
    '',
    title,
    ...lines.slice(0, most).map((line) => `- ${line}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ];
}
/** Whose work it is: the projects that these numbers are about, since nobody sees those they are not in. */
export function whereText(
  { places, project }: Pick<TeamResults, 'places' | 'project'>,
  team: string,
) {
  const names = places.filter(({ id }) => !project || id === project).map(({ name }) => name);
  if (!names.length) return team;
  return `${team}, ${names.length > 4 ? `${names.length} projects` : names.join(', ')}`;
}
/** What the page cannot know, in a sentence each. */
export function unseenText(r: Pick<TeamResults, 'unseen' | 'began' | 'places'>): string[] {
  const name = (id: string) => r.places.find((place) => place.id === id)?.name ?? '';
  return [
    ...(r.unseen.length
      ? [
          `MyPi does not see the pull requests of ${r.unseen.map(name).join(', ')}. What was merged there may be missing.`,
        ]
      : []),
    ...(r.began.length
      ? [
          `Pull requests count from the day they were connected: ${r.began.map((one) => `${name(one.project)} from ${dayOf(one.at)}`).join(', ')}.`,
        ]
      : []),
  ];
}
/** What Copy puts on the clipboard: for a chat or a mail, and for someone who has no account here. */
export function resultsText(r: TeamResults, team: string, now: number): string {
  const name = (id: string) => r.places.find((place) => place.id === id)?.name ?? '';
  const line = (one: Line | Wait) =>
    [titleOf(one), name(one.project) && `(${name(one.project)})`].filter(Boolean).join(' ');
  const { all, before } = r.review;
  const rules = rulesText(r.rules);
  const unchecked = r.finished.filter((one) => one.proof.state !== 'checked');
  return [
    `${whereText(r, team)}: ${periodText(r.period)}`,
    saidText(headline(r.sums)),
    ...unseenText(r),
    ...listed(
      'Got better',
      r.better.map((one) => `${line(one)}: ${valueText(one.value!, one.title ?? '')}`),
      5,
      r.lines.better,
    ),
    ...listed(
      'Checked, not used yet',
      r.waiting.map((one) => `${line(one)}, ${waitText(one, now)}`),
      5,
      r.lines.waiting,
    ),
    ...listed(
      'Finished without a full check',
      unchecked.map((one) => `${line(one)}: ${proofText(one)}`),
      5,
      r.sums.partly + r.sums.none,
    ),
    ...listed(
      'Tried without gain',
      r.without.map(({ title, project }) => `${title} (${name(project)})`),
      3,
      r.lines.without,
    ),
    ...(all.hours !== null || rules ? [''] : []),
    ...(all.hours !== null
      ? [
          `Of ${all.count} approved pull requests, half had their first approval within ${timeText(all.hours)}.${
            before?.hours == null ? '' : ` Before MyPi: ${timeText(before.hours)}.`
          }`,
        ]
      : []),
    ...(rules ? [rules] : []),
  ].join('\n');
}

// ─── Today's line ───────────────────────────────────────────────────────────────────────────────

/** Monday 00:00 UTC of the week that holds `at`. */
export function mondayOf(at: number): number {
  const day = new Date(at);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  return midnight - ((day.getUTCDay() + 6) % 7) * DAY;
}
/** Today speaks of the last week on Monday, Tuesday and Wednesday, until the person has opened its page. */
export const speaksOfLastWeek = (now: number, seen: number | null) =>
  now - mondayOf(now) < 3 * DAY && (seen ?? 0) < mondayOf(now);
export const lastWeekText = (team: string, { finished, checked }: Sums) =>
  `Last week in your projects of ${team}: ${plural(finished, 'piece')} of work finished, ${checked === finished && finished > 1 ? 'all' : checked} checked.`;
