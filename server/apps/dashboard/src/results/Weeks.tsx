// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What a team finished in each of the last 12 weeks (0.37): one bar a week, the checked part below, the rest on top. Work is
// counted, people are not. The weeks outside the chosen time are paler. A hover readout, and the same as a table.
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { countAxis, weekDay } from '../rule-weeks.js';
import type { TeamResults } from './model.js';

type Week = TeamResults['weeks'][number];
/** The two parts of a bar, from its foot up. Each keeps its colour. */
const PARTS = [
  { key: 'checked', name: 'Check passed' },
  { key: 'other', name: 'No full check' },
] as const;
const HEIGHT = 180;
const PAD = { l: 34, r: 8, t: 18, b: 28 };
const nameOf = (weeks: Week[], i: number) =>
  i === weeks.length - 1
    ? `This week, from ${weekDay(weeks[i]!.from)}`
    : `Week of ${weekDay(weeks[i]!.from)}`;
/** A bar's part: round at its upper end when it is the top one, straight at the foot. */
const box = (x: number, y: number, w: number, h: number, top: boolean) => {
  const r = top ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

function Bars({ weeks, from, to }: { weeks: Week[]; from: number; to: number }) {
  const place = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = place.current;
    if (!el) return;
    // Drawn at its real width, so the text keeps its size on a phone.
    const watch = new ResizeObserver(() => setWidth(Math.max(260, Math.round(el.clientWidth))));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const n = weeks.length;
  const sum = (week: Week) => week.checked + week.other;
  const { top, step } = countAxis(Math.max(0, ...weeks.map(sum)));
  const plotW = width - PAD.l - PAD.r;
  const plotH = HEIGHT - PAD.t - PAD.b;
  const slot = plotW / n;
  const bar = Math.min(26, slot * 0.62);
  const x = (i: number) => PAD.l + slot * (i + 0.5);
  const y = (v: number) => PAD.t + plotH - (v / top) * plotH;
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  // Names under the axis, counted back from this week: every 2nd, on a phone every 4th.
  const every = width < 480 ? 4 : 2;
  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * width;
    setAt(Math.min(n - 1, Math.max(0, Math.floor((px - PAD.l) / slot))));
  };
  const shown = at === null ? null : weeks[at]!;
  return (
    <div className="result-weeks-plot" ref={place}>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`Pieces of work finished each week, and how many had a check that passed. ${weeks
          .map((week, i) => `${nameOf(weeks, i)}: ${sum(week)}, ${week.checked} checked.`)
          .join(' ')}`}
        onPointerMove={onMove}
        onPointerLeave={() => setAt(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line
              className={v ? 'grid' : 'axis'}
              x1={PAD.l}
              x2={width - PAD.r}
              y1={y(v)}
              y2={y(v)}
            />
            <text className="tick" x={PAD.l - 8} y={y(v) + 4} textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {weeks.map((week, i) => {
          const inside = week.from >= from && week.from < to;
          const all = sum(week);
          // Two parts have a gap of 2 between them.
          const gap = week.checked && week.other ? 2 : 0;
          return (
            <g
              key={week.from}
              className={`${inside ? 'inside' : 'outside'}${i === at ? ' at' : ''}`}
            >
              {week.checked > 0 && (
                <path
                  className="part checked"
                  d={box(x(i) - bar / 2, y(week.checked), bar, y(0) - y(week.checked), !week.other)}
                />
              )}
              {week.other > 0 && (
                <path
                  className="part other"
                  d={box(
                    x(i) - bar / 2,
                    y(all),
                    bar,
                    Math.max(1, y(week.checked) - y(all) - gap),
                    true,
                  )}
                />
              )}
              {inside && all > 0 && (
                <text className="end" x={x(i)} y={y(all) - 5} textAnchor="middle">
                  {all}
                </text>
              )}
              {(n - 1 - i) % every === 0 && (
                <text className="tick" x={x(i)} y={HEIGHT - 8} textAnchor="middle">
                  {weekDay(week.from)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {shown && (
        <div
          className="rule-weeks-tip"
          style={{
            left: `${(x(at!) / width) * 100}%`,
            transform: `translateX(${at! >= n / 2 ? 'calc(-100% - 18px)' : '18px'})`,
          }}
          aria-hidden="true"
        >
          <div className="small muted">{nameOf(weeks, at!)}</div>
          {[...PARTS].reverse().map((part) => (
            <div key={part.key}>
              <span className={`result-key ${part.key}`} /> <strong>{shown[part.key]}</strong>{' '}
              {part.name.toLowerCase()}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function Table({ weeks }: { weeks: Week[] }) {
  return (
    <div className="rule-weeks-table">
      <table>
        <thead>
          <tr>
            <th scope="col">Week</th>
            <th scope="col">Finished</th>
            <th scope="col">Check passed</th>
          </tr>
        </thead>
        <tbody>
          {weeks
            .map((week, i) => ({ week, i }))
            .reverse()
            .map(({ week, i }) => (
              <tr key={week.from}>
                <th scope="row">{nameOf(weeks, i)}</th>
                <td>{week.checked + week.other}</td>
                <td>{week.checked}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
export function ResultWeeks({ weeks, period }: Pick<TeamResults, 'weeks' | 'period'>) {
  const [table, setTable] = useState(false);
  const id = useId();
  return (
    <figure className="result-weeks" aria-labelledby={id}>
      <div className="rule-weeks-head">
        <figcaption id={id} className="small muted">
          Finished each week, the last 12
        </figcaption>
        <span className="rule-weeks-legend small">
          {PARTS.map((part) => (
            <span key={part.key}>
              <span className={`result-key ${part.key}`} /> {part.name}
            </span>
          ))}
        </span>
        <button className="link small" aria-pressed={table} onClick={() => setTable(!table)}>
          {table ? 'Chart' : 'Table'}
        </button>
      </div>
      {table ? <Table weeks={weeks} /> : <Bars weeks={weeks} from={period.from} to={period.to} />}
    </figure>
  );
}
