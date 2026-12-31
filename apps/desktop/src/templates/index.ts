// The templates this build offers. Matter's shell receives this list from main.tsx and never
// imports a template itself: templates depend on Matter, not the other way round.
import type { Template } from "../apps";
import research from "./research.json";

export const templates: Template[] = [research as Template];
