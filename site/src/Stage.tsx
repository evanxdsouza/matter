import { BRICKS, COLORS, FORMATIONS, POSES, type Pose, type Wire } from "./formations";

const ROW = 1.2; // a brick is 1.2 studs tall

export const brickVars = (p: Pose) => ({
  "--x": p.x,
  "--y": p.y,
  zIndex: 20 - Math.round(p.y),
  opacity: p.ghost ? 0.38 : 1,
});

function wirePath({ from: [x1, r1], to: [x2, r2] }: Wire) {
  const [y1, y2] = [r1 * ROW, r2 * ROW];
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  const bend = Math.abs(x2 - x1) / 2;
  return `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
}

function RefusedMark({ x, y }: { x: number; y: number }) {
  const s = 0.28;
  return (
    <g stroke={COLORS.R} strokeWidth={0.14} strokeLinecap="round">
      <circle cx={x} cy={y} r={0.5} fill="#132a24" strokeWidth={0.1} />
      <path d={`M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}`} />
    </g>
  );
}

/** Decorative: every scene is described in the text beside it. */
export function Stage() {
  return (
    <div className="stage" aria-hidden="true">
      <div className="stage-grid">
        {FORMATIONS.map((f, i) => (
          <div key={f.id} data-layer={i} className="absolute inset-0" style={{ opacity: i === 0 ? 1 : 0 }}>
            {f.wires && (
              <svg className="absolute inset-0 size-full overflow-visible" viewBox={`0 0 20 ${11 * ROW}`}>
                {f.wires.map((w, k) => (
                  <path
                    key={k}
                    d={wirePath(w)}
                    fill="none"
                    stroke={w.refused ? COLORS.R : COLORS.M}
                    strokeWidth={0.12}
                    strokeDasharray={w.refused ? "0.3 0.25" : undefined}
                    strokeLinecap="round"
                  />
                ))}
                {f.wires
                  .filter((w) => w.refused)
                  .map((w, k) => (
                    <RefusedMark key={k} x={(w.from[0] + w.to[0]) / 2} y={((w.from[1] + w.to[1]) / 2) * ROW} />
                  ))}
              </svg>
            )}
            {f.labels?.map((l) => (
              <span
                key={l.text + l.x}
                className="stage-label"
                data-chip={l.chip || undefined}
                style={{ "--x": l.x, "--y": l.y } as React.CSSProperties}
              >
                {l.text}
              </span>
            ))}
          </div>
        ))}
        {BRICKS.map((b) => (
          <div
            key={b.id}
            className="brick"
            data-brick={b.id}
            style={{ "--len": b.len, "--c": COLORS[b.color], ...brickVars(POSES[0][b.id]) } as React.CSSProperties}
          >
            <div className="brick-studs">
              {Array.from({ length: b.len }, (_, s) => (
                <span key={s} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
