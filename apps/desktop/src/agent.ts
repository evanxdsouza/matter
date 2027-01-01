// The assistant's loop. The host makes the model call; this side runs the two tools. Neither
// tool saves anything: propose_change only produces a preview the person approves or declines.
import { effectiveContracts, validateGraph, type Diagnostic, type PackageIndex } from "@matter/protocol";
import { parseProposalInput, type PatchOp, type Preview, type Proposal, type RevisionStore } from "@matter/runtime";
import { plain, prepareProposal } from "./draft";

export type Block = { type: string; [key: string]: unknown };
export type Turn = { role: "user" | "assistant"; content: Block[] };
export type Reply = { content: Block[]; stop_reason: string | null };
export type Pending = { proposal: Proposal; preview: Preview };
export type Step = (history: Turn[]) => Promise<Reply>;

export const MAX_STEPS = 8;

const text = (t: string): Block => ({ type: "text", text: t });

// Blocks before a fallback came from the model that refused; keep the fallback marker itself.
const afterFallback = (content: Block[]) => {
  const cut = content.map((b) => b.type).lastIndexOf("fallback");
  return cut < 0 ? content : content.filter((b, i) => i >= cut || (b.type !== "thinking" && b.type !== "tool_use"));
};

/** A collection's name, schema and field names. Never its records. */
export type CollectionShape = { id: string; schema: string; fields: string[] };

// `collections` is there only while the person has allowed the assistant to see collection structure.
type Ctx = { store: RevisionStore; packages: PackageIndex; appId: string; onPending: (p: Pending) => void; collections?: () => Promise<CollectionShape[]> };

const runTool = async (name: string, input: unknown, ctx: Ctx): Promise<{ content: string; is_error?: boolean }> => {
  const head = await ctx.store.head(ctx.appId);
  if (!head) return { content: "The workspace doesn't exist yet.", is_error: true };
  if (name === "read_workspace") {
    const g = head.graph;
    const catalogue = [...ctx.packages].map(([key, m]) => ({
      package: key, title: m.title, description: m.description, ports: m.ports, configSchema: m.configSchema,
      capabilities: m.capabilities, data: m.data, entry: m.entry.type,
    }));
    // What each existing connection actually carries, once settings and upstream blocks narrow it.
    const c = effectiveContracts(g, ctx.packages);
    const connections = g.edges.map((e) => ({ id: e.id, carries: c.output(e.from.instance, e.from.port), accepts: c.input(e.to.instance, e.to.port) }));
    const problems = validateGraph(g, ctx.packages).diagnostics.map((d) => d.message);
    const collections = ctx.collections ? await ctx.collections() : "not shared: the person hasn't allowed collection structure";
    return { content: JSON.stringify({ revision: g.revision, graph: g, packages: catalogue, connections, problems, collections }) };
  }
  if (name === "propose_change") {
    const parsed = parseProposalInput(input);
    if (!parsed.ok) return { content: `Not a valid proposal: ${parsed.error}`, is_error: true };
    const { proposal, preview } = await prepareProposal(ctx.store, ctx.packages, head, parsed.ops, `assistant: ${parsed.reason}`);
    if (!preview.ok) return { content: `The change has problems; fix them and propose again: ${plain(preview.diagnostics)}`, is_error: true };
    ctx.onPending({ proposal, preview });
    return { content: "Shown to the person for review. Nothing has changed yet; they'll approve or decline it. Don't say it's done." };
  }
  return { content: `There is no tool called ${name}.`, is_error: true };
};

// One user message in, the assistant's words out. Appends to history in place of returning a copy,
// because each step's request must carry every earlier block unchanged.
export const runTurn = async (history: Turn[], userText: string, step: Step, ctx: Ctx) => {
  history.push({ role: "user", content: [text(userText)] });
  const said: string[] = [];
  for (let i = 0; i < MAX_STEPS; i++) {
    const reply = await step(history);
    const content = afterFallback(reply.content).filter((b) => b.type !== "text" || (typeof b.text === "string" && b.text !== ""));
    if (reply.stop_reason === "refusal") return { said: [...said, "The assistant declined to answer that."] };
    history.push({ role: "assistant", content });
    for (const b of content) if (b.type === "text" && typeof b.text === "string") said.push(b.text);
    if (reply.stop_reason !== "tool_use") {
      if (reply.stop_reason === "max_tokens") said.push("(The reply was cut off.)");
      return { said };
    }
    const results: Block[] = [];
    for (const b of content.filter((b) => b.type === "tool_use")) {
      const r = await runTool(String(b.name), b.input, ctx).catch((e: unknown) => ({ content: `Tool failed: ${e instanceof Error ? e.message : String(e)}`, is_error: true }));
      results.push({ type: "tool_result", tool_use_id: b.id, ...r });
    }
    history.push({ role: "user", content: results });
  }
  return { said: [...said, "(Stopped after several steps without finishing.)"] };
};

// Plain words for a patch op, for the review card.
export const describeOp = (op: PatchOp): string => {
  switch (op.op) {
    case "addInstance": return `Add ${op.package.split("@")[0]} block "${op.id}"`;
    case "removeInstance": return `Remove block "${op.id}" (its records are kept)`;
    case "setConfig": return `Change settings of "${op.id}" to ${JSON.stringify(op.config)}`;
    case "setPackage": return `Switch "${op.id}" to ${op.package}`;
    case "connect": return `Connect ${op.from} → ${op.to}`;
    case "disconnect": return `Disconnect link "${op.id}"`;
    case "addPanel": return `Show "${op.instance}" in the ${op.region} panel`;
    case "removePanel": return `Hide "${op.instance}"`;
    case "setPanel": {
      const bits = [
        op.title !== undefined && (op.title === null ? "use the block's own name" : `title it "${op.title}"`),
        op.size !== undefined && (op.size === null ? "default size" : `make it ${op.size}`),
        op.collapsed !== undefined && (op.collapsed ? "start it folded" : "start it open"),
        op.when !== undefined && (op.when === null ? "always show it" : `show it only while ${op.when} says yes`),
      ].filter(Boolean);
      return `Panel "${op.instance}": ${bits.join(", ") || "no change"}`;
    }
    case "setLayout": return `Set column sizes: ${Object.entries(op.sizes).map(([k, v]) => `${k} ${v}${k === "bottom" ? "%" : "px"}`).join(", ")}`;
    case "bind": return `Use ${op.collection} from app ${op.app} here as "${op.local}"`;
    case "unbind": return `Stop using the shared "${op.local}"`;
  }
};

export const warnings = (p: Preview) => p.diagnostics.filter((d: Diagnostic) => d.severity === "warning").map((d) => d.message);
