// Picking a block: the same list wherever one can be added. It offers what's installed and what
// ships beside Matter alike; picking one of those installs it first, which gives it no access.
import { useMemo, useState } from "react";
import { packageRef, type Graph, type Manifest } from "@matter/protocol";
import { Brick } from "./bricks";
import { packages } from "./builtins";
import { asksTo, GROUPS, groupOf, pickable, recent, search, takesAndGives, used, type Group } from "./catalog";
import { linksInto, obvious } from "./connect";
import { fieldLabel } from "./data/fields";
import { errorText } from "./host";
import { installFor, shelf } from "./install";
import { nameOf } from "./simple";

type Props = {
  graph?: Graph;
  /** The block it goes beside: what fits after it comes first. */
  near?: string;
  onPick: (m: Manifest) => void;
  autoFocus?: boolean;
};

export const Picker = ({ graph, near, onPick, autoFocus }: Props) => {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<Group | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = useMemo(pickable, []);
  const access = useMemo(() => {
    const index = new Map([...shelf, ...packages]);
    return new Map(all.filter((m) => m.capabilities?.length).map((m) => [m.id, asksTo(m, index).join("; ")]));
  }, [all]);
  const beside = near && graph?.instances[near] ? near : undefined;
  const fits = useMemo(
    () => new Map(graph && beside ? all.flatMap((m) => {
      const links = linksInto(graph, packages, beside, m).filter((l) => l.exact);
      const best = obvious(links);
      return links.length ? [[m.id, best ? `Takes ${fieldLabel(best.from.split(".")[1]!).toLowerCase()} from ${nameOf(graph, beside)}` : "Fits. You choose the connection"] as const] : [];
    }) : []),
    [graph, beside, all],
  );
  const found = search(all, query).filter((m) => !group || groupOf(m) === group);
  const plain = !query && !group;

  const pick = async (m: Manifest) => {
    setBusy(true);
    setError(null);
    try {
      await installFor({ instances: { it: { package: packageRef(m) } } });
      used(m.id);
      onPick(packages.get(packageRef(m))!);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const rows = (label: string, list: Manifest[]) =>
    list.length > 0 && (
      <section key={label} aria-label={label}>
        <h4>{label}</h4>
        <ul className="palette">
          {list.map((m) => (
            <li key={m.id}>
              <button onClick={() => void pick(m)} disabled={busy} title={takesAndGives(m)}>
                <Brick of={m} />
                <strong>{m.title}</strong>
                <span className="muted small">{m.description}</span>
                {fits.has(m.id) && <span className="fits small">{fits.get(m.id)}</span>}
                {access.get(m.id) && <span className="asks small">Asks to {access.get(m.id)}</span>}
                {query && <span className="muted small">{takesAndGives(m)}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  const lately = recent().flatMap((id) => all.filter((m) => m.id === id));
  return (
    <div className="picker">
      <input type="search" aria-label="Search blocks" placeholder="Search blocks" autoFocus={autoFocus} value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="chips" role="group" aria-label="Kind of block">
        {GROUPS.map((g) => <button key={g} aria-pressed={group === g} onClick={() => setGroup(group === g ? null : g)}>{g}</button>)}
      </div>
      {error && <p className="error small" role="alert">{error}</p>}
      {plain && graph && beside && rows(`Goes well after ${nameOf(graph, beside)}`, found.filter((m) => fits.get(m.id)?.startsWith("Takes")).slice(0, 6))}
      {plain && rows("Used lately", lately)}
      {query ? rows(`${found.length} found`, found) : GROUPS.map((g) => rows(g, found.filter((m) => groupOf(m) === g)))}
      {found.length === 0 && <p className="muted small">No block matches “{query}”. Try a plainer word, or make your own in the workshop.</p>}
    </div>
  );
};
