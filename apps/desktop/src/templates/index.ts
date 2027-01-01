// The templates this build offers. Matter's shell receives this list from main.tsx and never
// imports a template itself: templates depend on Matter, not the other way round.
import type { Template } from "../apps";
import documents from "./documents.json";
import feeds from "./feeds.json";
import plainWords from "./plain-words.json";
import research from "./research.json";
import textBench from "./text-bench.json";

export const templates: Template[] = [research, documents, feeds, textBench, plainWords] as Template[];
