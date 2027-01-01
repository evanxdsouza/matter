// A component on its way between two copies of Matter: itself and every component it needs, each
// with its digest. Blocks that ship with Matter are named, not carried.
import { digest, packageRef, schemaCheck, validatePackage, withDependencies, type Diagnostic, type Manifest, type PackageIndex } from "@matter/protocol";

export const BUNDLE_BYTES = 4_000_000;
export type Bundle = { format: "matter/bundle/v1"; packages: { digest: string; manifest: Manifest }[] };

const check = schemaCheck({
  type: "object", required: ["format", "packages"], additionalProperties: false,
  properties: {
    format: { const: "matter/bundle/v1" },
    packages: { type: "array", minItems: 1, maxItems: 64, items: { type: "object", required: ["digest", "manifest"], additionalProperties: false, properties: { digest: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" }, manifest: { type: "object" } } } },
  },
});
const error = (code: string, message: string): Diagnostic => ({ code, severity: "error", message });

export const makeBundle = async (ref: string, packages: PackageIndex, builtIn: (ref: string) => boolean): Promise<Bundle> => {
  const need = withDependencies(ref, packages);
  if (!need.ok) throw new Error(`${need.missing} isn't installed, so ${ref} can't be exported whole`);
  const mine = need.refs.filter((r) => !builtIn(r)).map((r) => packages.get(r)!);
  return { format: "matter/bundle/v1", packages: await Promise.all(mine.map(async (manifest) => ({ digest: await digest(manifest), manifest }))) };
};

/** A single-package file, as `npm run pack-package` has always written, is a bundle of one. */
export const asBundle = (doc: unknown): unknown =>
  typeof doc === "object" && doc !== null && "digest" in doc && "manifest" in doc ? { format: "matter/bundle/v1", packages: [{ digest: doc.digest, manifest: doc.manifest }] } : doc;

/**
 * Everything wrong with a bundle against what's installed, or its packages in an order where each
 * comes after what it needs. The host checks again before it writes anything.
 */
export const readBundle = async (doc: unknown, installed: PackageIndex): Promise<{ ok: true; packages: Bundle["packages"] } | { ok: false; diagnostics: Diagnostic[] }> => {
  const no = (...diagnostics: Diagnostic[]) => ({ ok: false as const, diagnostics });
  if (new TextEncoder().encode(JSON.stringify(doc ?? null)).length > BUNDLE_BYTES) return no(error("BUNDLE_TOO_LARGE", `a package file is at most ${BUNDLE_BYTES} bytes`));
  const input = asBundle(doc);
  const shape = check(input);
  if (shape.length) return no(...shape.map((p) => error("BUNDLE_INVALID", `${p.path || "/"} ${p.message}`)));
  const bundle = input as Bundle; // manifests are still unchecked, and validatePackage does that next
  const waiting = new Map<string, Bundle["packages"][number]>();
  for (const p of bundle.packages) {
    const ref = packageRef(p.manifest);
    if ((await digest(p.manifest)) !== p.digest) return no(error("INTEGRITY", `${ref} isn't what its digest says; the file is damaged or was changed`));
    const twin = waiting.get(ref);
    if (twin && twin.digest !== p.digest) return no(error("VERSION_CONFLICT", `the file holds two different packages called ${ref}`));
    const here = installed.get(ref);
    if (here && (await digest(here)) !== p.digest) return no(error("VERSION_CONFLICT", `${ref} is already installed with different contents`));
    waiting.set(ref, p);
  }
  const index = new Map(installed);
  const packages: Bundle["packages"] = [];
  while (waiting.size) {
    const next = [...waiting].find(([, p]) => Object.entries(p.manifest.dependencies ?? {}).every(([id, v]) => !waiting.has(`${id}@${v}`)));
    if (!next) return no(error("COMPONENT_CYCLE", `${[...waiting.keys()].join(" and ")} need each other`));
    const [ref, p] = next;
    const problems = validatePackage(p.manifest, index);
    if (problems.length) return no(...problems);
    waiting.delete(ref);
    index.set(ref, p.manifest);
    packages.push(p);
  }
  return { ok: true, packages };
};
