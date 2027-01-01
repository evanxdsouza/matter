import { DEMOS, POINTER, type Actor } from "./demos";
import { BRICKS, COLORS, FORMATIONS, POSES, stackOrder, type Pose, type Wire } from "./formations";

const ROW = 1.2; // a brick is 1.2 studs tall

export const brickVars = (p: Pose) => ({
  "--x": p.x,
  "--y": p.y,
  zIndex: stackOrder(p.y),
  opacity: p.hidden ? 0 : p.ghost ? 0.38 : 1,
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
      <circle cx={x} cy={y} r={0.5} fill="#ffffff" strokeWidth={0.1} />
      <path d={`M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}`} />
    </g>
  );
}

// Loose bricks that frame the page and scatter to new spots with every scene.
const LOOSE: { len: number; color: keyof typeof COLORS }[] = [
  { len: 2, color: "R" }, { len: 1, color: "Y" }, { len: 2, color: "B" }, { len: 1, color: "G" },
  { len: 3, color: "Y" }, { len: 1, color: "M" }, { len: 2, color: "W" }, { len: 1, color: "R" },
  { len: 2, color: "G" }, { len: 1, color: "B" }, { len: 2, color: "M" }, { len: 1, color: "W" },
  { len: 2, color: "Y" }, { len: 1, color: "R" }, { len: 3, color: "B" }, { len: 1, color: "G" },
];

function Studs({ len }: { len: number }) {
  return (
    <div className="brick-studs">
      {Array.from({ length: len }, (_, s) => (
        <span key={s} />
      ))}
    </div>
  );
}

function ActorView({ id, x, y, len, color, text, chip, on }: Actor) {
  const at = { "--x": x, "--y": y } as React.CSSProperties;
  if (id === POINTER)
    return (
      <svg data-actor={id} className="actor pointer" viewBox="0 0 20 24" style={at}>
        <path d="M2 2v17l4.6-4 3 6.6 3.4-1.5-3-6.4h6.3z" fill="#15171f" stroke="#ffffff" strokeWidth={1.6} strokeLinejoin="round" />
      </svg>
    );
  if (text)
    return (
      <span data-actor={id} className="actor stage-label" data-chip={chip || undefined} data-on={on || undefined} style={at}>
        {text}
      </span>
    );
  return (
    <div data-actor={id} className="actor brick" style={{ ...at, "--len": len, "--c": COLORS[color!] } as React.CSSProperties}>
      <Studs len={len!} />
    </div>
  );
}

/** Decorative: every scene is described in its text. The whole screen behind the content. */
export function Stage() {
  return (
    <div className="stage-layer" aria-hidden="true">
      {LOOSE.map((b, i) => (
        <div
          key={i}
          className="brick loose"
          data-loose
          style={{ "--len": b.len, "--c": COLORS[b.color] } as React.CSSProperties}
        >
          <Studs len={b.len} />
        </div>
      ))}
      <div className="board" data-board>
      <div className="stage-grid">
        {FORMATIONS.map((f, i) => (
          <div key={f.id} data-layer={i} className="picture-layer" style={{ opacity: i === 0 ? 1 : 0 }}>
            {f.wires && (
              <svg className="absolute inset-0 size-full overflow-visible" viewBox={`0 0 20 ${11 * ROW}`}>
                {f.wires.map((w, k) => (
                  <path
                    key={k}
                    d={wirePath(w)}
                    fill="none"
                    stroke={w.refused ? COLORS.R : "#7a8496"}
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
                key={`${l.x}:${l.y}`}
                className="stage-label"
                data-at={`${l.x}:${l.y}`}
                data-on={l.on || undefined}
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
            <Studs len={b.len} />
          </div>
        ))}
        {FORMATIONS.map((f, i) => (
          <div key={f.id} data-demo={i}>
            {DEMOS[f.id].actors?.map((a) => <ActorView key={a.id} {...a} />)}
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
