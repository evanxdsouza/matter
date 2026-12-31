// A record form generated from its schema. Validation here is only for quick feedback:
// the host checks again and its answer is the one that counts.
import { useState } from "react";
import { validateRecord, type FieldSchema, type SchemaDefinition } from "@matter/protocol";
import { errorText, type DataRecord } from "../host";
import { inputText, isNullable, parseInput } from "./fields";

type Props = {
  schema: SchemaDefinition;
  record?: DataRecord;
  onSave: (values: Record<string, unknown>) => Promise<unknown>;
  onCancel: () => void;
};

const Input = ({ name, node, value, onChange }: { name: string; node: FieldSchema; value: string | boolean; onChange: (v: string | boolean) => void }) => {
  const base = Array.isArray(node.type) ? node.type[0] : node.type;
  if (base === "boolean") return <input id={`f-${name}`} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  if (node.enum) {
    return (
      <select id={`f-${name}`} value={String(value)} onChange={(e) => onChange(e.target.value)}>
        <option value="">{isNullable(node) ? "—" : "Choose…"}</option>
        {node.enum.map((v) => <option key={String(v)} value={String(v)}>{String(v)}</option>)}
      </select>
    );
  }
  if (base === "object" || (base === "array" && !(node.items && !Array.isArray(node.items.type) && node.items.type === "string"))) {
    return <textarea id={`f-${name}`} className="json" rows={3} value={String(value)} onChange={(e) => onChange(e.target.value)} placeholder="JSON" />;
  }
  const type = node.format === "date" ? "date" : node.format === "date-time" ? "datetime-local" : base === "integer" || base === "number" ? "number" : "text";
  return (
    <input
      id={`f-${name}`}
      type={type}
      step={base === "number" ? "any" : undefined}
      value={String(value)}
      placeholder={base === "array" ? "comma, separated" : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  );
};

export const RecordForm = ({ schema, record, onSave, onCancel }: Props) => {
  const props = Object.entries(schema.definition.properties ?? {});
  const [raw, setRaw] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(props.map(([k, node]) => {
      const v = record ? record.values[k] : node.default;
      return [k, typeof v === "boolean" ? v : inputText(node, v)];
    })),
  );
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  // Fields the form doesn't know (extra keys on old records) are kept as they were.
  const values: Record<string, unknown> = { ...(record?.values ?? {}) };
  for (const [k, node] of props) {
    const v = parseInput(node, raw[k] ?? "");
    if (v === undefined) delete values[k];
    else values[k] = v;
  }
  const problems = validateRecord(schema, values);
  const problemFor = (k: string) => problems.find((p) => p.path === `/${k}` || p.path.startsWith(`/${k}/`))?.message;

  const save = async () => {
    setTouched(true);
    if (problems.length) return;
    try {
      await onSave(values);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <form className="data-card record-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h3>{record ? "Edit record" : `New ${schema.title.toLowerCase()}`}</h3>
      {record?.problems && <p className="error">This record no longer fits its schema: {record.problems}</p>}
      {props.map(([k, node]) => {
        const required = schema.definition.required?.includes(k);
        const problem = touched || raw[k] !== "" ? problemFor(k) : undefined;
        return (
          <div key={k} className="form-row">
            <label htmlFor={`f-${k}`}>{node.title ?? k}{required && <span aria-hidden> *</span>}</label>
            <Input name={k} node={node} value={raw[k] ?? ""} onChange={(v) => setRaw((r) => ({ ...r, [k]: v }))} />
            {problem && <span className="field-problem" role="alert">{problem}</span>}
          </div>
        );
      })}
      {touched && problems.some((p) => p.path === "") && <p className="error">{problems.find((p) => p.path === "")!.message}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="actions">
        <button className="primary" type="submit">Save</button>
        <button className="link" type="button" onClick={onCancel}>Cancel</button>
      </p>
    </form>
  );
};
