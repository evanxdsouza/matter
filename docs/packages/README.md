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
