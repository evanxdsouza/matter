// The Data page: an app's lists, what's in them, and lists borrowed from other apps. Schemas,
// versions and ids are under Advanced. Generic by construction: it only ever reads schemas, never a domain.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type Query,
  type RegisteredSchema,
} from "../host";
import { newAppId, type AppSummary } from "../apps";
import { Icon } from "../icons";
import { fieldsIn, listFor, MAX_DETAILS, missing, showDetail, withDetail, type Detail, type Tracked } from "../simple";
import { blankDetail, DetailRow, DetailsList } from "./DetailRow";
import { cellText, nextMinor } from "./fields";
import { RecordForm } from "./RecordForm";
import { SchemaEditor } from "./SchemaEditor";

type View = { kind: "start" } | { kind: "collection"; id: string } | { kind: "new" } | { kind: "sharing" } | { kind: "types" } | { kind: "from-kind" } | { kind: "define"; base?: SchemaDefinition };
type Props = { head: Revision; onSaved: (r: Revision) => void; onShow: (list: string) => void };

const PAGE = 25;
const landing = (cols: CollectionInfo[]): View => (cols[0] ? { kind: "collection", id: cols[0].id } : { kind: "new" });

export const DataManager = ({ head, onSaved, onShow }: Props) => {
  const appId = head.graph.appId;
  const data = useMemo(() => dataHost(appId), [appId]);
  const [collections, setCollections] = useState<CollectionInfo[] | null>(null);
  const [schemas, setSchemas] = useState<RegisteredSchema[]>([]);
  const [view, setView] = useState<View>({ kind: "start" });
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
    // Only the first visit picks a list; a save (new head) keeps you where you were.
    void reload().then((cols) => setView((v) => (v.kind === "start" ? landing(cols) : v)));
  }, [reload, head]);

  const docOf = (ref: string) => schemas.find((s) => s.ref === ref)?.doc;
  const current = view.kind === "collection" ? collections?.find((c) => c.id === view.id) : undefined;
  const wanted = Object.values(head.graph.instances).flatMap((i) => (typeof i.config?.collectionId === "string" ? [i.config.collectionId] : []));
  const taken = [...(collections ?? []).map((c) => c.id), ...Object.keys(head.graph.bindings ?? {}), ...wanted];
  const go = (to: View, label: string) => <button className={`link${view.kind === to.kind ? " on" : ""}`} onClick={() => setView(to)}>{label}</button>;

  return (
    <div className="data-manager">
      <aside className="data-side" aria-label="Lists">
        <h2>Your lists</h2>
        {collections === null ? (
          <p className="muted">Loading…</p>
        ) : (
          <ul className="data-list">
            {collections.map((c) => (
              <li key={c.id}>
                <button className={`link${current?.id === c.id ? " on" : ""}`} onClick={() => setView({ kind: "collection", id: c.id })}>{c.name}</button>
                <span className="muted small">{c.flagged ? `${c.flagged} to fix` : c.records}</span>
              </li>
            ))}
          </ul>
        )}
        <button onClick={() => setView({ kind: "new" })}>New list</button>
        <hr />
        {go({ kind: "sharing" }, "From other apps")}
        <details className="data-advanced">
          <summary className="small">Advanced</summary>
          {go({ kind: "types" }, "Kinds of data")}
          {go({ kind: "from-kind" }, "List from a kind")}
        </details>
      </aside>
      <main className="data-main">
        {error && <p className="error" role="alert">{error} <button className="link" onClick={() => setError(null)}>Dismiss</button></p>}
        {view.kind === "collection" && current && docOf(current.schema) ? (
          <CollectionView
            key={current.id}
            data={data}
            head={head}
            collection={current}
            schema={docOf(current.schema)!}
            versions={schemas.filter((s) => s.doc.id === docOf(current.schema)!.id)}
            onScreen={wanted.includes(current.id)}
            onShow={() => onShow(current.id)}
            onSaved={onSaved}
            onChanged={reload}
            onGone={() => void reload().then((cols) => setView(landing(cols)))}
          />
        ) : view.kind === "new" ? (
          <NewList
            taken={taken}
            onCreate={async (t) => {
              const schema = await schemaHost.register(t.doc);
              await data.createCollection(t.id, t.name, schema);
              await reload();
              setView({ kind: "collection", id: t.id });
            }}
          />
        ) : view.kind === "from-kind" ? (
          <NewCollection
            schemas={schemas}
            onDefine={() => setView({ kind: "define" })}
            onCreate={async (id, name, schema) => {
              await data.createCollection(id, name, schema);
              await reload();
              setView({ kind: "collection", id });
            }}
            onCancel={() => setView(landing(collections ?? []))}
          />
        ) : view.kind === "define" ? (
          <SchemaEditor base={view.base} onCancel={() => setView({ kind: "types" })} onDone={() => void reload().then(() => setView({ kind: view.base ? "types" : "from-kind" }))} />
        ) : view.kind === "sharing" ? (
          <Sharing head={head} collections={collections ?? []} taken={taken} onSaved={onSaved} />
        ) : view.kind === "types" ? (
          <Kinds schemas={schemas} onNewVersion={(base) => setView({ kind: "define", base })} onDefine={() => setView({ kind: "define" })} onChanged={reload} />
        ) : null}
      </main>
    </div>
  );
};

