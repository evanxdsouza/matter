# Matter Community Edition

![photo of home page](https://cdn.hackclub.com/01a2d566-9cb1-7bda-a0d6-7dac65e224d0/Screenshot%202027-01-02%20at%201.26.37%E2%80%AFPM.png)

A local-first platform for making your own desktop software from blocks. Put blocks together, turn what you made into a block of its own, write a some code when you need a new block, and use the result in any app. An app can be a tracker, a CRM or anything you want.

**Status: beta.** macOS 12+ on Apple Silicon. 

**Licence:** [GNU AGPL, version 3](LICENSE) (`AGPL-3.0-only`), copyright 2026–2027 Evan Xavier. You can use, change and share it. If you share a changed version, or let people use one over a network, you have to offer them its source under the same licence. It covers the files in this version, not ones that were here before the licence was added.

## Get it

Download the `.dmg` from [Releases](https://github.com/evanxdsouza/matter/releases), open it, and drag Matter Community to Applications.

Press **Start building**. Nothing needs an account, and most ready-made apps work offline. A few blocks ask an AI model; for those, paste a key of your own (Anthropic, OpenAI, or a server that works like OpenAI's) on the first screen or later under **AI key**.

## Build it

Needs Node 22+ and Rust (stable).

```bash
npm install
```

```bash
cd apps/desktop && npm run tauri dev
```

Release build, with every licence notice inside (writes the `.dmg` to `apps/desktop/src-tauri/target/release/bundle/dmg/`):

```bash
npm run release -w apps/desktop
```

Tests. The Rust ones need the window built first (`npm run build -w apps/desktop`):

```bash
npm test && (cd apps/desktop/src-tauri && cargo test)
```


