import { LiveApp } from "./LiveApp";
import { BRICKS, COLORS, POSES, stackOrder, type Pose } from "./formations";

export const brickVars = (p: Pose) => ({ "--x": p.x, "--y": p.y, zIndex: stackOrder(p.y), opacity: p.hidden ? 0 : 1 });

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
          <LiveApp />
        </div>
      </div>
    </div>
  );
}
