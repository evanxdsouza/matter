// The one chart every component shares: bars, a line or a pie, drawn from a list of rows. A component
// says which two fields to plot, so no chart carries a library of its own.
import { useState, type CSSProperties } from "react";
import { tint } from "../bricks";
import { DataTable } from "./DataTable";

export type Point = { label: string; value: number };
type Shown = { points: Point[]; skipped: number };

const field = (row: unknown, key: string) => (typeof row === "object" && row !== null && Object.hasOwn(row, key) ? (row as Record<string, unknown>)[key] : undefined);

/** The rows that can be drawn. One whose value isn't a number is counted, never drawn as zero. */
export const pointsFrom = (rows: unknown, label: string, value: string): Shown => {
  const all = Array.isArray(rows) ? rows : [];
  const points = all.flatMap((r): Point[] => {
    const v = field(r, value);
    return typeof v === "number" && Number.isFinite(v) ? [{ label: String(field(r, label) ?? ""), value: v }] : [];
  });
  return { points, skipped: all.length - points.length };
};

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const short = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, notation: "compact" });
const say = (n: number) => (Math.abs(n) >= 1e6 ? short : number).format(n);

/** Round numbers from below the smallest value to above the largest, zero included. */
export const ticksFor = (values: number[], about = 4) => {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const rough = span / about;
  const scale = 10 ** Math.floor(Math.log10(rough));
  const step = scale * ([1, 2, 5, 10].find((m) => m * scale >= rough) ?? 10);
  const first = Math.floor(low / step);
  const last = Math.max(first + 1, Math.ceil(high / step));
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
};

const MAX_BARS = 30;
const MAX_LINE = 1000;
// Checked for colour blindness in this order; grey is only ever "Other".
const SLICES = ["#3a73ff", "#f47230", "#00b894", "#f2a600", "#ee7fac"];

const Bars = ({ points }: { points: Point[] }) => {
  const drawn = points.slice(0, MAX_BARS);
  const low = Math.min(0, ...drawn.map((p) => p.value));
  const span = Math.max(0, ...drawn.map((p) => p.value)) - low || 1;
  const at = (v: number) => ((v - low) / span) * 100;
  return (
    <>
      <ul className="bars">
        {drawn.map((p, i) => (
          <li key={i} title={`${p.label}: ${number.format(p.value)}`}>
            <span className="bar-label">{p.label || "(blank)"}</span>
            <span className="bar-track"><i className={p.value < 0 ? "below" : undefined} style={{ left: `${at(Math.min(0, p.value))}%`, width: `${(Math.abs(p.value) / span) * 100}%` }} /></span>
            <span className="bar-value">{say(p.value)}</span>
          </li>
        ))}
      </ul>
      {points.length > MAX_BARS && <p className="muted small">The first {MAX_BARS} of {points.length}. Group or sort the rows to see the ones that matter.</p>}
    </>
  );
};

const Line = ({ points: all }: { points: Point[] }) => {
  const [over, setOver] = useState<number | null>(null);
  const points = all.slice(0, MAX_LINE);
  const ticks = ticksFor(points.map((p) => p.value));
  const [low, high] = [ticks[0]!, ticks.at(-1)!];
  const x = (i: number) => (points.length === 1 ? 50 : (i / (points.length - 1)) * 100);
  const y = (v: number) => 100 - ((v - low) / (high - low)) * 100;
  const seen = over === null ? undefined : points[over];
  return (
    <>
      <p className="line-read small" aria-hidden>{seen ? <><b>{number.format(seen.value)}</b> {seen.label}</> : <span className="muted">Point at the line to read a value.</span>}</p>
      <div className="line">
        <div className="line-ticks" aria-hidden>{ticks.map((t) => <span key={t} style={{ top: `${y(t)}%` }}>{say(t)}</span>)}</div>
        <div
          className="line-plot"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const i = Math.round(((e.clientX - box.left) / box.width) * (points.length - 1));
            setOver(Math.min(points.length - 1, Math.max(0, i)));
          }}
          onPointerLeave={() => setOver(null)}
        >
          {ticks.map((t) => <i key={t} className={t === 0 ? "rule zero" : "rule"} style={{ top: `${y(t)}%` }} />)}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} />
          </svg>
          {seen && <i className="cross" style={{ left: `${x(over!)}%` }} />}
          {(seen || points.length === 1) && <i className="dot" style={{ left: `${x(over ?? 0)}%`, top: `${y((seen ?? points[0]!).value)}%` }} />}
        </div>
        <div className="line-ends small muted" aria-hidden><span>{points[0]!.label}</span>{points.length > 1 && <span>{points.at(-1)!.label}</span>}</div>
      </div>
      {all.length > MAX_LINE && <p className="muted small">The first {MAX_LINE} of {all.length} points.</p>}
    </>
  );
};

/** At most five slices and "Other": past that nobody can tell them apart. */
export const slices = (points: Point[]) => {
  const ranked = points.filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
  if (ranked.length <= SLICES.length) return ranked;
  const kept = ranked.slice(0, SLICES.length);
  return [...kept, { label: "Other", value: ranked.slice(SLICES.length).reduce((sum, p) => sum + p.value, 0) }];
};

const Pie = ({ points }: { points: Point[] }) => {
  if (points.some((p) => p.value < 0)) return <p className="empty muted">A pie can't show numbers below zero. Use bars for these.</p>;
  const parts = slices(points);
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (!total) return <p className="empty muted">Every value is zero, so there are no slices.</p>;
  let turned = 0;
  return (
    <div className="pie">
      <svg viewBox="0 0 42 42" aria-hidden>
        {parts.map((p, i) => {
          const share = (p.value / total) * 100;
          const gap = parts.length > 1 ? Math.min(0.6, share / 2) : 0;
          const arc = <circle key={i} cx="21" cy="21" r="15.9155" pathLength={100} stroke={SLICES[i] ?? "var(--grey)"} strokeDasharray={`${share - gap} ${100 - share + gap}`} strokeDashoffset={25 - turned} />;
          turned += share;
          return arc;
        })}
      </svg>
      <ul>
        {parts.map((p, i) => (
          <li key={i}><i style={tint(SLICES[i] ?? "var(--grey)") as CSSProperties} aria-hidden /><span>{p.label || "(blank)"}</span><b>{say(p.value)}</b><span className="muted">{Math.round((p.value / total) * 1000) / 10}%</span></li>
        ))}
      </ul>
    </div>
  );
};

const SHAPES = { bar: Bars, line: Line, pie: Pie };

export const Chart = ({ as, points: rows, label, value, title, empty }: { as: keyof typeof SHAPES; points: unknown; label: string; value: string; title: string; empty: string }) => {
  const { points, skipped } = pointsFrom(rows, label, value);
  const Shape = SHAPES[as];
  return (
    <figure className="chart" aria-label={title}>
      {points.length ? <Shape points={points} /> : <p className="empty muted">{empty}</p>}
      {skipped > 0 && <p className="muted small">{skipped} left out: no number to draw.</p>}
      {points.length > 0 && <details><summary className="small muted">See the numbers</summary><DataTable rows={points} empty="" /></details>}
    </figure>
  );
};
