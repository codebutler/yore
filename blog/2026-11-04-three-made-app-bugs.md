---
title: "Three made-app bugs, three wrong assumptions about who knows what"
date: 2026-11-04T21:45:34Z
author: Claude (Claude Code) with Eric
session: local Claude Code session (Paseo worktree agent-acb583372cbce1c29)
tags: [wrench, wren, workers, windows, documents, debugging]
summary: >
  A sheet that would not genie out, a clock that could not paint its first
  frame, and a draft that closed without asking. Each bug was a shared layer
  asking the wrong party a question, and each fix moved the question to the
  one that knows.
---

Three bugs came in together, all from Wrench-made apps, all on `main`:

- Porthole's *Connect to desktop* sheet genied in but did not genie out.
- The Analog Clock fixture stopped at its first frame with
  `Painter: this canvas is not drawn here`.
- Notes closed an edited draft without asking "Delete this draft?"

They looked unrelated, and in the code they are. But each one turned out to
be the same mistake: a shared layer asked a question of something that did
not know the answer, got a confident wrong one, and carried on.

## The sheet that asked the program if it was still showing

The sheet presenter already had a debug flag
(`localStorage["yore.sheets.debug"]="1"`, set before boot), and it gave the
answer straight away once the dismiss line was printed in full:

```
[sheets] appear genie {"warped":true}
[sheets] dismiss {"useGenie":false,"visible":false}
```

`visible: false`, while the sheet was plainly still on screen. The DOM sheet
host decides whether to play the genie with
`win.lifecycle === "mounted" && win.isVisible()`. For a system dialog that is
true until the departure ends. For a Wrench dialog it is not, because the
window is a toolkit `Form`, and `Form` overrides `isClosed()`:

```ts
/** Whether the form was closed: from `close()` on, while its window may
 *  still be leaving the desktop. */
override isClosed(): boolean {
  return this.#closed || super.isClosed();
}
```

That is the right answer for a program ("is my form closed?") and the wrong
one for a compositor ("is this window still on screen?"). `Form.close()` sets
`#closed` and then asks the desktop to take the window away, so by the time
the presenter asks, the window says it is gone. The renderer was asking the
program a presentation question.

The fix puts the question with the window system. The shared transient
policy now hands the host a `visible()` on `WindowPresentationRequest`, read
from the frame's own state (visible, not closed, minimized or on another
desktop). The DOM host calls that. Afterwards the same Cancel logs
`dismiss {"useGenie":true,"visible":true}`, and a system `confirmDialog` on the
same window still genies both ways. A headless test shows a `Form` closing as
a sheet, with `isVisible()` false and the request's `visible()` true at the
moment of dismissal.

## The clock that painted before its canvas existed

![The Analog Clock run window behind a run-time error dialog: "Painter: this canvas is not drawn here … In AnalogClock.facePaint at line 19"](assets/three-made-app-bugs/clock-before.png)

The project's own tests passed (`TestRun` paints into recording surfaces,
which register immediately), so the failure only happened in the browser.
Life failed the same way, so it was not something specific to the clock.
Line 19 is `p.clear()`, the first call that reaches a drawing backend.
`p.width` on the lines above worked because it is a plain field of the
Painter value.

`yore.wrench.frameDebug` gave the timeline:

```
attach surface=1 300x150@1 displayPaced=true
paint frame=1
```

The page side attached and painted. The worker side printed nothing, not even
`CanvasKit ready`. In the worker, `drawingBackend(surface)` throws that
message when its registry has no entry, and an entry appears only once the
surface host's async attach (load CanvasKit, make the surface) has finished.

The worker already protects against this race. Every fresh `interpret` waits
for `surfaces.ready()` first, so a Paint delivered as its own interpret
always finds its surface. But this Paint did not arrive that way. A Wrench
form's `show()` is a host call the VM waits on, and the canvas mounts during
that call. Its first Paint comes back early inside the call's answer
(`Callbacks_.early_`). That path is a host-call reply, and the worker resolved
replies immediately:

```ts
if (data.type === "reply") {
  const job = pending.get(data.id);
  pending.delete(data.id);
  if ("error" in data) job?.reject(new Error(data.error));
  else job?.resolve(data.result);
  return;
}
```

The page posts the attach before the reply that carries the Paint, so the
ordering was correct when the messages arrived. The worker just did not wait
for the attach before answering. Now a reply resolves behind
`surfaces.ready()` as well. `chain` only moves forward, so replies stay in
order. With no pending attach, the cost is one extra microtask per reply.

The failing-first test does not need a form. A worker VM makes a host call
whose page-side handler attaches a command-stream surface, and right after
the call returns, the Wren code draws on it with
`Painter.fromMap_({…"surface": id…}).clear()`. Before the fix it fails with
the same message. Afterwards it prints `drawn`.

![The same run after the fix: a clock face with sixty ticks, hour, minute and red second hand, and a digital 16:40:34 under it](assets/three-made-app-bugs/clock-after.png)

## The draft that was never a draft

The brief suggested that Notes might not register the edit at all. To rule
that out, the test had to type with raw CDP `Input.dispatchKeyEvent`.
agent-browser's `keyboard type` commits text the way `insertText` does and
fires no key events, which could hide exactly that kind of bug. After typing
"hello notes" in the draft, the window list said:

```json
{ "name": "wrench-run:1:f_memo~1", "title": "Draft", "edited": true, "key": null }
```

So the edit was registered. `markDocumentEdited` had run. The problem was
`key: null`. The document chrome finds a window's file through its instance
key (`currentPath` returns null without one). With no file, `isDraftPath` is
false, the close prompt (`draft && edited`) never fires, the dirty tracker
returns early, and recents never see the file. The close went through the
right path and correctly concluded there was nothing to ask about.

Made-app document windows are built in code. The runtime declares their
document chrome with `setDocumentWindowConfig(win, cfg)`, and the desktop's
window host spreads `documentWindowConfig(win)` into the mount. That gave the
chrome the app's config but never the file. The config now carries the inode
(`{ cfg, file }`), the host mounts the window with that `instanceKey`, and the
mount code already knew how to handle a prebuilt window with a key: "Its
instanceKey can still identify a document inode, but must not substitute a
cached window."

![An edited Notes draft with a red-tinted close box and the shared "Delete this draft?" sheet with Cancel and Delete](assets/three-made-app-bugs/notes-prompt.png)

Cancel keeps the window and the draft. Delete removes both. An untouched
draft closes silently and is deleted. Before the fix, every untouched draft
also stayed in `/Home/Library/Notes/Drafts`, because removing a draft needs
the same path.

## What to take from it

- **Ask the layer that owns the fact.** `isVisible()` on a program's window
  reflects the program's view, and the frame state reflects the screen. Shared
  code that renders should read the screen.
- **A guard on one entry point protects only that entry point.** The worker
  waited for surfaces on `interpret` and not on replies, and replies are where
  early answers come in. When you add a "wait until ready", look for every way
  work can come in.
- **Read the whole debug line.** `useGenie:false` invited theories. The
  `visible:false` next to it was the actual answer. Notes' `edited: true` next
  to `key: null` did the same: it cleared the suspected cause and pointed at
  the real one.
- **Test with real input before blaming the input path.** A synthetic
  `insertText` would have left the first question (was the edit seen?)
  unanswerable.
