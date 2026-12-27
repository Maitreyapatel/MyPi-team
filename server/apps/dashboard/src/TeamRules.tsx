// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team's two weekly lines (0.34, STEP2 R12), on its Projects tab beside the Evidence panel: team
// rules made each week, and times a reviewer said a rule again, over the last 12 weeks. Counts
// of work, never of people: no name anywhere. A week with none reads 0. The chart has a hover
// readout and a table view; each line has its own colour and mark, and its value at its end.
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { api, part } from './api.js';
import { useLoad } from './hooks.js';
import { countAxis, weekDay, weekName, weeksText } from './rule-weeks.js';
import type { RuleWeek, RuleWeeks, TeamWorkspace } from './types.js';
import { Section, Waiting } from './ui.js';

/** The two lines, in a fixed order: each keeps its colour and its mark. */
const SERIES = [
  { key: 'made', name: 'Rules made', end: 'made', mark: 'dot' },
  { key: 'again', name: 'Said again', end: 'again', mark: 'square' },
] as const;
type Series = (typeof SERIES)[number];
const HEIGHT = 190;
const PAD = { l: 34, r: 66, t: 14, b: 30 };

/** A series' mark: a dot for rules made, a square for said again. */
function Mark({ s, x, y, r = 4 }: { s: Series; x: number; y: number; r?: number }) {
  return s.mark === 'dot' ? (
    <circle className={`point ${s.key}`} cx={x} cy={y} r={r} />
  ) : (
    <rect className={`point ${s.key}`} x={x - r} y={y - r} width={r * 2} height={r * 2} rx={1} />
  );
}
/** The legend's key: a short line with the series' mark. */
function Key({ s }: { s: Series }) {
  return (
    <svg className="key" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">
      <line className={`line ${s.key}`} x1="1" x2="21" y1="6" y2="6" />
      <Mark s={s} x={11} y={6} r={3.5} />
    </svg>
  );
}

function WeekChart({ weeks }: { weeks: RuleWeek[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Drawn at its real width, so the text keeps its size on a phone.
    const watch = new ResizeObserver(() => setWidth(Math.max(260, Math.round(el.clientWidth))));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const n = weeks.length;
  const { top, step } = countAxis(Math.max(0, ...weeks.flatMap((w) => [w.made, w.again])));
  const plotW = width - PAD.l - PAD.r;
  const plotH = HEIGHT - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
  const y = (v: number) => PAD.t + plotH - (v / top) * plotH;
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  // Week names under the axis, counted back from this week: every 4th, every 6th on a phone.
  const every = width < 480 ? 6 : 4;
  const named = weeks.map((_, i) => (n - 1 - i) % every === 0);
  // The values at the lines' ends, moved apart when they would touch.
  const last = n - 1;
  const ends = SERIES.map((s) => y(weeks[last]![s.key]));
  if (Math.abs(ends[0]! - ends[1]!) < 13) {
    const middle = (ends[0]! + ends[1]!) / 2;
    const made = weeks[last]!.made >= weeks[last]!.again;
    ends[0] = middle + (made ? -7 : 7);
    ends[1] = middle + (made ? 7 : -7);
  }
  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - PAD.l) / plotW) * (n - 1));
    setAt(Math.min(n - 1, Math.max(0, i)));
  };
  const shown = at === null ? null : weeks[at]!;
  return (
    <div className="rule-weeks-plot" ref={box}>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`Team rules made and said again each week. ${weeksText(weeks)}`}
        onPointerMove={onMove}
        onPointerLeave={() => setAt(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line
              className={v ? 'grid' : 'axis'}
              x1={PAD.l}
              x2={PAD.l + plotW}
              y1={y(v)}
              y2={y(v)}
            />
            <text className="tick" x={PAD.l - 8} y={y(v) + 4} textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {weeks.map((week, i) =>
          named[i] ? (
            <text
              key={week.from}
              className="tick"
              x={x(i)}
              y={HEIGHT - 8}
              textAnchor={i === last ? 'end' : 'middle'}
            >
              {i === last ? 'This week' : weekDay(week.from)}
            </text>
          ) : null,
        )}
        {shown && <line className="crosshair" x1={x(at!)} x2={x(at!)} y1={PAD.t} y2={y(0)} />}
        {SERIES.map((s) => (
          <g key={s.key}>
            <path
              className={`line ${s.key}`}
              d={weeks.map((w, i) => `${i ? 'L' : 'M'}${x(i)},${y(w[s.key])}`).join('')}
            />
            {weeks.map((w, i) => (
              <Mark key={w.from} s={s} x={x(i)} y={y(w[s.key])} r={i === at ? 5 : 4} />
            ))}
          </g>
        ))}
        {SERIES.map((s, j) => (
          <text key={s.key} className="end" x={x(last) + 10} y={ends[j]! + 4}>
            {weeks[last]![s.key]} {s.end}
          </text>
        ))}
      </svg>
      {shown && (
        <div
          className="rule-weeks-tip"
          style={{
            left: `${(x(at!) / width) * 100}%`,
            // Beside the crosshair, never on it: to its left in the later half of the weeks.
            transform: `translateX(${at! > n / 2 ? 'calc(-100% - 10px)' : '10px'})`,
          }}
          aria-hidden="true"
        >
          <div className="small muted">{weekName(weeks, at!)}</div>
          {SERIES.map((s) => (
            <div key={s.key}>
              <Key s={s} /> <strong>{shown[s.key]}</strong> {s.name.toLowerCase()}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The same weeks as a table: newest first. */
function WeekTable({ weeks }: { weeks: RuleWeek[] }) {
  return (
    <div className="rule-weeks-table">
      <table>
        <thead>
          <tr>
            <th scope="col">Week</th>
            {SERIES.map((s) => (
              <th key={s.key} scope="col">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks
            .map((week, i) => ({ week, i }))
            .reverse()
            .map(({ week, i }) => (
              <tr key={week.from}>
                <th scope="row">{weekName(weeks, i)}</th>
                <td>{week.made}</td>
                <td>{week.again}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

export function TeamRules({ team }: { team: TeamWorkspace }) {
  const loaded = useLoad(
    () => api.get<RuleWeeks>(`teams/${part(team.id)}/rules`),
    `team-rules:${team.id}`,
  );
  const [table, setTable] = useState(false);
  const id = useId();
  const weeks = loaded.data?.weeks;
  return (
    <Section title="Team rules">
      <p className="muted small">
        Each week, the team rules made and the times a reviewer said one again. Counts of work,
        never of people.
      </p>
      {!weeks?.length ? (
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      ) : (
        <figure className="rule-weeks" aria-labelledby={id}>
          <figcaption id={id}>{weeksText(weeks)}</figcaption>
          <div className="rule-weeks-head">
            <span className="rule-weeks-legend small">
              {SERIES.map((s) => (
                <span key={s.key}>
                  <Key s={s} /> {s.name}
                </span>
              ))}
            </span>
            <button className="link small" aria-pressed={table} onClick={() => setTable(!table)}>
              {table ? 'Chart' : 'Table'}
            </button>
          </div>
          {table ? <WeekTable weeks={weeks} /> : <WeekChart weeks={weeks} />}
        </figure>
      )}
    </Section>
  );
}