// ---------- a new list ----------

const NewList = ({ taken, onCreate }: { taken: string[]; onCreate: (t: Tracked) => Promise<void> }) => {
  const [name, setName] = useState("");
  const [details, setDetails] = useState([blankDetail]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lacks = missing({ name, details });
  return (
    <form
      className="new-list"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        // newAppId is only a short unique ending here.
        Promise.resolve().then(() => onCreate(listFor(newAppId(), { name, details }, taken))).catch((err) => setError(errorText(err))).finally(() => setBusy(false));
      }}
    >
      <label className="maker-name">
        <span>I want to keep track of</span>
        <input value={name} autoFocus maxLength={60} placeholder="Stories, clients, recipes…" onChange={(e) => setName(e.target.value)} />
      </label>
      <DetailsList details={details} max={MAX_DETAILS} onChange={setDetails} />
      {error && <p className="error" role="alert">{error}</p>}
      <p className="actions">
        <button className="primary" disabled={busy || !!lacks}>{busy ? "Making it…" : "Make the list"}</button>
        {lacks && <span className="muted" role="status">{lacks}</span>}
      </p>
    </form>
  );
};

// ---------- one list ----------

type CollectionProps = {
  data: ReturnType<typeof dataHost>;
  head: Revision;
  collection: CollectionInfo;
  schema: SchemaDefinition;
  versions: RegisteredSchema[];
  onScreen: boolean;
  onShow: () => void;
  onSaved: (r: Revision) => void;
  onChanged: () => Promise<unknown>;
  onGone: () => void;
};

const count = (n: number) => `${n} ${n === 1 ? "entry" : "entries"}`;

