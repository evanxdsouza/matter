// The templates this build offers. Matter's shell receives this list from main.tsx and never
// imports a template itself: templates depend on Matter, not the other way round.
import type { Template } from "../apps";
import csvWorkbench from "./csv-workbench.json";
import dataVisualiser from "./data-visualiser.json";
import documents from "./documents.json";
import extractionWorkbench from "./extraction-workbench.json";
import feeds from "./feeds.json";
import handySums from "./handy-sums.json";
import jsonStudio from "./json-studio.json";
import plainWords from "./plain-words.json";
import research from "./research.json";
import textBench from "./text-bench.json";
import textToolkit from "./text-toolkit.json";
import writingDesk from "./writing-desk.json";

// The first one is the picture on the welcome screen, and the site's demo opens it.
export const templates = [
  research, csvWorkbench, dataVisualiser, writingDesk, textToolkit, documents, jsonStudio, handySums, feeds, textBench, extractionWorkbench, plainWords,
] as Template[];
