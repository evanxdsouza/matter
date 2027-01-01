# How an app changes

The reasons are in [ADR 016](../adr/016-evolution.md). This is how it works and what it promises.

## Who does what

| Part | Does | Can't |
|---|---|---|
| The model | calls six tools: search components, read them, draft one, propose a change, ask a question, say it can't be done | save, install, allow, read records or files |
| The engine, `packages/runtime/src/evolution` | runs the tools, tests drafts, tries the changed app, decides which phase it's in | reach the store or outside |
| The host, `src-tauri/src/evolution.rs` | checks the whole change against its own rules, works out the access, saves it | see whether the page's tests were honest |
| The person | approves one exact change, or doesn't | |

## Phases

`requested → investigating → planning → building → testing → previewing → awaiting → applying → completed`, with `clarifying` for a question and `cancelled`, `rejected`, `failed` and `stale` as the other ends. `lifecycle.ts` lists every move that's allowed; anything else throws. What the screen shows is work that finished, not the model's account of it. The model's own reasoning is never shown.

Each time you ask, answer or send a change back, it gets at most 4 failed tries, 12 model requests, 200,000 tokens and 5 minutes of work. When it runs out it says what was still wrong.

## Reuse before making

A change is one of: new settings, new connections, a component that exists, existing blocks put together, or a new component. Drafting something whose inputs and outputs match an existing component is sent back once, naming it. Searching is by words in titles, descriptions and ports, so an oddly described component can be missed.

## What a new component goes through

1. The same validation as any package. It can't use Matter's own names, overwrite a version, or ask for access as code.
2. Its own tests, in the sandbox.
3. The same tests against a hollow copy. One that still passes proves nothing and is sent back.
4. Awkward input on each port. Saying no in its own words is fine; falling over isn't.
5. For a new version, the old version's tests.

These catch careless code. They don't prove it correct: the model writes most of the tests, and the review says so.

## Trying it

The changed app runs in a session whose outside world is a list of recorded answers. It can't load a page, open a file, write to a list or use a model. The blocks that weren't part of the change are compared with how they behaved before. The sample-data preview on the review page works the same way.

## Saving

The host runs the whole change in one SQLite transaction: kinds of record, packages, version, access, new lists, history row. Checking is the same code, rolled back.

- **Access comes from the host.** It opens the new app up and reads each block's contract. The page has no field for it.
- **The seal** covers the change, the version it was made for, what it installs and what it asks for. Saving needs the seal from the review. If anything moved, nothing is saved.
- **New access** is asked for in the system dialog. Saying no saves nothing, and the change can still be approved later.
- **Versions never change.** A new version of a component leaves the old one, and the other apps using it, alone.

Not promised: port schemas are matched in the page, and test results are kept as the page reported them. Neither can add access.

## Undo

"Undo just this" takes one change back and keeps the later ones. Where a later change touched the same thing, it stops and names it. It's a new version, so it can be undone too. Records are never touched, and lists the change added stay. To go back to a whole earlier version, use Restore.

An evolution doesn't change the shape of records you already have. That has its own screen, backup and approval.

## Model providers

Anthropic, or any server with OpenAI's chat completions. Matter's own request and reply types sit in between (`inference.rs`); `compatible.rs` is the second side.

- A server address must be `https`, or plain `http` on this computer. A new one is approved in a system dialog before a key is stored for it or sent to it.
- A key belongs to one address. Changing the address needs a new key. Redirects aren't followed.
- The model must be able to call tools. If it can't, Matter says so.
- Tokens are shown when the server reports them. Money is shown only for Anthropic models whose list price Matter knows, and is an estimate. For anything else it says nothing.

Assistant, blocks that use a model, and evolution share this one connection.
