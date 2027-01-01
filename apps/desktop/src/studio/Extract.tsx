// Turning picked blocks into a component: what crosses the edge of the selection becomes its
// inputs and outputs, and the person names them. It's installed on its own first; the app only
// changes when they save the draft that now uses it.
import { useMemo, useState } from "react";
import { packageRef, validatePackage, type Graph, type PackageIndex } from "@matter/protocol";
import { buildComponent, findComponent, replaceWith, type Naming, type PatchOp } from "@matter/runtime";
import { freshId } from "../draft";
import { draftHost, errorText } from "../host";
import { installMade } from "../install";
import { accessLines, draftFrom, nextVersion, slug } from "./draft";

type Props = { graph: Graph; picked: string[]; packages: PackageIndex; onDone: (ops: PatchOp[], instance: string) => void; onCancel: () => void };

export const Extract = ({ graph, picked, packages, onDone, onCancel }: Props) => {
  const found = useMemo(() => findComponent(graph, packages, picked), [graph, packages, picked]);
  const [title, setTitle] = useState("");
  const [about, setAbout] = useState("");
  const [names, setNames] = useState<{ inputs: Record<string, string>; outputs: Record<string, string> }>({ inputs: {}, outputs: {} });
  const [settings, setSettings] = useState<Record<string, string>>(() => Object.fromEntries(found.settings.filter((s) => s.suggested).map((s) => [s.name, s.name])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const id = `my.${slug(title)}`;
  const naming: Naming = { id, version: nextVersion(id, packages), title: title.trim(), ...(about.trim() ? { description: about.trim() } : {}), ...names, settings };
  const made = title.trim() && !found.problems.length ? buildComponent(graph, packages, found, naming) : null;
  const clash = (["inputs", "outputs"] as const).some((dir) => { const all = found[dir].map((o) => names[dir][o.name] || o.name); return new Set(all).size < all.length; });
  const problems = clash ? ["Two inputs or two outputs have the same name."] : made ? validatePackage(made, packages).map((p) => p.message) : found.problems;

  const make = async () => {
    if (!made) return;
    setBusy(true);
    setError(null);
    try {
      await installMade(made);
      // It's on the bench too, ready for its next version. Losing that copy loses nothing.
      await draftHost.save(draftFrom(made, packages));
      const instance = freshId(graph, slug(title).replace(/-./g, (s) => s[1]!.toUpperCase()));
      onDone(replaceWith(graph, found, made, naming, instance), instance);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const openings = (dir: "inputs" | "outputs", label: string) => (
    <fieldset>
      <legend>{label}</legend>
      {found[dir].length === 0 && <p className="muted small">Nothing.</p>}
      {found[dir].map((o) => (
        <label key={o.name} className="form-field">
          <span className="small">{o.inside.map((e) => `${e.instance}.${e.port}`).join(" and ")}</span>
          <input defaultValue={o.name} maxLength={64} pattern="[a-zA-Z][a-zA-Z0-9_]*" onChange={(e) => setNames({ ...names, [dir]: { ...names[dir], [o.name]: e.target.value.trim() || o.name } })} />
        </label>
      ))}
    </fieldset>
  );
  const access = made && !problems.length ? accessLines(made, packages) : [];
  return (
    <form className="extract" onSubmit={(e) => (e.preventDefault(), void make())}>
      <h3>Make a component</h3>
      <p className="muted small">From {picked.join(", ")}. One block takes their place here, and you can use it in your other apps too.</p>
      <label className="form-field"><span>Name</span><input autoFocus required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="form-field"><span>What it's for</span><textarea rows={2} maxLength={2000} value={about} onChange={(e) => setAbout(e.target.value)} /></label>
      {openings("inputs", "Goes in")}
      {openings("outputs", "Comes out")}
      {found.settings.length > 0 && (
        <fieldset>
          <legend>Settings each app can change</legend>
          {found.settings.map((s) => (
            <label key={s.name}>
              <input type="checkbox" checked={s.name in settings} onChange={(e) => { const { [s.name]: _off, ...rest } = settings; setSettings(e.target.checked ? { ...rest, [s.name]: s.name } : rest); }} /> {s.instance}: {s.key}
            </label>
          ))}
        </fieldset>
      )}
      {access.length > 0 && <div className="access small"><strong>Each app that uses it will ask to</strong><ul>{access.map((a) => <li key={a}>{a}</li>)}</ul></div>}
      {(error || problems.length > 0) && <div className="problems small" role="alert"><ul>{[...problems, ...(error ? [error] : [])].map((p) => <li key={p}>{p}</li>)}</ul></div>}
      <div className="actions">
        <button className="primary" disabled={busy || !made || problems.length > 0}>{busy ? "Making it…" : made ? `Make ${packageRef(made)}` : "Make it"}</button>
        <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
};
