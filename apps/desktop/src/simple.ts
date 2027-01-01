// Building without wiring: someone names what they keep track of, and this picks the blocks and
// links. Everything comes out as the patch ops Compose would send, so the same checks apply.
import { checkSchemaDefinition, type Graph, type Region, type SchemaDefinition } from "@matter/protocol";
import { applyPatch, type PatchOp } from "@matter/runtime";
import { blankGraph } from "./apps";
import { packages } from "./builtins";
import { buildSchema, draftOf, emptyField, fieldLabel, nodeOf, type FieldDraft, type Kind } from "./data/fields";
import { freshId } from "./draft";

export const ANSWERS = { text: "Words", date: "A date", choice: "One of a list", "boolean": "Yes or no", number: "A number" } satisfies Partial<Record<Kind, string>>;
export type Detail = { label: string; kind: keyof typeof ANSWERS; choices: string };
export type Starter = { name: string; details: Detail[] };

/** As many details as a table has room for. */
export const MAX_DETAILS = 12;

const words = (label: string): Detail => ({ label, kind: "text", choices: "" });
const date = (label: string): Detail => ({ label, kind: "date", choices: "" });
const yesNo = (label: string): Detail => ({ label, kind: "boolean", choices: "" });
const oneOf = (label: string, choices: string): Detail => ({ label, kind: "choice", choices });

export const STARTERS: Starter[] = [
  { name: "Stories", details: [words("Headline"), oneOf("Status", "Idea, Reporting, Writing, Editing, Published"), date("Deadline"), words("Next step")] },
  { name: "Interviews", details: [words("Name"), words("Organisation"), words("Contact"), date("When"), yesNo("On the record")] },
  { name: "Social posts", details: [words("Post"), oneOf("Platform", "Instagram, TikTok, LinkedIn, YouTube, X"), oneOf("Status", "Draft, Scheduled, Posted"), date("Goes out")] },
  { name: "Assignments", details: [words("Title"), words("Class"), date("Due"), yesNo("Done")] },
  { name: "Events", details: [words("Event"), date("Date"), words("Place"), yesNo("Going")] },
  { name: "Expenses", details: [words("What for"), { label: "Amount", kind: "number", choices: "" }, oneOf("Category", "Travel, Food, Equipment, Other"), date("Paid on")] },
];

const key = (label: string, fallback: string) => {
  const k = label.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[_0-9]+|_+$/g, "").slice(0, 40);
  return k || fallback;
};

/** A detail as a field, with a key none of `used` has. */
const fieldFrom = (d: Detail, used: string[], required = false): FieldDraft => {
  const base = key(d.label, "detail");
  let name = base;
  for (let n = 2; used.includes(name); n++) name = `${base}_${n}`;
  const choices = [...new Set(d.choices.split(",").map((c) => c.trim()).filter(Boolean))].join(", ");
  return { ...emptyField(), name, kind: d.kind, choices, required, defaultValue: d.kind === "boolean" ? "false" : "" };
};

const schemaFor = (unique: string, name: string, details: Detail[]): SchemaDefinition => {
  const fields: FieldDraft[] = [];
  for (const d of details) fields.push(fieldFrom(d, fields.map((f) => f.name), fields.length === 0));
  // Two lists may both be "Stories" with different details, so each has a kind of data of its own.
  const doc = buildSchema({ id: `my.${key(name, "things").replaceAll("_", "-")}-${unique.replace(/^app-/, "")}`, version: "1.0.0", title: name, description: "" }, fields);
  fields.forEach((f, i) => (doc.definition.properties![f.name]!.title = details[i]!.label.trim()));
  return doc;
};

/** The next version of a list's kind of data, with one more detail. Entries already there leave it blank. */
export const withDetail = (doc: SchemaDefinition, version: string, d: Detail) => {
  const properties = doc.definition.properties ?? {};
  const field = fieldFrom(d, Object.keys(properties));
  return { field: field.name, doc: { ...doc, version, definition: { ...doc.definition, properties: { ...properties, [field.name]: { ...nodeOf(field), title: d.label.trim() } } } } };
};

export type Tracked = { id: string; name: string; doc: SchemaDefinition };

