// Test fixtures: the research template instantiated under a fixed id, as older tests expect.
import { graphFromTemplate, grantsFor, type Template } from "./apps";
import { packages } from "./builtins";
import research from "./templates/research.json";

export const researchKit = () => graphFromTemplate(research as Template, "research");
export const researchGrants = grantsFor(researchKit(), packages);
