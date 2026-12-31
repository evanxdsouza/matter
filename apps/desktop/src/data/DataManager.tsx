// The Data Manager: every app's collections, the kinds of data they hold, their records, and
// what the app shares. Generic by construction: it only ever reads schemas, never a domain.
import { useCallback, useEffect, useMemo, useState } from "react";
import { familyOf, type SchemaDefinition } from "@matter/protocol";
import type { Revision } from "@matter/runtime";
import { packages } from "../builtins";
import { saveDraft } from "../draft";
import {
  appLibrary,
  dataHost,
  errorText,
  isHostError,
  revisionStore,
  schemaHost,
  type CollectionInfo,
  type DataRecord,
  type Filter,
  type MigrationPreview,
  type RegisteredSchema,
} from "../host";
import type { AppSummary } from "../apps";
import { cellText } from "./fields";
import { RecordForm } from "./RecordForm";
import { SchemaEditor } from "./SchemaEditor";

type View = { kind: "collection"; id: string } | { kind: "new" } | { kind: "types" } | { kind: "sharing" } | { kind: "define"; base?: SchemaDefinition };
type Props = { head: Revision; onSaved: (r: Revision) => void };

const PAGE = 25;

export const DataManager = ({ head, onSaved }: Props) => {
  const appId = head.graph.appId;
  const data = useMemo(() => dataHost(appId), [appId]);
  const [collections, setCollections] = useState<CollectionInfo[] | null>(null);
  const [schemas, setSchemas] = useState<RegisteredSchema[]>([]);
  const [view, setView] = useState<View>({ kind: "types" });
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [cols, regs] = await Promise.all([data.collections(), schemaHost.list()]);
      setCollections(cols);
      setSchemas(regs);
      return cols;
    } catch (e) {
      setError(errorText(e));
      return [];
    }
  }, [data]);
  useEffect(() => {
    // Only the first visit picks a collection; a save (new head) keeps you where you were.
    void reload().then((cols) => setView((v) => (v.kind === "types" && cols[0] ? { kind: "collection", id: cols[0].id } : v)));
  }, [reload, head]);

  const docOf = (ref: string) => schemas.find((s) => s.ref === ref)?.doc;
  const current = view.kind === "collection" ? collections?.find((c) => c.id === view.id) : undefined;

  return (
    <div className="data-manager">
      <aside className="data-side" aria-label="Collections">
        <h2>Data</h2>
        {collections === null ? (
          <p className="muted">Loading…</p>
        ) : collections.length === 0 ? (
          <p className="muted small">No collections in this app yet.</p>
        ) : (
          <ul className="data-list">
            {collections.map((c) => (
              <li key={c.id}>
                <button className={`link${view.kind === "collection" && view.id === c.id ? " on" : ""}`} onClick={() => setView({ kind: "collection", id: c.id })}>
                  {c.name}
                </button>
                <span className="muted small">
                  {" "}{c.records}{c.flagged ? ` · ${c.flagged} to fix` : ""}{c.boundTo ? " · shared" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        <button onClick={() => setView({ kind: "new" })}>New collection</button>
        <hr />
        <button className={`link${view.kind === "types" ? " on" : ""}`} onClick={() => setView({ kind: "types" })}>Kinds of data</button>
        <button className={`link${view.kind === "sharing" ? " on" : ""}`} onClick={() => setView({ kind: "sharing" })}>Sharing</button>
      </aside>
      <main className="data-main">
        {error && <p className="error" role="alert">{error} <button className="link" onClick={() => setError(null)}>Dismiss</button></p>}
        {view.kind === "collection" && current && docOf(current.schema) ? (
          <CollectionView
            key={current.id}
            data={data}
            collection={current}
            schema={docOf(current.schema)!}
            versions={schemas.filter((s) => s.doc.id === docOf(current.schema)!.id)}
            onChanged={reload}
            onGone={() => void reload().then(() => setView({ kind: "types" }))}
          />
        ) : view.kind === "new" ? (
          <NewCollection
            schemas={schemas}
            onDefine={() => setView({ kind: "define" })}
            onCreate={async (id, name, schema) => {
              await data.createCollection(id, name, schema);
              await reload();
              setView({ kind: "collection", id });
            }}
            onCancel={() => setView({ kind: "types" })}
          />
        ) : view.kind === "define" ? (
          <SchemaEditor base={view.base} onCancel={() => setView({ kind: "types" })} onDone={() => void reload().then(() => setView({ kind: view.base ? "types" : "new" }))} />
        ) : view.kind === "sharing" ? (
          <Sharing head={head} collections={collections ?? []} onSaved={onSaved} />
        ) : (
          <Kinds schemas={schemas} onNewVersion={(base) => setView({ kind: "define", base })} onDefine={() => setView({ kind: "define" })} onChanged={reload} />
        )}
      </main>
    </div>
  );
};

// ---------- one collection ----------

type CollectionProps = {
  data: ReturnType<typeof dataHost>;
  collection: CollectionInfo;
  schema: SchemaDefinition;
  versions: RegisteredSchema[];
  onChanged: () => Promise<unknown>;
  onGone: () => void;
};

const OPS: Record<Filter["op"], string> = { eq: "is", ne: "is not", contains: "contains", lt: "<", lte: "≤", gt: ">", gte: "≥", empty: "is empty" };

const CollectionView = ({ data, collection, schema, versions, onChanged, onGone }: CollectionProps) => {
  const fields = Object.keys(schema.definition.properties ?? {});
  const shown = fields.slice(0, 6);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [draftFilter, setDraftFilter] = useState<{ field: string; op: Filter["op"]; value: string }>({ field: fields[0] ?? "", op: "eq", value: "" });
  const [sort, setSort] = useState<{ field: string; desc: boolean }>({ field: "createdAt", desc: false });
  const [rows, setRows] = useState<{ records: DataRecord[]; total: number } | null>(null);
  const [editing, setEditing] = useState<DataRecord | "new" | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await data.query(collection.id, { filter: filter ? [filter] : [], sort: [sort], limit: PAGE, offset: page * PAGE }));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [data, collection.id, filter, sort, page]);
  useEffect(() => void load(), [load]);

  const act = async (job: () => Promise<unknown>) => {
    try {
      await job();
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const applyFilter = () => {
    const node = schema.definition.properties?.[draftFilter.field];
    const base = node && (Array.isArray(node.type) ? node.type[0] : node.type);
    const value = draftFilter.op === "empty" ? true
      : base === "boolean" ? draftFilter.value === "true"
      : base === "integer" || base === "number" ? Number(draftFilter.value)
      : draftFilter.value;
    setPage(0);
    setFilter({ field: draftFilter.field, op: draftFilter.op, value });
  };

  const pages = rows ? Math.max(1, Math.ceil(rows.total / PAGE)) : 1;
  return (
    <section aria-label={collection.name}>
      <header className="data-head">
        {renaming === null ? (
          <h2>{collection.name}</h2>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await data.renameCollection(collection.id, renaming); setRenaming(null); }); }}>
            <input aria-label="Collection name" value={renaming} onChange={(e) => setRenaming(e.target.value)} autoFocus />
            <button type="submit">Save</button> <button type="button" className="link" onClick={() => setRenaming(null)}>Cancel</button>
          </form>
        )}
        <p className="muted small">
          {schema.title} · <code>{collection.schema}</code>
          {collection.boundTo ? ` · shared from another app (${collection.boundTo.collection})` : ` · id ${collection.id}`}
        </p>
        {!collection.boundTo && renaming === null && (
          <p className="actions">
            <button className="link" onClick={() => setRenaming(collection.name)}>Rename</button>
            <button className="link danger" onClick={() => void act(async () => { if (await data.deleteCollection(collection.id)) onGone(); })}>Delete collection</button>
          </p>
        )}
      </header>
      {error && <p className="error" role="alert">{error} <button className="link" onClick={() => setError(null)}>Dismiss</button></p>}

      <div className="data-tools">
        <select aria-label="Filter field" value={draftFilter.field} onChange={(e) => setDraftFilter({ ...draftFilter, field: e.target.value })}>
          {fields.map((f) => <option key={f}>{f}</option>)}
        </select>
        <select aria-label="Filter operator" value={draftFilter.op} onChange={(e) => setDraftFilter({ ...draftFilter, op: e.target.value as Filter["op"] })}>
          {Object.entries(OPS).map(([op, label]) => <option key={op} value={op}>{label}</option>)}
        </select>
        {draftFilter.op !== "empty" && <input aria-label="Filter value" value={draftFilter.value} onChange={(e) => setDraftFilter({ ...draftFilter, value: e.target.value })} />}
        <button onClick={applyFilter}>Filter</button>
        {filter && <button className="link" onClick={() => { setFilter(null); setPage(0); }}>Clear</button>}
        <span className="spacer" />
        <label className="small">
          Sort{" "}
          <select aria-label="Sort by" value={sort.field} onChange={(e) => setSort({ ...sort, field: e.target.value })}>
            <option value="createdAt">added</option>
            <option value="updatedAt">changed</option>
            {fields.map((f) => <option key={f}>{f}</option>)}
          </select>
        </label>
        <button className="link" onClick={() => setSort({ ...sort, desc: !sort.desc })} aria-label="Sort direction">{sort.desc ? "↓" : "↑"}</button>
        <button className="primary" onClick={() => setEditing("new")}>Add record</button>
      </div>

      {editing && (
        <RecordForm
          key={editing === "new" ? "new" : editing.id}
          schema={schema}
          record={editing === "new" ? undefined : editing}
          onCancel={() => setEditing(null)}
          onSave={(values) => act(async () => {
            await (editing === "new" ? data.create(collection.id, values) : data.update(collection.id, editing, values));
            setEditing(null);
          })}
        />
      )}

      {rows === null ? (
        <p className="muted">Loading…</p>
      ) : rows.records.length === 0 ? (
        <p className="empty muted">{filter ? "Nothing matches." : "No records yet."}</p>
      ) : (
        <table className="dtable">
          <thead>
            <tr>{shown.map((f) => <th key={f}>{schema.definition.properties?.[f]?.title ?? f}</th>)}<th /></tr>
          </thead>
          <tbody>
            {rows.records.map((r) => (
              <tr key={r.id} className={r.problems ? "flagged" : undefined} title={r.problems}>
                {shown.map((f) => <td key={f}>{cellText(r.values[f])}</td>)}
                <td className="row-actions">
                  <button className="link" onClick={() => setEditing(r)}>{r.problems ? "Fix" : "Edit"}</button>
                  <button className="link danger" onClick={() => void act(() => data.remove(collection.id, r))}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows && rows.total > PAGE && (
        <p className="pager">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="small"> Page {page + 1} of {pages} · {rows.total} records </span>
          <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </p>
      )}
      {rows && rows.total <= PAGE && <p className="muted small">{rows.total} record{rows.total === 1 ? "" : "s"}</p>}

      {!collection.boundTo && <Versions data={data} collection={collection} versions={versions} onMigrated={() => act(async () => {})} />}
    </section>
  );
};

const Versions = ({ data, collection, versions, onMigrated }: { data: ReturnType<typeof dataHost>; collection: CollectionInfo; versions: RegisteredSchema[]; onMigrated: () => void }) => {
  const others = versions.filter((v) => v.ref !== collection.schema);
  const [target, setTarget] = useState(others.at(-1)?.ref ?? "");
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (others.length === 0) return null;
  const run = async (job: () => Promise<void>) => {
    try {
      setError(null);
      await job();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <details className="data-card">
      <summary>Versions: this collection uses {collection.schema}</summary>
      <p>
        <select aria-label="Target version" value={target} onChange={(e) => { setTarget(e.target.value); setPreview(null); }}>
          {others.map((v) => <option key={v.ref} value={v.ref}>{v.ref}{familyOf(v.ref) !== familyOf(collection.schema) ? " (new major)" : ""}</option>)}
        </select>{" "}
        <button onClick={() => void run(async () => setPreview(await data.previewMigration(collection.id, target)))}>Preview migration</button>
      </p>
      {preview && (
        <div aria-live="polite">
          <p>{preview.compatible} record(s) fit {preview.to}; {preview.incompatible.length} don't.</p>
          {preview.changes.length > 0 && <ul>{preview.changes.map((c) => <li key={c}>{c}</li>)}</ul>}
          {preview.incompatible.length > 0 && (
            <ul className="problems">{preview.incompatible.slice(0, 10).map((r) => <li key={r.id}>{r.problems}</li>)}</ul>
          )}
          {preview.canProceed ? (
            <button className="primary" onClick={() => void run(async () => { if (await data.migrate(collection.id, preview.to, preview.from)) { setPreview(null); onMigrated(); } })}>
              Migrate to {preview.to}
            </button>
          ) : (
            <p className="muted small">Fix or remove those records first. Nothing has changed.</p>
          )}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </details>
  );
};

// ---------- new collection ----------

const NewCollection = ({ schemas, onDefine, onCreate, onCancel }: {
  schemas: RegisteredSchema[];
  onDefine: () => void;
  onCreate: (id: string, name: string, schema: string) => Promise<void>;
  onCancel: () => void;
}) => {
  const [name, setName] = useState("");
  const [schema, setSchema] = useState(schemas.at(-1)?.ref ?? "");
  const [error, setError] = useState<string | null>(null);
  const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^(\d)/, "c$1");
  return (
    <form className="data-card" onSubmit={(e) => { e.preventDefault(); onCreate(id, name, schema).catch((err) => setError(errorText(err))); }}>
      <h2>New collection</h2>
      <label>Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Assignments" autoFocus /></label>
      <label>
        Holds
        <select value={schema} onChange={(e) => setSchema(e.target.value)}>
          {schemas.map((s) => <option key={s.ref} value={s.ref}>{s.doc.title} ({s.ref})</option>)}
        </select>
      </label>
      <p className="small">Need something else? <button type="button" className="link" onClick={onDefine}>Define a new kind of data</button></p>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="actions">
        <button className="primary" type="submit" disabled={!id || !schema}>Create</button>
        <button className="link" type="button" onClick={onCancel}>Cancel</button>
      </p>
    </form>
  );
};

// ---------- kinds of data ----------

const Kinds = ({ schemas, onNewVersion, onDefine, onChanged }: {
  schemas: RegisteredSchema[];
  onNewVersion: (base: SchemaDefinition) => void;
  onDefine: () => void;
  onChanged: () => Promise<unknown>;
}) => {
  const [error, setError] = useState<string | null>(null);
  const owner = (o: string) => (o === "matter" ? "built in" : o === "user" ? "yours" : `from ${o.replace(/^package:/, "")}`);
  return (
    <section aria-label="Kinds of data">
      <header className="data-head">
        <h2>Kinds of data</h2>
        <p className="muted small">Every collection holds one exact version of one of these. Versions never change once saved.</p>
        <p><button className="primary" onClick={onDefine}>New kind of data</button></p>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {schemas.map((s) => (
        <details key={s.ref} className="data-card">
          <summary>
            <strong>{s.doc.title}</strong> <code>{s.ref}</code> <span className="muted small">{owner(s.owner)}{s.usedBy.length ? ` · used by ${s.usedBy.length}` : ""}</span>
          </summary>
          {s.doc.description && <p className="muted">{s.doc.description}</p>}
          <ul className="field-list">
            {Object.entries(s.doc.definition.properties ?? {}).map(([k, node]) => (
              <li key={k}>
                <code>{k}</code> {Array.isArray(node.type) ? `${node.type[0]}, optional` : node.type}
                {node.format ? ` (${node.format})` : ""}
                {node.enum ? `: ${node.enum.join(" / ")}` : ""}
                {s.doc.definition.required?.includes(k) ? " · required" : ""}
                {node.default !== undefined ? ` · default ${JSON.stringify(node.default)}` : ""}
              </li>
            ))}
          </ul>
          <p className="actions">
            {s.owner === "user" && <button className="link" onClick={() => onNewVersion(s.doc)}>New version</button>}
            {s.owner === "user" && s.usedBy.length === 0 && (
              <button className="link danger" onClick={() => schemaHost.remove(s.ref).then(onChanged, (e) => setError(errorText(e)))}>Delete this version</button>
            )}
          </p>
        </details>
      ))}
    </section>
  );
};

// ---------- sharing ----------

const Sharing = ({ head, collections, onSaved }: { head: Revision; collections: CollectionInfo[]; onSaved: (r: Revision) => void }) => {
  const bindings = Object.entries(head.graph.bindings ?? {});
  const [apps, setApps] = useState<AppSummary[]>([]);
  const [from, setFrom] = useState("");
  const [theirs, setTheirs] = useState<CollectionInfo[]>([]);
  const [pick, setPick] = useState("");
  const [local, setLocal] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void appLibrary.list().then((a) => setApps(a.filter((x) => x.id !== head.graph.appId)), (e) => setError(errorText(e))), [head.graph.appId]);
  useEffect(() => {
    if (!from) return setTheirs([]);
    dataHost(from).collections().then((c) => setTheirs(c.filter((x) => !x.boundTo)), (e) => setError(errorText(e)));
  }, [from]);
  const nameOf = (id: string) => apps.find((a) => a.id === id)?.name ?? id;

  const commit = async (ops: Parameters<typeof saveDraft>[3], reason: string) => {
    try {
      setError(null);
      const r = await saveDraft(revisionStore, packages, head, ops, reason);
      if (!r.ok) return setError(r.error);
      onSaved(r.revision);
    } catch (e) {
      setError(isHostError(e) && e.code === "GRANT_DENIED" ? "Not shared: you didn't allow it." : errorText(e));
    }
  };
  const taken = new Set([...collections.map((c) => c.id), ...bindings.map(([k]) => k)]);
  const localName = local || (pick ? `${pick}-from-${from}`.slice(0, 64) : "");

  return (
    <section aria-label="Sharing">
      <header className="data-head">
        <h2>Sharing</h2>
        <p className="muted small">Apps never see each other's data unless you share a collection here. Matter asks before any new share takes effect, and removing one takes access away.</p>
      </header>
      {bindings.length === 0 ? (
        <p className="muted">This app uses no other app's data.</p>
      ) : (
        <ul className="data-list">
          {bindings.map(([name, b]) => (
            <li key={name}>
              <code>{name}</code> is {nameOf(b.app)}'s <code>{b.collection}</code>{" "}
              <button className="link danger" onClick={() => void commit([{ op: "unbind", local: name }], `stopped using ${b.collection} from ${nameOf(b.app)}`)}>Stop sharing</button>
            </li>
          ))}
        </ul>
      )}
      <div className="data-card">
        <h3>Use a collection from another app</h3>
        <label>
          App
          <select value={from} onChange={(e) => { setFrom(e.target.value); setPick(""); }}>
            <option value="">Choose…</option>
            {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        {from && (
          <label>
            Collection
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose…</option>
              {theirs.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.schema})</option>)}
            </select>
          </label>
        )}
        {pick && <label>Name in this app<input value={localName} onChange={(e) => setLocal(e.target.value)} /></label>}
        {localName && taken.has(localName) && <p className="error">This app already has something called {localName}.</p>}
        <p className="actions">
          <button className="primary" disabled={!pick || !localName || taken.has(localName)} onClick={() => void commit([{ op: "bind", local: localName, app: from, collection: pick }], `uses ${pick} from ${nameOf(from)}`)}>
            Share into this app
          </button>
        </p>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
};
