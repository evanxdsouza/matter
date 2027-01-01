// What someone does in the app in each section of the site. Names and records are made up.
import { extrasFor, listFor, trackerFor, STARTERS, type Starter, type Tracked } from "../../../apps/desktop/src/simple";
import { blankGraph, createAppFromGraph, graphFromTemplate } from "../../../apps/desktop/src/apps";
import { packages } from "../../../apps/desktop/src/builtins";
import { saveDraft } from "../../../apps/desktop/src/draft";
import { appLibrary, dataHost, revisionStore, schemaHost } from "../../../apps/desktop/src/host";
import { templates } from "../../../apps/desktop/src/templates";
import { applyPatch } from "@matter/runtime";
import type { Graph } from "@matter/protocol";
import type { freshWorld } from "./world";
import { $, type Take } from "./hand";

type World = ReturnType<typeof freshWorld>;
type Row = Record<string, unknown>;
export type LiveScene = {
  /** Fills the Mac, and returns the app to open on, or null for the home screen. */
  before: (world: World) => Promise<string | null>;
  act: (hand: Take) => Promise<void>;
};

/** A date some days from today, so nobody's deadlines are ever years old. */
const day = (from: number) => {
  const d = new Date();
  d.setDate(d.getDate() + from);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const starter = (name: string): Starter => STARTERS.find((s) => s.name === name)!;
// Without "Next step", so the whole table fits the demo's small window.
const STORIES: Starter = { ...starter("Stories"), details: starter("Stories").details.slice(0, 3) };

const keep = async (appId: string, name: string, t: Tracked, graph: Graph, rows: Row[]) => {
  const schema = await schemaHost.register(t.doc);
  await createAppFromGraph(revisionStore, packages, graph);
  await appLibrary.rename(appId, name);
  await dataHost(appId).createCollection(t.id, t.name, schema);
  for (const r of rows) await dataHost(appId).create(t.id, r);
  return appId;
};
/** The app Matter makes from these answers, already in use. */
const tracker = (start: Starter, rows: Row[]) => {
  const appId = `app-${start.name.toLowerCase().replaceAll(" ", "-")}`;
  const made = trackerFor(appId, start);
  return keep(appId, start.name, made, made.graph, rows);
};

const stories = () =>
  tracker(STORIES, [
    { headline: "The school with no Wi-Fi", status: "Writing", deadline: day(2) },
    { headline: "Who fixes the lifts?", status: "Reporting", deadline: day(5) },
    { headline: "A year of empty shops", status: "Editing", deadline: day(6) },
    { headline: "The last print shop", status: "Published", deadline: day(-4) },
  ]);
const assignments = () =>
  tracker(starter("Assignments"), [
    { title: "Media law essay", class: "Law and ethics", due: day(1), done: false },
    { title: "Interview transcript", class: "Reporting", due: day(3), done: false },
    { title: "Campaign pitch", class: "Public relations", due: day(8), done: false },
    { title: "Reading response", class: "Media history", due: day(-2), done: true },
  ]);
const clients = () =>
  tracker(
    { name: "Clients", details: [{ label: "Client", kind: "text", choices: "" }, { label: "Stage", kind: "choice", choices: "New, Talking, Won" }, { label: "Value", kind: "number", choices: "" }, { label: "Next call", kind: "date", choices: "" }] },
    [
      { client: "Corner Bakery", stage: "Talking", value: 1200, next_call: day(1) },
      { client: "Harbour Yoga", stage: "New", value: 800, next_call: day(4) },
      { client: "Northside Books", stage: "Won", value: 2400, next_call: day(9) },
    ],
  );

const RESEARCH = "app-research";
const research = async () => {
  for (const schema of ["source", "note", "task"]) await dataHost(RESEARCH).createCollection(`${schema}s`, `${schema}s`, `matter.${schema}@1.0.0`);
  await createAppFromGraph(revisionStore, packages, graphFromTemplate(templates[0]!, RESEARCH));
  await appLibrary.rename(RESEARCH, "Night buses");
  const data = dataHost(RESEARCH);
  await data.create("sources", { title: "Who rides the last bus?", type: "pdf", authors: ["M. Okafor", "L. Brandt"], date: "2026", assetId: "night-bus" });
  await data.create("tasks", { title: "Ask the city for ridership numbers", status: "todo", dueAt: null });
  await data.create("tasks", { title: "Ride the last bus home", status: "done", dueAt: null });
  return RESEARCH;
};

const field = (name: string) => $(`#form-${name}`);
const tab = (name: string) => $(".rail .tab", name);

export const LIVE: Record<string, LiveScene> = {
  home: {
    before: async () => {
      await Promise.all([stories(), assignments(), clients()]);
      return null;
    },
    act: async (hand) => {
      await hand.wait(900);
      await hand.click($(".app-open", "Stories"), 1);
      hand.beat();
      hand.wide();
      await hand.type(field("headline"), "Who rides the last bus?");
      await hand.pick(field("status"), "Idea");
      await hand.pick(field("deadline"), day(3));
      await hand.click($(".form button", "Add"));
      hand.beat();
      hand.wide();
      await hand.wait(1400);
      await hand.click($("tr", "Who rides"));
      await hand.pick($('tr[aria-selected="true"] select'), "Reporting");
      await hand.click($('tr[aria-selected="true"] button', "Save"));
      hand.beat();
      hand.wide();
      await hand.wait(2200);
    },
  },

  make: {
    before: async () => null,
    act: async (hand) => {
      await hand.wait(700);
      await hand.click($(".starters button", "Something else"), 1);
      await hand.type($(".maker-name input"), "Expenses", 1.25);
      await hand.type($('[aria-label="Detail 1"]'), "What for", 1.25);
      hand.beat();
      await hand.click($(".details-box > button", "Add a detail"), 1.25);
      await hand.type($('[aria-label="Detail 2"]'), "Amount", 1.25);
      await hand.pick($('[aria-label="Kind of answer for Amount"]'), "number", 1.25);
      hand.beat();
      await hand.click($(".details-box > button", "Add a detail"), 1.25);
      await hand.type($('[aria-label="Detail 3"]'), "Paid on", 1.25);
      await hand.pick($('[aria-label="Kind of answer for Paid on"]'), "date", 1.25);
      hand.beat();
      hand.wide();
      await hand.wait(900);
      await hand.click($(".maker-go button"), 1);
      await hand.find(field("what_for"));
      hand.beat();
      hand.wide();
      await hand.wait(900);
      await hand.type(field("what_for"), "Train to the coast");
      await hand.type(field("amount"), "42");
      await hand.pick(field("paid_on"), day(0));
      await hand.click($(".form button", "Add"));
      hand.beat();
      hand.wide();
      await hand.wait(2400);
    },
  },

  research: {
    before: research,
    act: async (hand) => {
      await hand.wait(600);
      await hand.click($('[role="option"]'));
      hand.beat();
      await hand.mark("Two in three night riders");
      hand.beat();
      await hand.type($('[aria-label="New note"]'), "Lead with the workers.");
      await hand.click($(".composer .primary"));
      hand.beat();
      hand.wide();
      await hand.wait(1200);
      await hand.click($('.tasks input[type="checkbox"]'));
      hand.beat();
      hand.wide();
      await hand.wait(2200);
    },
  },

  apps: {
    before: async () => {
      await Promise.all([assignments(), clients()]);
      return null;
    },
    act: async (hand) => {
      await hand.wait(700);
      await hand.click($(".app-open", "Assignments"), 1);
      hand.beat();
      await hand.wait(500);
      await hand.click($("tr", "Media law essay"));
      await hand.click($('tr[aria-selected="true"] input[type="checkbox"]'));
      await hand.click($('tr[aria-selected="true"] button', "Save"));
      hand.beat();
      hand.wide();
      await hand.wait(1300);
      await hand.click($(".app-switch"), 1);
      await hand.click($(".app-open", "Clients"), 1);
      hand.beat();
      await hand.wait(600);
      await hand.type(field("client"), "Riverside Café");
      await hand.pick(field("stage"), "New");
      await hand.type(field("value"), "950");
      await hand.click($(".form button", "Add"));
      hand.beat();
      hand.wide();
      await hand.wait(2400);
    },
  },

  compose: {
    // A short row of blocks, so the whole graph is readable: the list, its table and its save.
    before: async () => {
      const appId = "app-stories";
      const t = listFor(appId, STORIES);
      const made = applyPatch(blankGraph(appId), extrasFor(blankGraph(appId), t).find((x) => x.id === "list")!.options[0]!.ops);
      if (!made.ok) throw new Error("the demo's list doesn't fit a blank app");
      return keep(appId, "Stories", t, made.graph, [
        { headline: "The school with no Wi-Fi", status: "Writing", deadline: day(2) },
        { headline: "Who fixes the lifts?", status: "Reporting", deadline: day(5) },
        { headline: "A year of empty shops", status: "Editing", deadline: day(6) },
      ]);
    },
    act: async (hand) => {
      await hand.click(tab("Change"), 1);
      await hand.click($(".advanced button"), 1);
      await hand.find($('.react-flow__node[data-id="list"]'));
      await hand.wait(900);
      await hand.click($('.react-flow__node[data-id="list"]'), 1.3);
      await hand.click($(".palette button", "Count"), 1.3);
      hand.beat();
      await hand.click($(".palette button", "Metric Card"), 1.3);
      hand.beat();
      await hand.click($(".react-flow__controls-fitview"), 1.1);
      await hand.wait(500);
      // a number can't go where records are wanted
      await hand.drag($('.react-flow__handle[data-nodeid="count"][data-handleid="count"]'), $('.react-flow__handle[data-nodeid="table"][data-handleid="records"]'));
      await hand.find($(".problems"));
      await hand.wait(2400);
      await hand.drag($('.react-flow__handle[data-nodeid="count"][data-handleid="count"]'), $('.react-flow__handle[data-nodeid="metricCard"][data-handleid="value"]'));
      hand.beat();
      await hand.wait(900);
      await hand.click($(".compose-bar .primary"), 1);
      hand.beat();
      hand.wide();
      await hand.wait(2600);
    },
  },

  assistant: {
    before: async (world) => {
      const appId = await stories();
      const graph = (await revisionStore.head(appId))!.graph;
      const [list] = await dataHost(appId).collections();
      const doc = (await schemaHost.list()).find((s) => s.ref === list!.schema)!.doc;
      const count = extrasFor(graph, { id: list!.id, name: list!.name, doc }).find((x) => x.id === "count")!;
      const ops = count.options.find((o) => o.label === "Status is Published")!.ops;
      world.replies.push(
        { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "propose_change", input: { reason: "Add a card that counts your published stories.", ops } }] },
        { stop_reason: "end_turn", content: [{ type: "text", text: "Here's a card that counts published stories. Approve it and it goes on the right." }] },
      );
      return appId;
    },
    act: async (hand) => {
      await hand.wait(500);
      await hand.click(tab("Assistant"), 1);
      await hand.type($(".ask textarea"), "Show how many stories I've published", 1.3);
      await hand.click($(".ask button"), 1.3);
      await hand.find($(".review"));
      hand.beat();
      await hand.wait(2200);
      await hand.click($(".review .primary"), 1.3);
      hand.beat();
      hand.wide();
      await hand.wait(3000);
    },
  },

  history: {
    before: async () => {
      const appId = await stories();
      for (const [panels, reason] of [[["search", "filter"], "took out search and filter"], [["form"], "took out the form"]] as const) {
        const head = (await revisionStore.head(appId))!;
        const saved = await saveDraft(revisionStore, packages, head, panels.map((instance) => ({ op: "removePanel", instance })), reason);
        if (!saved.ok) throw new Error(saved.error);
      }
      return appId;
    },
    act: async (hand) => {
      await hand.wait(1100);
      await hand.click(tab("History"), 1);
      await hand.wait(1000);
      await hand.click(() => [...document.querySelectorAll(".revisions")][0]?.querySelector("li:last-child button"), 1.2);
      hand.beat();
      hand.wide();
      await hand.wait(2200);
      await hand.click(tab("History"), 1);
      (await hand.find($(".backups li:last-child"))).scrollIntoView();
      hand.beat();
      await hand.wait(2600);
    },
  },

  local: {
    before: stories,
    act: async (hand) => {
      await hand.wait(600);
      await hand.click(tab("Data"), 1);
      hand.beat();
      await hand.wait(1500);
      await hand.click(tab("Back up"), 1);
      hand.beat();
      await hand.wait(1900);
      await hand.click(tab("Export"), 1);
      hand.beat();
      await hand.wait(2800);
    },
  },
};
