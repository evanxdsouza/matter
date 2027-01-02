# Building an app in v0.2

## Starting one

The home screen offers three ways.

- **Start blank** makes an empty app and opens it in Edit, ready to add the first block.
- **Start from an application** goes to the ready-made apps. Choosing one shows its blocks, what it will ask you to allow, and whether it needs the web or an AI key, before anything is made.
- **Build from components** is a list you fill in the order things happen. Each choice connects to what came before when there's one clear way to do it. When there are several, it shows them and waits.

"Keep track of…" is still there for lists, and the workshop is one link away for making a block.

The first screen starts without a key. Connecting one is optional and folded away.

## Edit

Edit replaces the old Change page. It shows the app itself, with handles.

| To | Do |
|---|---|
| Add | Press + where it should go, or search on the right. What fits is listed first, with why |
| Move | Drag the handle, use the arrow keys on it, or choose a place on the right |
| Size | Drag the edge of a side, or use the arrow keys on it |
| Set up, rename, copy, replace, remove | Select the block |
| See what it's connected to, and change it | Select the block, then Connections |
| Try it | **Try it** runs the draft. It reads your data, and never saves, sends or opens anything |
| Go back | Undo and Redo (⌘Z, ⇧⌘Z), or Discard |

Nothing changes in the running app until **Save**. Saving lists any new access first, then goes through the same validation, system prompt and revision every other change does. Discard goes back to the saved version.

Replacing a block keeps the connections that still fit, and says how many didn't.

## One draft

Edit and Compose are two views of one draft: the saved graph plus the steps since. Going between them, or to another app and back, loses nothing. There is no second format. What's done while a save is running stays in the draft. If the app moves to another version under a draft, such as by a restore, the draft stays with the version it was made on until the person puts it on the new one or throws it away. Drafts are kept on this Mac and are there again after Matter quits; Undo still works on them, Redo doesn't. One that can't be read is left alone, and the app opens without it and says so.

## What connects itself

A new block is connected only when exactly one connection is clearly right: the types match, and no other port would do as well. A block that could merely make do is never connected by itself. Problem messages and reset buttons never count. It works from the ports' contracts alone, with no AI.

## ⌘K

Opens from any page except the workshop's bench. It lists what can be done from where you are: make or open an app, add a block, edit, compose, history, catalogue, AI key, export a component, and each block's own notes. Arrow keys move, Return runs, Escape closes and gives the focus back.

## AI key

- **Whose key** is always shown: one you pasted, the Anthropic sign-in already on this Mac, or a server that needs none.
- **Saved** and **tested** are different things, and the page says which you have.
- **Test connection** sends one very short request when you press it. It says so first, since your provider may bill it. It can be stopped.
- What went wrong is said plainly: the key was refused, the model isn't known, the address can't be reached. The provider's own reply is never shown, because it could repeat the key.

**Changed in 0.2:** Matter used to pick up a developer sign-in (`ANTHROPIC_API_KEY`, or an `ant auth login` profile) by itself. Now it says it found one and waits. If you relied on that, open **AI key** and choose **The Anthropic sign-in already on this Mac** once.

## Layout

The four regions are the same. Sides can be sized and everything can be reordered. At the smallest window the sides narrow rather than running off the edge. Folding and tabs inside a component come from the component's own view ([COMPONENTS.md](COMPONENTS.md#drawing-a-component)).
