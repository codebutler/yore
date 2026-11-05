---
title: "Documents leave the runtime: a Wren program gets the same document chrome as Text"
date: 2026-11-05T00:48:36Z
author: "Claude (Claude Code) with Eric"
session: unknown # a local Claude Code session (0733c3a0-1f9f-4b7f-9eba-40b0be9c52ff); no claude.ai URL
tags: [wren, wrench, documents, bindings, runtime]
summary: >
  A made Wrench app's documents (drafts, Save…, recents, the close prompt,
  Undo, Revert, Export ▸, YoreLink…) lived in 400 lines of the Wrench
  runtime. Step 9 of the thin-runtime plan moved them into a public
  `lib/documents` service any program can declare. The plan said
  `sdk/system/documents.ts`; the tier ladder said otherwise.
---

A Wrench app with a document form behaves like Text or Page: one window per
file, drafts under `/Home/Library/<label>/Drafts`, "Delete this draft?" on
close, Save… to promote it, the file followed when Filer renames it, Undo and
History over the document's value, Revert to ▸, Export ▸, and YoreLink… to
share it live. None of that was Wren code. It was about 400 lines inside
`sdk/wren/runtime/runtime.ts` plus a 518-line `document-runtime.ts`, wired
together with a host-minted run id (`f_memo~d3`) that the next copy of the
document form had to claim before any of its own code ran.

The thin-runtime plan (R8) wanted all of it behind a public, program-facing
service with a Wren face, so the runtime would stop carrying document logic
and a plain Wren script could be a document app too.

## The ladder decided where it lives

The brief named `sdk/system/documents.ts` as the home. That is where the
desktop's document chrome already lives, and it is what Text, Page and Sheet
call. The first real check was the tier ladder:

```text
sdk/std → sdk/platform → sdk/gui → sdk/system → sdk/net, sdk/lib → sdk/wren → apps → shell
```

The per-file object needs `lib/history` for its Undo and `net/yorelink` for
sharing. `sdk/system` may import neither, and the gate's ledger is
delete-only, so that home would have failed typecheck. `sdk/lib` was the
legal home, and by the ladder's own definition the better one: "objects a
program creates and disposes". A document kind lives exactly as long as the
program that declared it.

The second check was the generator. `system/documents.ts` exports a
`DocumentCfg` whose `open`, `beforeClose` and `exporter.build` are
synchronous callbacks. Those can't cross into a worker VM, and that
limitation is the reason a value document exists at all. So `system/documents.ts`
stays TypeScript-only chrome, and the new public face is small:

```wren
import "lib/documents" for Documents, DocumentOpen
import "gui/toolkit" for Window, TextArea
var jots = Documents.kind({"type": "jot", "label": "Jots", "icon": "note"})
jots.onOpen {|e|
  var editor = TextArea.new()
  editor.value = e.document.value
  editor.onInput {|i| e.document.set(editor.value, "Typing") }
  Window.new({"frame": {"name": "jot"}, "document": e.document}).child(editor).show()
}
jots.start()   // the launched files, else the drafts, else a new draft
```

The kind does everything the chrome asks of an app. The program's only job is
to make a window when `onOpen` asks.

## "This window shows this document"

The hard part was the seam between the program's window and the kind. The
frame needs `document: true` and its icon when it is built, and the desktop
needs the DocumentCfg and the file's inode when it mounts the window. The
runtime had handled that with the claim: it minted a run id, stashed the open
document under it, and adopted the Form when Wren told it which id it was.

One alternative was a `kind.show(window, document)` call. It doesn't work in
Wren, because a parameter typed `Window` is caller context (the binding
supplies the caller's window) and can't be passed as an argument. The fix
that held is plain toolkit: `WindowOptions.document`. A window built with a
document takes its label and document icon from the document's host at
construction. It then calls `host.attached(window)`, and the kind installs
the cfg and inode, the history and revert, and YoreLink…, all before the
window presents. Every type involved is a gui type, so this is legal in gui
and touches no system code.

That shrank the claim to something the VM could own. `WrenchForms_.next_`
still says what the next copy of the form takes, but the copy now keeps its
claim as a field on itself. The `__claimed` list, `unclaim_`, the `~d<n>`
namespace and all of `document-copy.ts` are gone. A constructor that fails
can't leave a claim waiting for the next window, because no shared list holds
claims any more.

## Two generic gaps

Two things the kind needed weren't in the system:

- **Claimed intents.** The runtime used to swallow a document app's
  "open these files" intents and `<scheme>:join?…` invites before
  `Program.onOpen` saw them. Program intents now have claimers. A claimer
  takes what it answers, and anything it leaves keeps waiting for a later
  listener, so a cold launch's `notes:new` still reaches the program's
  `onUrl` while the invite next to it opens a peer's copy.
  `Program.openFile` became "offer an open intent", which deleted
  `ProgramSpec.openFile`.
- **Tracked asks.** Export ▸ asks the program through `Program.onExport`. If
  the kind called `ask()` directly, a failing handler block would leave the
  ask hanging, because only the runtime's ask ledger knows which block
  failed. `ProgramSpec.ask` lets an embedder route asks through its ledger.

## Proving nothing moved

A refactor this size needs a net that also passes on the old code. So the
real-runtime test (`run-documents.test.ts`) was written against the run
host's public surface: `startRun`, `deliver`, `windows()`, `win.document`. It
uses a real native file system on disk and the desktop's real window host.
It covers a new draft with its chrome, an edit that marks and saves, Undo, a
launched file over old drafts, a raise instead of a second window, recents,
rename-follow, the draft question's Cancel and Delete → Trash, a draft the
program closes being kept, Revert, and a YoreLink peer's copy with no file
chrome.

Two of those tests failed at first, on origin/main as well as on the branch,
so the bugs were in the test, not the change. Recents live in desktop
storage, which a headless run doesn't bind. And the recorded desktop never
finishes a window's close animation, so "the window is gone" never happens;
the test waits for "the draft is gone" instead. Once the net passed on both
trees it carried the refactor. Running it before cutting the runtime would
have avoided the confusion, which is the order for next time.

The browser pass ran Notes on both builds with real CDP key events: typing,
the title palette (YoreLink…, File, Edit, Window), the close box's
"Delete this draft?", Cancel, then Delete → `/Home/Trash/Draft`. The
screenshots matched pixel for pixel.

## What changed, and what didn't

`runtime.ts` went from 2532 to 2144 lines. The `wrench.*` handler count stayed
at 6, because documents never added a handler. They rode `wrench.form` and
generated source, so the honest win is the deleted region, not the count. One
behaviour changed on purpose: a file that can't be opened, a bad invite or a
failed YoreLink… now shows an alert. The kind is a system service and has no
IDE Output pane to write to.

Lessons:

- **Check the tier ladder before believing a file name in a plan.** The
  right module path came from the gate, not the brief.
- **When a seam needs "this object belongs to that one", see whether the
  constructor can carry it.** `WindowOptions.document` replaced a host-minted
  id, a claim protocol and a cleanup path.
- **Write the regression net against the old code first.** A test that fails
  on both trees is a bug in the test, and it's cheaper to find before the
  refactor than after.
