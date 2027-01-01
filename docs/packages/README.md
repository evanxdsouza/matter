# Block packages

There are two kinds. **Components** (`matter/v2`) are what the workshop makes: blocks made of other blocks, or of a little code. **v1 packages**, further down, hold a fixed view or a data model and no code. Both are installed from Catalogue → Open a package file, which shows what's inside and runs its tests first.

## Components

The easiest way to make one is in the app: All apps → **Make a block**, or select blocks in Compose → **Make a component from…**. By hand, it's a folder with a `component.json` and, for code, a `main.js`; `examples/components/` has six. Evolve writes one when nothing that exists does the job; it goes through the same checks and a few more ([phase13/EVOLUTION.md](../phase13/EVOLUTION.md)).

```json
{
  "apiVersion": "matter/v2", "kind": "component", "runtime": 1,
  "id": "acme.shout", "version": "1.0.0", "title": "Shout", "description": "Makes text loud.",
  "ports": {
    "inputs": { "text": { "type": "value", "schema": "matter.text@1" } },
    "outputs": { "text": { "type": "value", "schema": "matter.text@1" } }
  },
  "entry": { "type": "sandboxed", "language": "javascript", "source": "const run = ({ inputs }) => ({ outputs: { text: (inputs.text ?? '').toUpperCase() } });" },
  "tests": [ { "name": "loud", "inputs": { "text": "hi" }, "expect": { "outputs": { "text": "HI" } } } ]
}
```

