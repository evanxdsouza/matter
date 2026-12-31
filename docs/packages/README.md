# Block packages

A package file is JSON with two fields:

```json
{ "digest": "sha256:…", "manifest": { "apiVersion": "matter/v1", "id": "…", "version": "1.0.0", … } }
```

- `digest` is SHA-256 over the manifest as canonical JSON (keys sorted, no whitespace). Matter recomputes it and refuses the file if it doesn't match.
- `entry` is either `builtin` (a block that ships inside Matter) or `declarative` (one of Matter's fixed views). There is no way to ship code.
- The only declarative view so far is `table:<field>,<field>,…`, which shows records of the block's collection as a sortable table.
- Once `id@version` is installed, its contents can't change. Publish a new version instead.

Try it: Catalogue → Install from file… → `task-table.json`, then add Task Table in Compose and set its collection to `tasks`.

## Publishing a package

1. Write the manifest. Use an existing one in `apps/desktop/src/registry.json` as a starting point.
2. Check and pin it:

   ```bash
   npm run pack-package -- my-manifest.json
   ```

   This validates the manifest the way Matter will, refuses unknown views, and writes `<id>-<version>.json` with its digest. Anyone can install that file with Catalogue → Install from file….
3. To list it in the catalogue that ships with Matter, run with `--registry` and open a pull request. The registry test re-checks every digest.

### Review checklist (for whoever merges)

- [ ] `id` is a namespace the author owns (`matter.*` is reserved).
- [ ] `capabilities` are the least it needs. A view that only displays should ask for `collection.read`, nothing more.
- [ ] `builtin` entries name a handler that already ships in Matter; adding a new built-in block is an app change, not a package.
- [ ] Title and description say plainly what it shows and what it can change.
- [ ] Not a new version of an existing package with different meaning. Same `id`, same purpose.
- [ ] `npm test` passes.
