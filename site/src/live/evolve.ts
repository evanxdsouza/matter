// What the model says in the Evolve section. It's written here; no model is called. What the app
// does with it is real: the component is checked, its tests run in the sandbox, and the changed
// app is tried before anyone is asked. evolve.test.ts fails if Matter would turn any of it down.
import type { Reply } from "../../../apps/desktop/src/agent";

const TEXT = { type: "value", schema: "matter.text@1" };

const readingTime = {
  apiVersion: "matter/v2", kind: "component", runtime: 1,
  id: "my.reading-time", version: "1.0.0", title: "Reading time", description: "Says about how long a text takes to read.",
  ports: { inputs: { text: TEXT }, outputs: { says: TEXT } },
  entry: {
    type: "sandboxed", language: "javascript",
    source: `const run = ({ inputs }) => {
  const words = (inputs.text ?? "").split(/\\s+/).filter(Boolean).length;
  const minutes = Math.ceil(words / 230);
  return { outputs: { says: words ? "About " + minutes + " min, " + words + (words === 1 ? " word" : " words") : "Nothing to read yet" } };
};`,
  },
  ui: { type: "text", from: "output:says" },
  tests: [
    { name: "a few words", inputs: { text: "The last bus leaves at two" }, expect: { outputs: { says: "About 1 min, 6 words" } } },
    { name: "one word", inputs: { text: "bus" }, expect: { outputs: { says: "About 1 min, 1 word" } } },
    { name: "rounds up", inputs: { text: "bus ".repeat(231) }, expect: { outputs: { says: "About 2 min, 231 words" } } },
    { name: "no text", inputs: { text: "" }, expect: { outputs: { says: "Nothing to read yet" } } },
  ],
};

export const ASKED = "Tell me how long this takes to read";

const use = (name: string, input: Record<string, unknown>): Reply => ({
  content: [{ type: "tool_use", id: name, name, input }], stop_reason: "tool_use", usage: { input: 0, output: 0 },
});

export const replies = (): Reply[] => [
  use("find_components", { query: "how long text takes to read" }),
  use("draft_component", { because: "Text Transform counts words, but nothing turns that into time.", manifest: readingTime }),
  use("propose_evolution", {
    limitation: "It counts words, but doesn't say how long they take to read.",
    summary: "Shows about how long your text takes to read, as you type.",
    ops: [
      { op: "addInstance", id: "time", package: "my.reading-time@1.0.0" },
      { op: "connect", from: "change.text", to: "time.text" },
      { op: "addPanel", instance: "time", region: "left" },
    ],
    checks: [{
      name: "a short note", act: [{ do: "set", at: "paste.text", value: "The last bus leaves at two" }],
      expect: { "time.says": "About 1 min, 6 words", "result.text": "The last bus leaves at two" },
    }],
  }),
];