const CollectionView = ({ data, head, collection, schema, versions, onScreen, onShow, onSaved, onChanged, onGone }: CollectionProps) => {
  // Links to files and other entries are long codes; they stay in the form and out of the list.
  const fields = fieldsIn(schema).filter((f) => f.kind !== "asset-ref" && f.kind !== "record-ref");
  const shown = fields.slice(0, 6);
  const searchable = fields.filter((f) => f.kind === "text" || f.kind === "choice").slice(0, 8).map((f) => f.name);
  const [page, setPage] = useState(0);
  const [term, setTerm] = useState("");
  const [only, setOnly] = useState<Only | null>(null);
  const [sort, setSort] = useState("createdAt:desc");
  const [rows, setRows] = useState<{ records: DataRecord[]; total: number } | null>(null);
  const [editing, setEditing] = useState<DataRecord | "new" | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [extending, setExtending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filter = only ? filterFrom(only, fields) : null;
  const query = JSON.stringify({
    filter: filter ? [filter] : [],
    sort: [{ field: sort.split(":")[0], desc: sort.endsWith(":desc") }],
    ...(term.trim() && searchable.length ? { search: { fields: searchable, term: term.trim() } } : {}),
    limit: PAGE,
    offset: page * PAGE,
  });
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const got = await data.query(collection.id, JSON.parse(query) as Query);
      if (mine !== latest.current) return;
      setRows(got);
      setError(null);
    } catch (e) {
      if (mine === latest.current) setError(errorText(e));
    }
  }, [data, collection.id, query]);
  // The kind of data is part of this: a new detail means the rows are read again.
  useEffect(() => void load(), [load, collection.schema]);

  const act = async (job: () => Promise<unknown>) => {
    try {
      await job();
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const narrowed = !!filter || !!term.trim();
  const mine = versions.every((v) => v.owner === "user") && !collection.boundTo;

  const pages = rows ? Math.max(1, Math.ceil(rows.total / PAGE)) : 1;
  return (
    <section aria-label={collection.name}>
      <header className="data-head">
        {renaming === null ? (
          <div className="data-title">
            <h2>{collection.name}</h2>
            {!collection.boundTo && <button className="icon-button" aria-label={`Rename ${collection.name}`} title="Rename" onClick={() => setRenaming(collection.name)}><Icon name="rename" /></button>}
            <span className="spacer" />
            {mine && <button onClick={() => setExtending(true)} disabled={extending}>Add a detail</button>}
            <button className="primary" onClick={() => setEditing("new")}>Add a new one</button>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await data.renameCollection(collection.id, renaming); setRenaming(null); }); }}>
            <input aria-label="Name of the list" value={renaming} maxLength={80} onChange={(e) => setRenaming(e.target.value)} autoFocus />
            <button type="submit" disabled={!renaming.trim()}>Save</button> <button type="button" className="link" onClick={() => setRenaming(null)}>Cancel</button>
          </form>
        )}
        {collection.boundTo && <p className="muted small">This list belongs to another app. Changes you make here show up there too.</p>}
      </header>
      {error && <p className="error" role="alert">{error} <button className="link" onClick={() => setError(null)}>Dismiss</button></p>}
      {!onScreen && (
        <p className="message not-shown">This list isn't on your app's screen yet. <button onClick={onShow}>Put it there</button></p>
      )}

      {extending && (
        <AddDetail
          onCancel={() => setExtending(false)}
          onAdd={async (d) => {
            const newest = versions.map((v) => v.doc.version).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)!;
            const next = withDetail(schema, nextMinor(newest), d);
            const ref = await schemaHost.register(next.doc);
            const plan = await data.previewMigration(collection.id, ref);
            if (!plan.canProceed) {
              await schemaHost.remove(ref);
              throw new Error("Some entries need fixing first. Fix the ones marked below, then try again.");
            }
            if (!(await data.migrate(collection.id, plan))) return void (await schemaHost.remove(ref));
            setExtending(false);
            await onChanged();
            const ops = showDetail(head.graph, { id: collection.id, name: collection.name, doc: next.doc }, next.field);
            if (!ops.length) return;
            const r = await saveDraft(revisionStore, packages, head, ops, `added ${d.label.trim()} to ${collection.name}`);
            if (r.ok) onSaved(r.revision);
            else setError(`The detail is saved, but the table in your app couldn't be updated: ${r.error}`);
          }}
        />
      )}
      {editing && (
        <RecordForm
          key={`${editing === "new" ? "new" : editing.id}:${collection.schema}`}
          schema={schema}
          record={editing === "new" ? undefined : editing}
          onCancel={() => setEditing(null)}
          onSave={(values) => act(async () => {
            await (editing === "new" ? data.create(collection.id, values) : data.update(collection.id, editing, values));
            setEditing(null);
          })}
        />
      )}

      <div className="data-tools">
        {searchable.length > 0 && <input type="search" aria-label={`Search ${collection.name}`} placeholder="Search" maxLength={200} value={term} onChange={(e) => { setTerm(e.target.value); setPage(0); }} />}
        <OnlyPicker fields={fields} only={only} onChange={(o) => { setOnly(o); setPage(0); }} />
        <span className="spacer" />
        <select aria-label="Order" value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }}>
          <option value="createdAt:desc">Newest first</option>
          <option value="createdAt:asc">Oldest first</option>
          <option value="updatedAt:desc">Last changed first</option>
          {fields.flatMap((f) => (ORDERS[f.kind ?? ""] ?? []).map(([dir, said]) => <option key={`${f.name}:${dir}`} value={`${f.name}:${dir}`}>{f.label}, {said}</option>))}
        </select>
      </div>

      {rows === null ? (
        <p className="muted">Loading…</p>
      ) : rows.records.length === 0 ? (
        <p className="empty muted">{narrowed ? "Nothing matches." : "Nothing here yet."}</p>
      ) : (
        <div className="data-scroll">
          <table className="dtable">
            <thead>
              <tr>{shown.map((f) => <th key={f.name}>{f.label}</th>)}<th><span className="sr-only">Edit or delete</span></th></tr>
            </thead>
            <tbody>
              {rows.records.map((r) => (
                <tr key={r.id} className={r.problems ? "flagged" : undefined}>
                  {shown.map((f, i) => (
                    <td key={f.name} className={typeof r.values[f.name] === "number" ? "num" : undefined}>
                      {cellText(r.values[f.name])}
                      {i === 0 && r.problems && <span className="error small to-fix">Needs fixing: {r.problems}</span>}
                    </td>
                  ))}
                  <td className="row-actions">
                    {deleting === r.id ? (
                      <>
                        <span className="small">Delete for good? </span>
                        <button className="danger" autoFocus onClick={() => void act(async () => { await data.remove(collection.id, r); setDeleting(null); if (editing !== "new" && editing?.id === r.id) setEditing(null); })}>Delete</button>{" "}
                        <button onClick={() => setDeleting(null)}>Keep</button>
                      </>
                    ) : (
                      <>
                        <button className="link" onClick={() => setEditing(r)}>{r.problems ? "Fix" : "Edit"}</button>
                        <button className="link danger" onClick={() => setDeleting(r.id)}>Delete</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows && rows.total > PAGE ? (
        <p className="pager">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="small"> Page {page + 1} of {pages} · {count(rows.total)} </span>
          <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </p>
      ) : rows && rows.total > 0 && <p className="muted small">{count(rows.total)}</p>}

      <details className="data-more">
        <summary className="small">Advanced</summary>
        <p className="muted small">Holds <code>{collection.schema}</code>. Blocks know this list as <code>{collection.id}</code>.</p>
        {!collection.boundTo && <Versions data={data} collection={collection} versions={versions} onMigrated={() => act(async () => {})} />}
        {!collection.boundTo && <button className="danger" onClick={() => void data.deleteCollection(collection.id).then((gone) => gone && onGone(), (e) => setError(errorText(e)))}>Delete this list</button>}
      </details>
    </section>
  );
};

type Field = ReturnType<typeof fieldsIn>[number];
type Only = { field: string; op: Filter["op"]; value: string };

// The questions that make sense for each kind of answer, most useful first.
const ASKS: Partial<Record<string, [Filter["op"], string][]>> = {
  text: [["contains", "has"], ["eq", "is exactly"], ["empty", "is blank"]],
  choice: [["eq", "is"], ["ne", "is not"], ["empty", "is blank"]],
  boolean: [["eq", "is"]],
  date: [["lt", "is before"], ["gt", "is after"], ["eq", "is on"], ["empty", "is blank"]],
  number: [["gt", "is more than"], ["lt", "is less than"], ["eq", "is"], ["empty", "is blank"]],
};
ASKS.integer = ASKS.number;

const ORDERS: Partial<Record<string, ["asc" | "desc", string][]>> = {
  text: [["asc", "A to Z"], ["desc", "Z to A"]],
  choice: [["asc", "A to Z"]],
  date: [["asc", "soonest first"], ["desc", "latest first"]],
  number: [["desc", "biggest first"], ["asc", "smallest first"]],
};
ORDERS.integer = ORDERS.number;

/** The filter to ask the host for, or null while the question is unfinished. */
const filterFrom = ({ field, op, value }: Only, fields: Field[]): Filter | null => {
  const f = fields.find((x) => x.name === field);
  if (!f) return null;
  if (op === "empty") return { field, op, value: true };
  if (!value.trim()) return null;
  if (f.kind === "boolean") return { field, op, value: value === "true" };
  if (f.kind === "number" || f.kind === "integer") return Number.isNaN(Number(value)) ? null : { field, op, value: Number(value) };
  return { field, op, value: f.choices.find((c) => String(c) === value) ?? value };
};

const OnlyPicker = ({ fields, only, onChange }: { fields: Field[]; only: Only | null; onChange: (o: Only | null) => void }) => {
  const f = fields.find((x) => x.name === only?.field);
  const asks = ASKS[f?.kind ?? ""] ?? [];
  const value = only && {
    "aria-label": `What ${f?.label} ${asks.find(([op]) => op === only.op)?.[1]}`,
    value: only.value,
    onChange: (e: { target: { value: string } }) => onChange({ ...only, value: e.target.value }),
  };
  return (
    <>
      <select
        aria-label="Show"
        value={only?.field ?? ""}
        onChange={(e) => {
          const next = fields.find((x) => x.name === e.target.value);
          onChange(next ? { field: next.name, op: ASKS[next.kind!]![0]![0], value: "" } : null);
        }}
      >
        <option value="">Show everything</option>
        {fields.filter((x) => ASKS[x.kind ?? ""]).map((x) => <option key={x.name} value={x.name}>Only where {x.label}</option>)}
      </select>
      {only && value && (
        <>
          {asks.length > 1 && (
            <select aria-label="How to compare" value={only.op} onChange={(e) => onChange({ ...only, op: e.target.value as Filter["op"] })}>
              {asks.map(([op, said]) => <option key={op} value={op}>{said}</option>)}
            </select>
          )}
          {only.op === "empty" ? null
            : f?.kind === "choice" ? <select {...value}><option value="">Choose…</option>{f.choices.map((c) => <option key={String(c)} value={String(c)}>{String(c)}</option>)}</select>
            : f?.kind === "boolean" ? <select {...value}><option value="">Choose…</option><option value="true">Yes</option><option value="false">No</option></select>
            : <input {...value} type={f?.kind === "date" ? "date" : f?.kind === "text" ? "text" : "number"} step="any" maxLength={200} />}
        </>
      )}
    </>
  );
};

const AddDetail = ({ onAdd, onCancel }: { onAdd: (d: Detail) => Promise<void>; onCancel: () => void }) => {
  const [detail, setDetail] = useState(blankDetail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lacks = detail.label.trim() ? missing({ name: "x", details: [detail] }) : "Give the detail a name.";
  return (
    <form
      className="data-card"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        onAdd(detail).catch((err) => setError(errorText(err))).finally(() => setBusy(false));
      }}
    >
      <h3>What else do you want to write down?</h3>
      <ul className="details-list one"><DetailRow detail={detail} nth={2} onChange={setDetail} /></ul>
      <p className="muted small">It starts out blank for what's already in the list.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="actions">
        <button className="primary" disabled={busy || !!lacks}>{busy ? "Adding…" : "Add"}</button>
        <button type="button" className="link" onClick={onCancel}>Cancel</button>
        {detail.label.trim() && lacks && <span className="muted" role="status">{lacks}</span>}
      </p>
    </form>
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
            <button className="primary" onClick={() => void run(async () => { if (await data.migrate(collection.id, preview)) { setPreview(null); onMigrated(); } })}>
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

// ---------- a list holding an existing kind of data ----------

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
      <h2>List from a kind of data</h2>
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

const Sharing = ({ head, collections, taken, onSaved }: { head: Revision; collections: CollectionInfo[]; taken: string[]; onSaved: (r: Revision) => void }) => {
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
      setFrom("");
      setPick("");
      setLocal("");
    } catch (e) {
      setError(isHostError(e) && e.code === "GRANT_DENIED" ? "Not shared: you didn't allow it." : errorText(e));
    }
  };
  // The name only shows up in Advanced, so a free one is picked unless someone types their own.
  let free = pick;
  for (let n = 2; taken.includes(free); n++) free = `${pick.slice(0, 60)}_${n}`;
  const localName = local || free;

  return (
    <section aria-label="Lists from other apps">
      <header className="data-head">
        <h2>Lists from other apps</h2>
        <p className="muted small">Your apps can't see each other's lists unless you say so here. Matter asks you first, and you can stop it at any time.</p>
      </header>
      {bindings.length === 0 ? (
        <p className="muted">This app doesn't use any.</p>
      ) : (
        <ul className="data-list">
          {bindings.map(([name, b]) => (
            <li key={name}>
              <strong>{collections.find((c) => c.id === name)?.name ?? b.collection}</strong> from {nameOf(b.app)}{" "}
              <button className="link danger" onClick={() => void commit([{ op: "unbind", local: name }], `stopped using ${b.collection} from ${nameOf(b.app)}`)}>Stop using it</button>
            </li>
          ))}
        </ul>
      )}
      <div className="data-card">
        <h3>Use another app's list</h3>
        <label>
          App
          <select value={from} onChange={(e) => { setFrom(e.target.value); setPick(""); }}>
            <option value="">Choose…</option>
            {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        {from && (
          <label>
            List
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose…</option>
              {theirs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        {pick && <details><summary className="small">Advanced</summary><label>What blocks call it in this app<input value={localName} onChange={(e) => setLocal(e.target.value)} /></label></details>}
        {localName && taken.includes(localName) && <p className="error">This app already has something called {localName}.</p>}
        <p className="actions">
          <button className="primary" disabled={!pick || !localName || taken.includes(localName)} onClick={() => void commit([{ op: "bind", local: localName, app: from, collection: pick }], `uses ${pick} from ${nameOf(from)}`)}>
            Use this list
          </button>
        </p>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
};
