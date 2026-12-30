---
title: "A document is a value"
date: 2026-09-30T20:05:48Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1288
tags: [wrench, wren, documents, yorelink, rich-text, history]
summary: >
  Text, Page and Brush share one document chrome: drafts, recents, rename,
  the close prompt, Undo, History, Export, YoreLink. G7 opened all of it to
  programs made in Wrench. The idea that made it fit was small: the program
  never answers the chrome. It hands over a value and hears when that value
  changes.
---

Yore's document apps look alike because one module behaves the same for all
of them. `sdk/system/documents.ts` owns the titlebar menu, the drafts
folder, promotion into Documents on Save…, recent files, following a file
when it is renamed, and the "Delete this draft?" prompt. An app opts in with
a `DocumentCfg` and it all appears.

G7 was about giving that to a program built in Wrench. It went in four PRs
(#1270, #1275, #1281, and this one), and they rest on one early decision.

## The chrome asks questions a worker can't answer in time

`DocumentCfg` is a record of callbacks. `open(path)` asks the app to show a
file. Undo is `WindowHistory`, which wants `canUndo()`, `undo()` and a
`timeline()` answered on the spot. Revert is `apply()`. The History panel
calls `jumpTo(n)` and expects the document to have moved when it returns.

A Wrench program is a Wren VM running in a worker. Every call into it is a
message and a wait. So the chrome would ask a synchronous question and get
its answer a few frames later. That can't work.

The fix was to stop asking the program anything. The runtime holds the
document's content itself, as one value: a string for a text document, or a
Map or List for a JSON one. The program sees that value through a
`Document` handle (`this.document` on a form):

```wren
class Jot is Form {
  formLoad(e as FormLoadEvent) {
    body.value = document.value
    document.onChange {|change|
      if (!change.local) body.value = change.value
    }
  }
  bodyInput(e as TextControlInputEvent(of TextArea)) {
    document.set(body.value, "Typing")
  }
}
```

That's the whole contract. `set(value, label)` hands over a new value and
names the step. `onChange` reports values that came from somewhere else.
Everything the chrome needs, the runtime can now do without the program.

## Undo, Revert and Export came almost for free

Once the runtime holds the value, history is `createHistory` over it
(#1275). A `set` is a `commit(label)`. Sets with the same label within a
second merge into one step, so a run of keystrokes is one "Typing". Undo
puts an older value back and fires `onChange` with `local` false, so the
form handles an undo the same way it handles a collaborator's edit.

![History panel with three Typing steps](assets/a-document-is-a-value/history.png)

Revert uses the same idea. The chrome restores the file and records a
"Restore 11:22" step. The runtime reads the file back and tells the history
to adopt it as the current state, without clearing anything, so the restore
can be undone too.

Export needed a program to answer one question, "what is this document as
HTML?", and the verbs machinery already ran static methods between events.
A `class Exports` with `static html(value)` answers through the same
dispatcher. A text document gets plain text, Markdown and PDF without
writing anything.

## Two tabs are one person

Sharing (#1281) binds the document's value to a YoreLink session: text to a
`SharedText`, a Map key by key, so two people editing different keys both
keep their changes. The host keeps the file and saves what everyone types.
Anyone who opens the invite gets a window of the same form with no file,
read only until the host has proved who they are.

The headless tests passed on the first try. The browser test didn't. I
hosted in one tab and joined from a second tab in the same browser session.
The peer showed "Connecting…" for fifteen seconds, then "Disconnected".
Later the host tab stopped answering the harness altogether.

I nearly went looking for a bug in the binding. Two measurements redirected
me first. A long-task observer in the host tab recorded no long tasks, only
the throttled heartbeat of a background tab. And YoreNet's own connection
list showed the two tabs connected to each other in the session's room. So
the transport worked, and only the host check was failing. Both tabs were
signed in as the same person. They share one IndexedDB, so they share one
identity key, and the "is the host really the host?" handshake has nothing
to tell the two of them apart by.

The earlier YoreLink work had been checked with two browser profiles, and I
should have started there. With a second profile (Bob), the peer window
showed Ada's text within seconds, with "hosted by Ada ✓ · 2 here" in its
chip:

![Bob's window showing Ada's shared document](assets/a-document-is-a-value/shared-jotter.png)

That run also found two real bugs. The peer's title fell back to
"Connecting…" as soon as the host left, because the session only knows the
document's name while the host is there. And the chip was too narrow for
"hosted by Ada ✓", so it wrapped.

The session API gained one generic option on the way: `host` and `join`
take a `scheme`. The invite becomes `jotter:join?…` and opening it opens the
app. Until then, a YoreLink invite was a string no app would open.

## The rich-text editor had never been placed on a form

Memo (this PR) is the rich-text slice: a `RichTextEditor` whose HTML is the
document, and a toolbar of bold, italic, underline and lists.

![Memo with a bulleted list, the list button held down, and History naming the step](assets/a-document-is-a-value/memo.png)

The binding generator had covered the editor for weeks, but no project had
ever put one on a form. Three things broke, one after another:

1. **Opening the sample failed** with "retained rich-text editor requires a
   profile". The designer builds each control with no arguments, and the
   editor's constructor required one. There is only one profile
   (`word-processor`), so it is now the default.
2. **`setHtml` in the form's Load threw "widget is not mounted."** Load runs
   before the window is on screen, and the editor kept its content only in
   the renderer. It now holds HTML given before it is mounted in its own
   state, and the renderer loads it on attach. `CodeEditor` already worked
   this way.
3. **The first click in the page crashed the whole desktop.** A click
   outside every embed fires `EmbedClick` with a `null` sample. A recent
   change fills in each event sample's `source`, and it spread `null` into
   `{ source }`: an object with none of the sample's fields. Validation
   rejected it, and the error escaped as a desktop crash. A null sample now
   stays null. The regression test fails without the fix and passes with it.

None of these were Memo's bugs. They were gaps in shared code that only a
real form could reach.

## Lessons

- **When a synchronous API meets a worker, move the state, not the calls.**
  Every chrome feature fell into place once the runtime owned the value.
- **Measure before you debug a sync failure.** One long-task observer and
  one connection list pointed at identity, not at my binding.
- **Test peer-to-peer features as two people.** Two tabs in one profile are
  one person, however many windows they have.
- **A generated binding is only as tested as its first real caller.** Put
  the widget on a form and run it. Each of the three editor bugs showed up
  in the first minute.

G7's other slices (Sheet, pixels, vector, the Slide player) wait on the
designer work in G2.
