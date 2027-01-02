// The blocks someone can pick from: what's installed and what ships beside Matter, sorted by what they're for.
import type { Graph, Manifest, PackageIndex, Port } from "@matter/protocol";
import { packages } from "./builtins";
import { fieldLabel } from "./data/fields";
import { byVersion } from "./draft";
import { shelf } from "./install";
import { accessLines } from "./studio/draft";

/** The newest version of everything there is to pick, by title. Installed or not makes no difference to what a block does. */
export const pickable = (): Manifest[] => {
  const newest = new Map<string, Manifest>();
  for (const m of [...shelf.values(), ...packages.values()]) {
    const had = newest.get(m.id);
    if (!had || byVersion(had.version, m.version) < 0) newest.set(m.id, m);
  }
  return [...newest.values()].sort((a, b) => a.title.localeCompare(b.title));
};

export const GROUPS = ["Data", "Text", "Numbers", "Show", "Type and choose", "Files and web", "AI", "Lists you keep", "Logic"] as const;
export type Group = (typeof GROUPS)[number];

const SHOWS = new Set(["matter.chart", "matter.data-table", "matter.markdown", "matter.card"]);
const kindOf = (ports?: Record<string, Port>) => Object.values(ports ?? {})[0]?.schema.split(/[.@]/)[1];

/** Worked out from what a block takes, gives and may reach, so a component someone made lands in the right place too. */
export const groupOf = (m: Manifest): Group => {
  const needs = m.capabilities ?? [];
  const ports = [...Object.values(m.ports.inputs ?? {}), ...Object.values(m.ports.outputs ?? {})];
  if (needs.includes("ai.generate")) return "AI";
  if (needs.some((c) => /^(file|asset|net)\./.test(c))) return "Files and web";
  if (needs.length || ports.some((p) => /^matter\.(record|values)@/.test(p.schema))) return "Lists you keep";
  const gives = kindOf(m.ports.outputs);
  if (SHOWS.has(m.id) || (m.kind === "view" && (!gives || m.id === "matter.item-list"))) return "Show";
  if (m.kind === "view") return "Type and choose";
  if (m.kind !== "component") return m.id === "matter.pick" ? "Data" : "Logic";
  const takes = kindOf(m.ports.inputs);
  if (takes === "json" || gives === "json") return "Data";
  return takes === "text" ? "Text" : "Numbers";
};

const score = (m: Manifest, words: string[]) => {
  const title = m.title.toLowerCase();
  const rest = `${m.description ?? ""} ${m.id} ${groupOf(m)}`.toLowerCase();
  if (!words.every((w) => title.includes(w) || rest.includes(w))) return 0;
  return title.startsWith(words.join(" ")) ? 3 : words.every((w) => title.includes(w)) ? 2 : 1;
};

/** Name matches come before description matches. */
export const search = (all: Manifest[], query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  return all.map((m) => [score(m, words), m] as const).filter(([s]) => s).sort(([a], [b]) => b - a).map(([, m]) => m);
};

const SAID: Record<string, string> = { json: "data", value: "a value", text: "text", number: "a number", boolean: "yes or no", list: "a list", record: "records", values: "form values", fileRef: "a file", trigger: "a press", submission: "a form", result: "a result", passage: "a passage", selection: "a selection" };
/** What goes through a port, for someone who has never seen a schema. */
export const said = (p: Port) => SAID[p.schema.split(/[.@]/)[1] ?? ""] ?? "records";
const list = (ports?: Record<string, Port>) => Object.entries(ports ?? {}).map(([name, p]) => {
  const label = fieldLabel(name).toLowerCase();
  return label === said(p) ? label : `${label} (${said(p)})`;
}).join(", ");

export const takesAndGives = (m: Manifest) =>
  [["Takes", list(m.ports.inputs)], ["Gives", list(m.ports.outputs)]].filter(([, l]) => l).map(([w, l]) => `${w} ${l}.`).join(" ");

const RECENT = "matter.recentBlocks";
export const recent = (): string[] => JSON.parse(localStorage.getItem(RECENT) ?? "[]");
export const used = (id: string) => localStorage.setItem(RECENT, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 6)));

/** What an app would be asked to allow, without saying which part of the block asks. */
export const asksTo = (m: Manifest, index: PackageIndex) => [...new Set(accessLines(m, index).map((l) => l.replace(/^[^:]*\): /, "")))];

/** What someone would want to know about an app before making it. */
export const lookInside = (graph: Pick<Graph, "instances">, index: PackageIndex) => {
  const blocks = [...new Set(Object.values(graph.instances).map((i) => index.get(i.package)).filter((m) => m !== undefined))];
  const needs = new Set(blocks.flatMap((m) => m.capabilities ?? []));
  return { blocks, access: [...new Set(blocks.flatMap((m) => asksTo(m, index)))], ai: needs.has("ai.generate"), web: needs.has("net.fetch") };
};