export const fieldsIn = (doc: SchemaDefinition) =>
  Object.entries(doc.definition.properties ?? {}).map(([name, node]) => ({ name, label: node.title ?? fieldLabel(name), kind: draftOf(name, node, false)?.kind, choices: node.enum ?? [] }));

/** Collects ops against a graph, giving each new block an id nothing else uses. */
const sketch = (graph: Graph) => {
  const sofar = { ...graph, instances: { ...graph.instances } };
  const ops: PatchOp[] = [];
  return {
    ops,
    add: (base: string, pkg: string, config?: Record<string, unknown>, at?: { region: Region; title?: string }) => {
      const id = freshId(sofar, base);
      sofar.instances[id] = { package: pkg };
      ops.push({ op: "addInstance", id, package: pkg, ...(config ? { config } : {}) });
      if (at) ops.push({ op: "addPanel", instance: id, region: at.region });
      if (at?.title) ops.push({ op: "setPanel", instance: id, title: at.title });
      return id;
    },
    link: (from: string, to: string) => void ops.push({ op: "connect", from, to }),
  };
};

const QUERY = "matter.collection-query@1.1.0";

/** The table or list showing this collection, and the query that feeds it. */
const listIn = (graph: Graph, t: Tracked) => {
  for (const e of graph.edges) {
    const from = graph.instances[e.from.instance];
    const to = graph.instances[e.to.instance]?.package ?? "";
    if (from?.package === QUERY && from.config?.collectionId === t.id && /^matter\.(table@1\.1|record-list)/.test(to)) return { query: e.from.instance, view: e.to.instance };
  }
  return undefined;
};

/** Shows a new detail in the list's table, when there's a table with room for it. */
export const showDetail = (graph: Graph, t: Tracked, field: string): PatchOp[] => {
  const view = listIn(graph, t)?.view;
  const config = view ? graph.instances[view]!.config : undefined;
  if (!view || !Array.isArray(config?.columns) || config.columns.length >= MAX_DETAILS) return [];
  return [{ op: "setConfig", id: view, config: { ...config, columns: [...config.columns, field] } }];
};

const addList = (graph: Graph, t: Tracked) => {
  const s = sketch(graph);
  const fields = fieldsIn(t.doc);
  const due = fields.find((f) => f.kind === "date");
  const query = s.add("list", QUERY, { collectionId: t.id, pageSize: 25, ...(due ? { sort: [{ field: due.name }] } : {}) });
  const table = s.add("table", "matter.table@1.1.0", { columns: fields.slice(0, MAX_DETAILS).map((f) => f.name), editable: true }, { region: "main", title: t.name });
  const save = s.add("save", "matter.update-record@1.1.0", { collectionId: t.id });
  s.link(`${query}.records`, `${table}.records`);
  s.link(`${table}.page`, `${query}.page`);
  s.link(`${table}.current`, `${save}.record`);
  s.link(`${table}.edit`, `${save}.save`);
  return s.ops;
};

const addForm = (graph: Graph, t: Tracked) => {
  const s = sketch(graph);
  const form = s.add("form", "matter.form@1.0.0", { collectionId: t.id, submitLabel: "Add" }, { region: "left", title: "Add a new one" });
  const create = s.add("add", "matter.create-record@1.1.0", { collectionId: t.id });
  s.link(`${form}.submit`, `${create}.submit`);
  s.link(`${form}.valid`, `${create}.enabled`);
  return s.ops;
};

const addSearch = (graph: Graph, t: Tracked, query: string) => {
  const s = sketch(graph);
  const fields = fieldsIn(t.doc).filter((f) => f.kind === "text" || f.kind === "choice");
  const search = s.add("search", "matter.search-input@1.0.0", { label: "Search" }, { region: "left" });
  s.ops.push({ op: "setConfig", id: query, config: { ...graph.instances[query]!.config, searchFields: fields.slice(0, 8).map((f) => f.name) } });
  s.link(`${search}.value`, `${query}.search`);
  return s.ops;
};

const addFilter = (graph: Graph, query: string, field: { name: string; label: string; choices: readonly unknown[] }) => {
  const s = sketch(graph);
  const select = s.add("filter", "matter.select@1.0.0", { label: `Filter by ${field.label}`.slice(0, 80), options: field.choices.map((value) => ({ value })) }, { region: "left" });
  s.ops.push({ op: "setConfig", id: query, config: { ...graph.instances[query]!.config, whereField: field.name, whereOp: "eq" } });
  s.link(`${select}.value`, `${query}.where`);
  return s.ops;
};