- **Made of blocks:** `"entry": { "type": "composite", "graph": { "instances", "edges", "expose" } }`. `expose` maps public ports to inner ones. An inner setting of `{ "$config": "name" }` takes the component's own setting. `dependencies` lists every package used, with its exact version; `capabilities` lists all the access used inside. Missing, extra or unpinned entries are refused.
- **Made of code:** define `run({ inputs, config, state })` and, for event and action inputs, `onEvent(port, payload, now)` and `onAction(port, payload, now)`. Return any of `{ outputs, state, emit: [{ port, payload }], result }`. It's plain JavaScript: no imports, network, files, timers or page, 32 MB, and about a second per call. It can't declare capabilities. To work on a web page or a file, put the code in a composite next to the block that fetches or reads.
- **View:** `ui` is a tree of `column`, `row`, `tabs`, `text`, `code`, `list`, `image`, `progress`, `when`, `input`, `button` and `block` (an inner block's own view). Read with `from`: `output:x`, `input:x`, `state:x`, `config:x`, or `block:inner.port`. There's no HTML, script or style.
- **Tests** give settings, inputs, recorded answers from outside (`host`) and events to send, and say exactly what to expect. They never reach the real web or files. A component that fails its own tests isn't saved or installed from the app.
- **Versions never change** once saved. Make the next one, then pick it in the version menu of the block in Compose. History puts it back.

A package file holds one package, or a component with everything it needs that doesn't ship with Matter:

```json
{ "format": "matter/bundle/v1", "packages": [ { "digest": "sha256:…", "manifest": { } } ] }
```

The host checks the whole file and installs all of it or none. Installing gives no access: an app that uses the component asks when it's saved.

`npm run pack-package -- examples/components/feed-parser` validates a folder and writes the file. The format in full, with limits: [phase12/ARCHITECTURE.md](../phase12/ARCHITECTURE.md).

# v1 packages

A package file is JSON with two fields:

```json
{ "digest": "sha256:…", "manifest": { "apiVersion": "matter/v1", "id": "…", "version": "1.0.0", … } }
```

- `digest` is SHA-256 over the manifest as canonical JSON (keys sorted, no whitespace). Matter recomputes it and refuses the file if it doesn't match.
- `entry` is either `builtin` (a block that ships inside Matter) or `declarative` (one of Matter's fixed views). A v1 package can't ship code.
- The only declarative view so far is `table:<field>,<field>,…`, which shows records of the block's collection as a sortable table.
- Once `id@version` is installed, its contents can't change. Publish a new version instead. Keys built into Matter can't be installed over.
- Ports have a kind and a schema. `value` is current state (may be `null`), `query` a set of records, `event` something that happened (never replayed), `action` a request that returns `{ ok, … }`, one performer per caller. Records use `matter.record@1`, narrowed by `"from": "config:<setting>"` or `"from": "input:<port>"`; other built-in contracts are `matter.trigger@1`, `matter.number@1`, `matter.value@1`, `matter.selection@1`, `matter.fileRef@1`, `matter.passage@1` and `matter.result@1` (`packages/protocol/src/contracts.ts`). Every payload is checked against its port's contract at runtime. Semantics: [ADR 013](../adr/013-functional-runtime.md).

Try it: Catalogue → Open a package file… → `task-table.json`, then add Task Table in Compose and set its collection to `tasks`.

## Bringing your own kind of data

A package can define the records it works with, so a new kind of app needs no Matter release. Add a `data` section to the manifest:

```json
"data": {
  "provides": [ { "apiVersion": "matter/schema/v1", "id": "example.habits.habit", "version": "1.0.0", "title": "Habit", "definition": { … } } ],
  "requires": [ "matter.task@1" ],
  "collections": { "collectionId": "example.habits.habit@1" }
}
```

- **`provides`**: up to 16 schema documents ([format](../data/SCHEMAS.md)). Their ids must be your package id or start with it (`example.habits.*`). Install registers them as owned by your package; installing a different document under a version that already exists fails the whole install.
- **`requires`**: schema families (`id@major`) that must already be registered, by Matter, the person, or another package. Install fails with the missing ones named. While your package is installed, the last registered version of each family can't be deleted.
- **`collections`**: for each config setting that names a collection, the family it must hold. Install needs that family registered too. The host then holds it on every path: saving a layout that points your block at a collection of another family (own or shared) is refused, so is creating that collection with another schema, your block's first write creates the collection in your family, a migration that would move the collection to another major version is refused, and reads and writes check it again.
- Install is one transaction: the package and its schemas go in together or not at all. Uninstalling leaves the schemas (records may use them); they can be deleted from the Data tab once nothing does.
- A schema is checked data, never run.

Try it: install `habit-tracker.json`, then in the Data tab create a collection `habits` holding **Habit**, add a few, and add Habit Table to the app in Compose.

### Checklist for a data package

1. Pick an id you own and name schemas under it.
2. Write the schema. The Data tab's "New kind of data" editor can draft one: build it there, then **Edit as JSON** and copy.
3. Never change a released version. Add fields as a new minor version with defaults, so existing collections can migrate without edits.
4. Use `additionalProperties: false` unless you need to keep unknown fields.
5. Declare `collections` for every collection setting, so a misconfigured block fails loudly instead of showing the wrong thing.
6. `npm run pack-package -- manifest.json` checks the schemas the same way Matter will.

## Publishing a package

1. Write the manifest. Use an existing one in `apps/desktop/src/registry.json` as a starting point.
2. Check and pin it:

   ```bash
   npm run pack-package -- my-manifest.json
   ```

   This validates the manifest the way Matter will, refuses unknown views, and writes `<id>-<version>.json` with its digest. Anyone can install that file with Catalogue → Open a package file….
3. To list it in the catalogue that ships with Matter, run with `--registry` and open a pull request. The registry test re-checks every digest.

### Review checklist (for whoever merges)

- [ ] `id` is a namespace the author owns (`matter.*` is reserved).
- [ ] `capabilities` are the least it needs. A view that only displays should ask for `collection.read`, nothing more.
- [ ] `builtin` entries name a handler that already ships in Matter; adding a new built-in block is an app change, not a package.
- [ ] Title and description say plainly what it shows and what it can change.
- [ ] Not a new version of an existing package with different meaning. Same `id`, same purpose.
- [ ] `npm test` passes.
