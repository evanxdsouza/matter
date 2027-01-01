// The proposed app, drawn and working, on made-up answers. Its views get a host that refuses
// everything, so nothing in here can reach the person's lists, files, the web or a model.
import { useEffect, useMemo, useState } from "react";
import type { PackageIndex } from "@matter/protocol";
import { actOut, openBench, type AppCheck, type Review, type Session, type StageKit } from "@matter/runtime";
import { AppView } from "./AppView";
import { Ground } from "./blocks/shared";
import type { ScopedHost } from "./host";

const no = () => Promise.reject({ code: "SIMULATED", message: "This is a trial run with sample data. It can't reach your lists or files." });
const sealed: ScopedHost = { list: no, create: no, update: no, remove: no, importSources: no, readAsset: no };
const hostFor = () => sealed;
const PLAIN: AppCheck = { name: "Nothing filled in", expect: {} };

export const Trial = ({ review, packages, kit }: { review: Review; packages: PackageIndex; kit: StageKit }) => {
  const samples = useMemo(() => [...review.checks, PLAIN], [review]);
  const [picked, setPicked] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const sample = samples[picked] ?? PLAIN;
  const graph = review.change.graph;
  useEffect(() => {
    const s = openBench(graph, sample, packages, kit);
    setSession(s);
    void s.idle().then(() => actOut(s, sample.act ?? []));
    return () => s.dispose();
  }, [graph, sample, packages, kit]);
  const ground = useMemo(() => ({ packages, hostFor }), [packages]);
  return (
    <section className="trial" aria-label="Trial run">
      <header className="row">
        <span className="badge">Sample data</span>
        <p className="muted small">Try it. Nothing here is real: pages, files and entries are made up, and nothing is saved.</p>
        <label className="small">Show <select value={picked} onChange={(e) => setPicked(Number(e.target.value))}>{samples.map((s, i) => <option key={i} value={i}>{s.name}</option>)}</select></label>
      </header>
      <Ground value={ground}>{session && !session.disposed && <AppView graph={graph} session={session} />}</Ground>
    </section>
  );
};