const addDelete = (graph: Graph, t: Tracked, view: string) => {
  const s = sketch(graph);
  const remove = s.add("remove", "matter.delete-record@1.0.0", { collectionId: t.id }, { region: "right", title: "Delete" });
  s.link(`${view}.current`, `${remove}.record`);
  return s.ops;
};

const addNumber = (graph: Graph, t: Tracked, label: string, of: { only?: { field: string; value: unknown }; total?: string }) => {
  const s = sketch(graph);
  const query = s.add("counted", QUERY, {
    collectionId: t.id,
    pageSize: 1,
    ...(of.only ? { filter: [{ op: "eq", ...of.only }] } : {}),
    ...(of.total ? { summarize: [of.total] } : {}),
  });
  const sum = of.total ? s.add("total", "matter.aggregate@1.0.0", { field: of.total, op: "sum" }) : s.add("count", "matter.count@1.0.0");
  const card = s.add("number", "matter.metric-card@1.0.0", { label: label.slice(0, 80), format: "number" }, { region: "right" });
  s.link(`${query}.records`, `${sum}.records`);
  s.link(`${sum}.${of.total ? "result" : "count"}`, `${card}.value`);
  return s.ops;
};

export const addNote = (graph: Graph, text: string) => {
  const s = sketch(graph);
  s.add("note", "matter.message@1.0.0", { text }, { region: "main", title: "Note" });
  return s.ops;
};

export type Extra = { id: string; title: string; about: string; block: string; options: { label: string; ops: PatchOp[] }[] };

/** What could still be added for one collection. An extra with nothing to offer is left out. */
export const extrasFor = (graph: Graph, t: Tracked): Extra[] => {
  const fields = fieldsIn(t.doc);
  const list = listIn(graph, t);
  const fed = (port: string) => graph.edges.some((e) => e.to.instance === list?.query && e.to.port === port);
  const has = (pkg: string) => Object.values(graph.instances).some((i) => i.package.startsWith(pkg) && i.config?.collectionId === t.id && i.config.mode !== "edit");
  const is = (label: string, field: string, value: unknown, said = String(value)) => ({ label: `${label} is ${said}`, ops: addNumber(graph, t, `${label}: ${said}`, { only: { field, value } }) });
  const one = (ops: PatchOp[]) => [{ label: "", ops }];
  return [
    { id: "list", title: "List", about: `Everything in ${t.name}, in a table you can edit.`, block: "matter.table@1.1.0", options: list ? [] : one(addList(graph, t)) },
    { id: "form", title: "Add form", about: "A form for adding a new one.", block: "matter.form@1.0.0", options: has("matter.form@") ? [] : one(addForm(graph, t)) },
    { id: "search", title: "Search box", about: "Find something by typing part of it.", block: "matter.search-input@1.0.0", options: list && !fed("search") ? one(addSearch(graph, t, list.query)) : [] },
    {
      id: "filter", title: "Filter", about: "Show only the ones you choose.", block: "matter.select@1.0.0",
      options: list && !fed("where") ? fields.filter((f) => f.kind === "choice").map((f) => ({ label: `By ${f.label}`, ops: addFilter(graph, list.query, f) })) : [],
    },
    {
      id: "count", title: "Count", about: "How many you have. It keeps itself up to date.", block: "matter.metric-card@1.0.0",
      options: [
        { label: "All of them", ops: addNumber(graph, t, "How many", {}) },
        ...fields.flatMap((f) =>
          f.kind === "choice" ? f.choices.map((c) => is(f.label, f.name, c))
          : f.kind === "boolean" ? [is(f.label, f.name, true, "yes"), is(f.label, f.name, false, "no")]
          : []),
      ],
    },
    {
      id: "total", title: "Total", about: "Adds up a number from every one.", block: "matter.metric-card@1.0.0",
      options: fields.filter((f) => f.kind === "number" || f.kind === "integer").map((f) => ({ label: f.label, ops: addNumber(graph, t, `Total ${f.label}`, { total: f.name }) })),
    },
    { id: "delete", title: "Delete button", about: "Deletes the one you picked in the list. It asks first.", block: "matter.delete-record@1.0.0", options: list && !has("matter.delete-record@") ? one(addDelete(graph, t, list.view)) : [] },
  ].filter((x) => x.options.length > 0);
};

