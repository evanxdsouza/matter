# Phase 12 architecture: blocks, clay and general-purpose components

Written from `66dbc1f`, before any Phase 12 code. Where the build later differed, the text was corrected and the difference is listed in [PLAN.md](PLAN.md#what-changed-while-building).

Matter is a platform for creating functionality, not a catalogue of it. Two ideas carry that:

- **Blocks** are reusable capabilities with typed ports.
- **Clay** is making a new block: from other blocks (a *composite* component) or from code that can't touch anything (a *sandboxed* component).

## 1. What exists

```
protocol   manifests, graphs, validation, payload contracts, record schemas, digests
runtime    patches → proposals → revisions, grant keys, execution session, block library
desktop    React shell: app library, workspace, Compose, Data, Catalogue, assistant
host       Rust/Tauri: SQLite, revisions, grants, packages, records, files, model calls
```

A graph has instances, edges and layout. One execution session per revision owns ordering, payload checks, limits and disposal. The host derives its own `@scope:` keys from the saved graph and asks natively for anything new.

### Reused as it is

| Piece | Why it carries over |
|---|---|
| Typed ports, `validatePayload`, `compatible` | Nothing about them is record-specific except the record family contracts |
| Session scheduler, event queue, task slots, limits | Blocks are opaque to it |
| Revisions, proposals, digest-bound approval, rollback | Installing, upgrading and extracting are all graph changes |
| Host-derived scope keys and the native dialog | Already keyed by instance, package version and resource |
| Package store: immutable `id@version`, digests recomputed by the host | Needs more kinds of entry, not a second system |
| Compose, preview sessions, pdf.js, content-addressed assets | Used by the studio and the document components |

### Where it drifted

The product drifted into a tracker builder. The evidence, by file:

| Assumption | Where |
|---|---|
| A block's only host access is a collection | `session.ts` `HostAdapter`, `ctx.data`; `scoped()` recognises only `collection.*` |
| Only collections have a scope | `db.rs` `scope_grant`, `access.ts` `scopeGrant`: everything else is `-` |
| Only `config.collectionId` binds an instance to a resource | `db.rs` `authorize` |
| A file is reachable only through a record | `db.rs` `asset_reachable`; the only import makes `matter.source` records |
| A package can't compute anything new | ADR 004, `packages.rs` `check_shape`, the Catalogue copy |
| Creating starts from "What do you want to keep track of?" | `Library.tsx`, `Maker.tsx`, the empty app, the welcome |
| Every app has a Data page | `App.tsx` |

The runtime underneath was never limited to records: `matter.constant → matter.text-transform → matter.display` has always run with no collection. The correction is additive.

## 2. Layers

| Layer | What is in it | Phase 12 |
|---|---|---|
| Core | `protocol`, `runtime`, the host's stores, grants and capability broker | yes |
| Components | manifests v2, composites, sandbox, built-in primitives, packages | yes |
| Studio | Compose, extraction, the component workbench, component proposals | the parts needed to make, test and install one |
| Evolution | proposals that change an app over time | data shape only, [section 14](#14-evolution-phase-13) |
| Ecosystem | marketplace, sync, accounts | no |

These are responsibilities. No repository or package was split for them.

## 3. Components

One `Manifest` type, two API versions. `matter/v1` keeps its meaning and its validator byte for byte. `matter/v2` is for `kind: "component"`:

```jsonc
{
  "apiVersion": "matter/v2",
  "id": "acme.feed-reader", "version": "1.0.0", "kind": "component",
  "title": "Feed Reader", "description": "…", "documentation": "…",
  "runtime": 1,                              // component runtime it was made for
  "ports": { "inputs": {}, "outputs": {} },  // the public interface, same port type as v1
  "configSchema": {},
  "capabilities": ["net.fetch"],             // the most anything inside may use
  "dependencies": { "matter.fetch": "1.0.0" }, // exact versions, every one used
  "entry": { "type": "composite", "graph": { } }
        // or { "type": "sandboxed", "language": "javascript", "source": "…" },
  "state": { "query": "" },                  // sandboxed only: starting interaction state
  "ui": { },                                 // optional declarative view
  "assets": { "logo.png": { "mime": "image/png", "data": "<base64>" } },
  "tests": [ ]
}
```

| Category | Entry | Runs where |
|---|---|---|
| A primitive | `builtin`, `declarative` | Matter's own code |
| B composite | `composite` | its inner blocks run in the app's session |
| C sandboxed | `sandboxed` | a JavaScript interpreter inside WebAssembly, inside a worker |

Everything a component needs is **inline in its manifest**, so one digest covers all of it and there is no directory to escape from.

## 4. Nested graphs

**Choice: expand, don't nest sessions.** `expandGraph` replaces each composite instance with its inner instances, named `outer/inner`, and rewires edges through its public ports. One session then runs the flat graph.

Why: ordering, event chains, action limits, cancellation and disposal already work across a graph. A session inside a session would need each of them rebuilt across a boundary, and would let nesting multiply the limits.

- **Identity.** `/` isn't allowed in an instance id, so `reader/fetch` can't collide. The same graph always expands to the same ids.
- **Interface.** `expose.inputs` maps a public input to one or more inner inputs, `expose.outputs` maps a public output to one inner output. Kinds must match and contracts must be compatible in the direction data flows. An action input has exactly one inner performer.
- **Config.** An inner setting of `{ "$config": "feedUrl" }` takes the component's own setting. Nothing else is substituted: no expressions.
- **Instances.** Two instances of a component are two sets of ids, so inputs, outputs, tasks, errors, persistent state and grants are separate.
- **Limits.** Depth 4; 200 blocks and 1,000 edges after expansion, the same as a flat graph. A component that contains itself, at any distance, is refused.
- **Hidden by default.** The workspace shows one panel. The inspector lists inner blocks, because hiding a failure's location helps nobody.

The host repeats the identity part in Rust (`components::flatten`), because grants depend on it. `packages/protocol/fixtures/expand-cases.json` holds both to the same answers.

## 5. Computation: the sandbox

| Option | Verdict |
|---|---|
| A web worker with the package's JavaScript | Not a boundary. It has the page's origin, `fetch`, `importScripts`, and storage. |
| An expression language of our own | Safe, and too weak to parse a feed. Growing it means writing an interpreter. |
| WebAssembly modules from packages | A real boundary, but nobody can write or review one in the app. |
| A JavaScript engine in the Rust host | Strong if isolated, but an engine bug would be in the most privileged process. |
| **QuickJS compiled to WebAssembly, in a worker** | **Chosen.** |

The code is interpreted by QuickJS, whose whole world is one WebAssembly memory. It has the JavaScript language and nothing else: no `fetch`, `process`, DOM, timers, modules or Matter object. Matter passes one JSON string in and takes one JSON string out.

| Limit | Value | Enforced by |
|---|---|---|
| Memory | 32 MB | QuickJS allocator |
| Stack | 256 KB | QuickJS |
| Time | 1 s | QuickJS interrupt, checked between bytecodes |
| Time, hard | 3 s | the worker is terminated and replaced |
| Input and output | 1 MB each | checked before and after |

The second time limit is needed: in testing, a loop allocating large arrays ran 1.8 s against a 300 ms interrupt, because native work isn't interrupted.

**Sandboxed code can't ask for a capability at all.** A sandboxed manifest that declares one is refused. Code that needs a file or the network is put in a composite next to the block that does. So code never holds authority, and a person reviewing a package sees exactly which Matter block reaches outside.

A fresh interpreter runs each call. Nothing carries over except the `state` the code returned.

**What this doesn't promise.** Strength rests on QuickJS, its WebAssembly build and the web view's WebAssembly engine. Code can waste up to 3 s of one core per call. It can read the clock. A component's output can still be wrong or misleading.

## 6. Capabilities

A block that needs the outside world calls `ctx.host(operation, args)`. That becomes one host command:

```
capability_request { appId, instance, package, operation, args, requestId } → structured result
capability_cancel  { requestId }
```

| Capability | Operations | Resource in the scope key |
|---|---|---|
| `collection.read`, `collection.write` | as before | `owner/collection` |
| `asset.import`, `asset.read` | as before; read also takes picked files | `-` |
| `file.pick` | `file.pick` | kinds allowed, e.g. `pdf,text` |
| `file.export` | `file.export` | `-`; the person picks each destination |
| `net.fetch` | `net.fetch` | allowed origins |
| `state.persist` | `state.get`, `state.set` | `-`; always its own |
| `ai.generate` | `ai.generate` | `-` |

For every request the host checks, in this order and from its own saved copy of the graph:

1. the instance exists in the app's current revision, expanding components;
2. the package named is the one that instance runs;
3. that package's manifest declares the capability, **and so does every component around it**;
4. the plain grant is held;
5. the scope key, re-derived now, is held;
6. the arguments fit the scope (for example, the URL's origin is allowed).

Step 3 is why nesting can't widen authority. Installing a composite whose inner blocks use more than it declares is refused too.

A composite's grants are for the exact inner block: `reader/fetch:net.fetch` with `@scope:reader/fetch:net.fetch=matter.fetch@1.0.0>https://example.com`. Changing the component version, the inner block or the address asks again.

**Revoking.** A grant goes when its block leaves the graph, and each request reads grants afresh, so the next one fails.

**Previews.** A preview session refuses every capability operation before it reaches the host. Component tests use recorded answers.

### Network

`GET` over `https` only. The origin must be in the block's scope. Redirects are followed by hand, at most 5, and each hop must be in scope too. Names are resolved by Matter's own resolver, which drops private, loopback, link-local and other non-public addresses, so the address checked is the address used. 15 s, 900,000 bytes. No cookies, credentials, caller headers or system proxy. Refusals are structured errors.

### Files

The host opens every dialog. A component never supplies or sees a path. Export writes only where the person just chose; replacing a file is confirmed by the system's save dialog.

## 7. Resource handles

Picking a file returns a `matter.fileRef@1` whose `assetId` is `res:<random id>`. The host keeps the path, the app it belongs to and what it was when picked.

- Used by another app, or by a block without `asset.read`, it is refused. Knowing the id isn't enough.
- It lasts until the app is closed or Matter quits. Nothing about it is written to disk.
- Each read checks again that it's a regular file, the size limit and the file type.
- Bytes travel as one binary reply to the trusted viewer or extractor, never through a port.

Reusing `fileRef` means the existing PDF viewer shows a picked file without a change.

## 8. State

| Kind | Lives | Saved |
|---|---|---|
| Execution state: inputs, outputs, tasks | the session | no |
| Interaction state: typed text, a selected row, a sandboxed component's `state` | the session | no |
| Configuration | the graph | with each revision |
| Component-owned state | `component_state`, by app, instance and key | only through `state.persist` |
| Collections | the app's records | yes |
| Shared state | a `@bind:` grant to another app's collection | yes |

Component state is written by one package id. A different package in the same place reads nothing instead of another's data. A newer version of the same package reads what the older one wrote and must accept it; a shape it doesn't accept fails its port contract and shows as an error. 64 KB a value, 32 keys an instance. Deleted with the app.

## 9. Component UI

Three layers, in the order a person meets them:

1. **App layout** places panels. Unchanged.
2. **Component UI** is a small tree of nodes in the manifest, drawn by Matter: `column`, `row`, `tabs`, `text`, `code`, `list`, `image`, `document`, `progress`, `when`, `input`, `button`, `block`.
3. **A block's own view**, used through the `block` node.

A node reads with `from` (`output:x`, `input:x`, `state:x`, `config:x`, or `block:inner.port` in a composite). An `input` writes one key of a sandboxed component's state. A `button` triggers one of the component's own event or action inputs. All text is drawn as text. There is no HTML, no script, no style and no URL loading; images are packaged PNG, JPEG or WebP.

This is deliberately not a layout language.

## 10. Packages

The existing package file, `{ digest, manifest }`, still works. A bundle carries a component with the components it needs:

```jsonc
{ "format": "matter/bundle/v1", "packages": [ { "digest": "sha256:…", "manifest": {} } ] }
```

The host checks the whole bundle, then installs all of it or none of it. It refuses invalid manifests, unknown entry types, asset names that aren't plain relative paths, more than 1 MB a package or 4 MB a bundle, dependencies that are missing, circular, or not pinned exactly, the same version with different contents, digest mismatches, and a `runtime` it doesn't have.

Installing makes a component available. It grants nothing; access is asked for when an app that uses it is saved.

**Upgrades** are a graph change, `setPackage`, that keeps the instance, its connections and its panel. It's previewed, approved and reversible from History like any other.

**Local work** is kept as drafts in the host. A draft can change; a saved version can't.

## 11. Tests in packages

```jsonc
{ "name": "parses a feed", "config": {}, "inputs": { "xml": "<rss>…" },
  "host": [ { "operation": "net.fetch", "result": {} } ],
  "send": [ { "port": "refresh", "payload": {} } ],
  "expect": { "outputs": { "count": 2 }, "events": {}, "results": [], "error": "…" } }
```

They run in the same session code as an app, with a host that only knows the recorded answers. No desktop app is needed. The workbench runs them before saving a version, and installing in the app runs them before the install.

## 12. Assistant and inference

The assistant gets a third tool, `propose_component`. It returns a draft, which goes through the same validation, tests, install and permission path as a person's. Neither tool can install or save.

`inference.rs` defines Matter's own request and reply types. Anthropic is the one provider behind them. Keys stay in the Keychain; no command returns one.

What it can do is put blocks together and write code for the sandbox. It can't add a new kind of access: that needs a new Matter block.

## 13. Backwards compatibility

- v1 manifests, graphs, revisions, grant keys and package files are read as before. No stored graph is rewritten.
- New built-ins are new ids. Existing versions don't change.
- The store moves from `user_version` 4 to 5 by adding two tables.
- `asset.read` now also covers files picked in the same app. Picking one needs `file.pick`, which is asked for separately.

## 14. Evolution (Phase 13)

Defined, not built. A proposal will extend today's:

```ts
type EvolutionProposal = {
  reason: string;
  evidence: { source: "person" | "diagnostics"; summary: string }[]; // never record contents
  graph?: PatchOp[];
  components?: { manifest: Manifest; digest: string }[];  // drafts until approved
  upgrades?: { instance: string; from: string; to: string }[];
  schemas?: { doc: SchemaDefinition; migrate?: { collection: string; from: string } }[];
  access: string[];                      // host-derived, shown in full
  tests: { component: string; passed: number; failed: number }[];
  preview: { ok: boolean; diagnostics: Diagnostic[] };
  rollback: { revision: string; backup?: string };
};
```

Rules it must keep: the person starts it or has asked for it; nothing privileged installs itself; access never grows without the native dialog; activity isn't watched; records aren't sent to a model unless the person sends them.

## 15. Open-core boundaries

Candidates only. No licence was chosen and nothing was split.

| Part | Could stand alone | Depends on |
|---|---|---|
| `packages/protocol` | yes | `@cfworker/json-schema` |
| `packages/runtime` | yes | protocol, QuickJS |
| `apps/desktop` host and shell | yes | both, Tauri |
| Hosted catalogue, sync, managed inference | don't exist | would depend on the above, never the reverse |

Nothing in the open part may need a proprietary service to run.

## 16. Tradeoffs

- Expanding means a component update changes grant keys, so the person is asked again. That's the safe direction.
- A fresh interpreter per call costs about a millisecond and can't keep a large index in memory.
- Everything inline makes packages easy to check and poor for large media.
- Files have to be picked again after a restart. Remembering paths would need its own permission.
- `https` only, and no proxy, means feeds behind a corporate proxy don't load.
- One provider behind the inference interface. The seam is real, but only one side of it is proven.
