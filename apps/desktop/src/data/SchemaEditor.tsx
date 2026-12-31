// Define a kind of data without writing JSON. Flat fields only; anything nested is edited as
// JSON, which the same checker validates. The host checks again when it registers.
import { useMemo, useState } from "react";
import { checkSchemaDefinition, type SchemaDefinition } from "@matter/protocol";
import { errorText, schemaHost } from "../host";
import { buildSchema, draftsOf, emptyField, KINDS, nextMinor, type FieldDraft, type Kind } from "./fields";

type Props = { base?: SchemaDefinition; onDone: (ref: string) => void; onCancel: () => void };

// Checker paths in the words the editor uses: "/title" is the Name box, "/definition/properties/due" is "due".
const where = (path: string) =>
  ({ "/title": "Name", "/id": "Identifier", "/version": "Version", "/definition/properties/": "A field" })[path] ??
  (path.replace(/^\/definition\/properties\//, "").replaceAll("/properties/", ".").replace(/^\//, "") || "Schema");

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "thing";

export const SchemaEditor = ({ base, onDone, onCancel }: Props) => {
  const startFields = base ? draftsOf(base) : [{ ...emptyField(), name: "name", required: true }];
  const [meta, setMeta] = useState({
    title: base?.title ?? "",
    id: base?.id ?? "",
    version: base ? nextMinor(base.version) : "1.0.0",
    description: base?.description ?? "",
  });
  const [fields, setFields] = useState<FieldDraft[]>(startFields ?? []);
  const [json, setJson] = useState<string | null>(startFields ? null : JSON.stringify({ ...base, version: nextMinor(base!.version) }, null, 2));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const id = meta.id || `my.${slug(meta.title)}`;
  const doc = useMemo<unknown>(() => {
    if (json === null) return buildSchema({ ...meta, id }, fields);
    try {
      return JSON.parse(json);
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e));
    }
  }, [json, meta, id, fields]);
  const problems = doc instanceof Error ? [{ path: "", message: `not JSON: ${doc.message}` }] : checkSchemaDefinition(doc);
  const dupes = json === null && new Set(fields.map((f) => f.name)).size !== fields.length;

  const set = (i: number, patch: Partial<FieldDraft>) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const register = async () => {
    setSaving(true);
    try {
      onDone(await schemaHost.register(doc as SchemaDefinition));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="data-card" aria-label="Define a kind of data">
      <h2>{base ? `New version of ${base.title}` : "New kind of data"}</h2>
      {json === null ? (
        <>
          <div className="data-grid">
            <label>Name<input value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} placeholder="Assignment" /></label>
            <label>Identifier<input value={meta.id} disabled={!!base} onChange={(e) => setMeta({ ...meta, id: e.target.value })} placeholder={id} /></label>
            <label>Version<input value={meta.version} onChange={(e) => setMeta({ ...meta, version: e.target.value })} /></label>
            <label className="wide">Description<input value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} /></label>
          </div>
          <table className="dtable fields">
            <thead>
              <tr><th>Field</th><th>Type</th><th>Required</th><th>Default</th><th>Min</th><th>Max</th><th>Choices</th><th /></tr>
            </thead>
            <tbody>
              {fields.map((f, i) => (
                <tr key={i}>
                  <td><input aria-label="Field name" value={f.name} onChange={(e) => set(i, { name: e.target.value.replace(/\s+/g, "_") })} /></td>
                  <td>
                    <select aria-label="Field type" value={f.kind} onChange={(e) => set(i, { kind: e.target.value as Kind })}>
                      {Object.entries(KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                  </td>
                  <td><input type="checkbox" aria-label="Required" checked={f.required} onChange={(e) => set(i, { required: e.target.checked })} /></td>
                  <td><input aria-label="Default" value={f.defaultValue} onChange={(e) => set(i, { defaultValue: e.target.value })} /></td>
                  <td><input aria-label="Minimum" className="short" value={f.min} onChange={(e) => set(i, { min: e.target.value })} /></td>
                  <td><input aria-label="Maximum" className="short" value={f.max} onChange={(e) => set(i, { max: e.target.value })} /></td>
                  <td><input aria-label="Choices" value={f.choices} disabled={f.kind !== "choice"} placeholder="a, b, c" onChange={(e) => set(i, { choices: e.target.value })} /></td>
                  <td><button className="link" onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <button onClick={() => setFields((fs) => [...fs, emptyField()])}>Add field</button>{" "}
            <button className="link" onClick={() => setJson(JSON.stringify(doc, null, 2))}>Edit as JSON</button>
          </p>
        </>
      ) : (
        <label className="wide">
          Schema (matter/schema/v1)
          <textarea className="json" rows={18} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
        </label>
      )}
      {(problems.length > 0 || dupes) && (
        <ul className="problems" aria-live="polite">
          {dupes && <li>Two fields have the same name.</li>}
          {problems.slice(0, 8).map((p, i) => <li key={i}>{where(p.path)}: {p.message}</li>)}
        </ul>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="actions">
        <button className="primary" disabled={saving || problems.length > 0 || dupes} onClick={register}>{saving ? "Saving…" : "Save kind of data"}</button>
        <button className="link" onClick={onCancel}>Cancel</button>
      </p>
      <p className="muted small">Saved versions never change. To change a kind of data later, save a new version and migrate collections to it.</p>
    </section>
  );
};