/** Why these answers can't make an app yet, or null. */
export const missing = ({ name, details }: Starter) => {
  if (!name.trim()) return "Say what you want to keep track of.";
  if (!details.some((d) => d.label.trim())) return "Add at least one detail.";
  const bare = details.find((d) => d.label.trim() && d.kind === "choice" && !d.choices.replaceAll(",", "").trim());
  return bare ? `List the choices for ${bare.label.trim()}.` : null;
};

/** A list from those answers: where it's kept and what each entry holds. `taken` are names already in use. */
export const listFor = (unique: string, { name, details }: Starter, taken: string[] = []): Tracked => {
  const called = name.trim();
  const doc = schemaFor(unique, called, details.filter((d) => d.label.trim()));
  const problems = checkSchemaDefinition(doc);
  if (problems.length) throw new Error(problems.map((p) => p.message).join("; "));
  const base = key(called, "things");
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return { id, name: called, doc };
};

/** A whole working app from those answers: the kind of data, where it's kept, and the blocks. */
export const trackerFor = (appId: string, { name, details }: Starter): Tracked & { graph: Graph } => {
  const t = listFor(appId, { name, details });
  let graph = blankGraph(appId);
  // Search and filter sit above the form, as someone would look before they add.
  for (const id of ["list", "search", "filter", "form", "count", "total", "delete"]) {
    const extra = extrasFor(graph, t).find((x) => x.id === id);
    if (!extra) continue;
    const made = applyPatch(graph, extra.options[0]!.ops);
    if (!made.ok) throw new Error(made.diagnostics.map((d) => d.message).join("; "));
    graph = made.graph;
  }
  return { ...t, graph };
};

/** What a panel is called on screen. */
export const nameOf = (graph: Pick<Graph, "instances" | "layout">, id: string): string => {
  const inst = graph.instances[id];
  const label = inst?.config?.label;
  return (typeof label === "string" && label) || graph.layout.panels.find((p) => p.instance === id)?.title || (packages.get(inst?.package ?? "")?.title ?? id);
};

export const renameOps = (graph: Graph, id: string, name: string): PatchOp[] => {
  const config = graph.instances[id]!.config;
  return typeof config?.label === "string" && config.label ? [{ op: "setConfig", id, config: { ...config, label: name } }] : [{ op: "setPanel", instance: id, title: name }];
};

export const moveOps = (graph: Graph, id: string, region: Region): PatchOp[] => {
  const { instance, region: _from, when, ...rest } = graph.layout.panels.find((p) => p.instance === id)!;
  return [
    { op: "removePanel", instance },
    { op: "addPanel", instance, region },
    { op: "setPanel", instance, ...rest, ...(when ? { when: `${when.instance}.${when.port}` } : {}) },
  ];
};

/** Takes a panel away with the blocks that only worked for it, so nothing is left pointing nowhere. */
export const removeOps = (graph: Graph, id: string): PatchOp[] => {
  const links = [
    ...graph.edges.map((e) => [e.from.instance, e.to.instance] as const),
    ...graph.layout.panels.flatMap((p) => (p.when ? [[p.when.instance, p.instance] as const] : [])),
  ];
  const shown = new Set(graph.layout.panels.map((p) => p.instance));
  const pkg = (i: string) => graph.instances[i]?.package ?? "";
  const helper = (i: string) => !shown.has(i) || /^matter\.(search-input|select)@/.test(pkg(i));
  const gone = new Set([id]);
  for (const lost of gone) {
    for (const [from, to] of links) {
      if (to === lost && helper(from) && links.every(([f, t]) => f !== from || gone.has(t))) gone.add(from);
      if (from === lost && packages.get(pkg(to))?.kind === "action" && links.every(([f, t]) => t !== to || gone.has(f))) gone.add(to);
    }
  }
  return [...gone].map((i) => ({ op: "removeInstance", id: i }));
};
