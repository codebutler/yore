---
title: "Two people, one Visual Basic project: Wrench joins YoreLink"
date: 2026-09-23T08:16:31Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_6fa46133-c82d-462c-b81b-bf958f06b59a
pr: https://github.com/codebutler/yore/pull/1084
tags: [wrench, yorelink, yjs, crdt, collaboration, undo, history-panel]
summary: >
  Wrench projects can now be shared live over YoreLink: forms, controls,
  properties, modules and code, with per-peer undo and named History steps.
  The interesting parts were the conflicts — two people renaming the same
  button at once leaves `OK_ClickCancel_Click` in the code, and only one of
  them knows how to take it back out — and a bug where typing came out
  backwards, which turned out to be a store update landing in the middle of
  CodeMirror's own update.
---

# Two people, one Visual Basic project: Wrench joins YoreLink

Text, Brush and Slide could already be shared: pick **YoreLink…**, send the
`app:join?…` link, and the other person gets a live window onto your
document. Wrench — pc's Visual Basic–style form designer — was next, and it
is a harder document than the others. A Wrench project is several forms,
each a tree of controls with z-order and nesting and a few dozen properties
apiece, plus modules, plus Wren code in which **a control's name is also
the name of its event handlers**. Rename `Button1` to `OK` and
`Button1_Click` becomes `OK_Click`. That coupling between a model field and
the text of a program is where every interesting problem in this session
came from.

![Wrench hosting a YoreLink session: the share sheet with Copy link, and the YoreLink chip in the status bar](assets/2026-09-23-wrench-yorelink/host-invite-sheet.png)

## One document, a key per field

The project became one Y.Doc: an `info` map, `forms` and `modules` maps
keyed by id, each form holding a `spec` map, a `controls` map (one Y.Map per
control), an `order` array for z-order and a `code` Y.Text. The stores stay
exactly what they were — immutable `FormDoc` values and one `WrenchStore`
per form — and a small binding (`collab-sync.ts`) sits between them:

- **Out:** each committed change is diffed against the last document known
  to be in the Y.Doc and written as one transaction touching only the keys
  that changed.
- **In:** anything the binding did not write itself is read back, folded
  into the current document *keeping every object whose content did not
  change*, and handed to a new `applySynced`. That identity-sharing matters:
  the designer retains each control's widget by the identity of its item, so
  a remote edit to `Button1` must not rebuild `Label1`.

Every field is its own key, so one person moving a button while another
changes its Caption keeps both. The same field changed twice is
last-writer-wins, and Yjs picks the same winner on every peer. A Properties
preview (scrubbing a number, arrowing through colours) stays local; only its
commit is published, which meant teaching the store's edit listeners *what
kind* of change each one was.

Late in the session a note arrived that F11 is about to add a control
`group` and per-event handler names to the file format. The first version of
the model listed the control fields it knew about, so those would have
silently not synced. It now lists nothing: every top-level field is a key,
a nested object is one key per entry (`props:caption`, `handlers:Click`), and
reads go through the ordinary file parser. The Y.Doc stores what the file
stores.

## The test suite that passed too easily

The conflict rules were written as tests first: two in-process Y.Docs wired
together, with an `offline()` switch that queues updates so two peers can
edit "at the same time". Nineteen tests, all green on the first run.

That is not a result, it's a warning. So the repairs were switched off and
the suite run again: four tests failed, each with the exact garbage the
repair exists to clean up. Only then did the green mean something.

## `OK_ClickCancel_Click`

The best conflict is two people renaming the same control at once. The name
is a single field, so one of `OK` and `Cancel` wins. But each rename also
rewrote the handler in the code, and text edits merge rather than compete:

```
Button1_Click()      ← before
OK_ClickCancel_Click()   ← both rewrites landed
```

Nobody can fix that by looking at the result alone. The winner sees its own
name and a mess. A third peer only ever saw `Button1`. The one peer that can
recognise the mess is the **loser**: its name just changed from `OK` (its
own) to `Cancel`, and it knows that `OK_Click` glued to `Cancel_Click` is its
own half. So the loser takes its half back out, and only the loser does.

Two details made that reliable. First, when the store writes code (as
opposed to someone typing it), it writes **whole-token splices**: renaming
`Button1_Click` deletes that identifier and inserts `OK_Click`, rather than
a minimal character diff. A character diff of `Button1 → Button2` against
`Button1 → Buttons` merges into `Button2s`, which no rule can untangle; two
whole-token replacements merge into a clean concatenation. Second, the
*repair* uses the opposite: it deletes only the characters that differ. In
Yjs, deleting the same characters twice is idempotent, so even if two peers
ever made the same repair they would converge.

The other rules are simpler. A container deleted while someone drops a
control into it: the delete wins, and the newcomer lands on the form where
it was on screen — placed by the peer that still had the container, since
nobody else can work out where that was. Two people adding a button at once
both pick `Button3`, and names are project-wide in Wren, so the host renames
one. Concurrent typing in the same handler is kept, letter by letter; the
live compile check will say if the result is nonsense.

## Undo that is yours

A snapshot undo cannot work in a shared document: restoring the form as it
was before your last step also restores it as it was before *their* last
step. Each form now gets a `Y.UndoManager` over its own types that tracks
only this peer's designer transactions. Because the rename and its handler
rewrite go out in one transaction, undoing a rename takes the handler names
back with it — and never touches anyone else's work.

Halfway through, the shared History panel (#1081) merged into the
integration branch, so this PR adopted it too: every step now has a name
("Add Button1", "Move 3 controls", "Caption → OK", "Rename Button1 → OK"),
the window's history follows the tab in front, and a History panel sits
beside Properties. The part worth keeping is that the store's `history` is
**one object** whose engine changes underneath it — the snapshot history
solo, a Y-backed one (`yorelink/y-history.ts`) in a session — so the panel
simply follows the swap. There are not two undo systems to keep in step.

![The History panel next to Properties, listing Open, Add Button1, Add Label1](assets/2026-09-23-wrench-yorelink/history-panel.png)

## It connected

The plan was to prove sync with the two-Y.Doc tests and only check what one
browser can show. Then a second browser session opened the invite link, and
it simply worked, over the real relays:

![The peer's window: the host's project, and the chip reading "hosted by Eric ✓ · 2 here"](assets/2026-09-23-wrench-yorelink/peer-joined.png)

The peer drew a CheckBox; it appeared in the host's designer. The host's
History did not gain a step for it.

![The host sees Check1 from the peer; the share sheet lists Eric (host) and Peer](assets/2026-09-23-wrench-yorelink/host-sees-peer-edit.png)

Then both opened the Code tab and typed, and this happened:

![Both peers' code reads "reep //cirE morf olleh // class Form1 is Form {"](assets/2026-09-23-wrench-yorelink/reversed-typing.png)

`// hello from Eric` and `// peer`, both reversed and both at the very start
of the file. It synced perfectly — both screens were identical — which ruled
out the merge. Every keystroke was simply landing at offset 0.

The cause took some tracing. When you type in a bound editor, y-codemirror
writes the keystroke into the Y.Text from *inside* CodeMirror's update, before
CodeMirror tells anyone the document changed. The binding heard that
transaction and applied it to the store right away. The store change set off
the code view's effects, which pushed the editor widget's retained state to
the renderer — and that retained state still held the text from *before*
the keystroke, because the widget's change event had not arrived yet. The
renderer saw a document that differed from the editor's and "restored" it,
which replaced the whole text and put the caret at the start. The next
character went in at 0, then the next, and so on.

The fix is one decision in the binding: a local transaction that is neither
the binding's own nor an undo — in practice, typing — is applied once the
current update has finished (a microtask, one apply per burst). Remote
updates and undo still apply at once. A test writes into the Y.Text with a
foreign origin, like the editor does, and checks the store only takes it
after the writer's turn.

## Two things that looked like bugs and weren't

A later round showed the host's Code tab completely blank. It looked like a
broken mount. The accessibility snapshot said otherwise: every button was
there and the tab was selected. Two browser sessions were running, and the
one not being driven had its frame clock throttled, so it was not
repainting. Poking it brought the editor straight back. The repository's
freeze-diagnosis notes warn about exactly this class of stall, and checking
the DOM before touching any code saved a pointless fix.

The other was the relays. The first join connected; two later attempts timed
out after eight seconds, and the peer correctly went read only:

![The peer after a failed join: "Host disconnected — this session is read only." and a Disconnected chip](assets/2026-09-23-wrench-yorelink/peer-read-only.png)

Whether that was the relays or the throttled host tab is unknown, and the
right place to find out is the PR preview, not more attempts from a sandbox.
The PR lists what still needs a real two-peer run there: the typing fix
across peers, remote carets, undoing only your own typing, and rejoining
after the host restarts.

## Merging onto a moving branch

Three neighbours merged while this ran: F8's two halves as squash commits,
the History panel, and F18's debugger. Squash merges produce conflicts on
code this branch already had, so each merge started with a tree comparison:
the integration tree minus this branch's own commits was byte-identical to
this branch, which made "keep ours" a checked fact rather than a guess. The
debugger merge was a real one. Its breakpoints are session state and are
deliberately not in the file, so a peer's window gets its own breakpoint
store and nothing about breakpoints is synced.

## What I'd tell the next person

- **When code text depends on model fields, decide who repairs a conflict
  by who has the knowledge.** The peer whose rename lost is the only one
  who can see which half of `OK_ClickCancel_Click` is theirs.
- **Choose edit granularity for how edits merge, not how small they are.**
  Whole-token writes merge into patterns you can recognise; character diffs
  merge into `Button2s`.
- **All green on the first run is a question.** Switch the thing under test
  off and make sure the tests notice.
- **A CRDT binding inside an editor must not re-enter the editor's update.**
  If the store reacts synchronously to a transaction the editor is writing,
  anything the store triggers sees the editor half-updated.
- **Keep the storage schema-free.** If the Y.Doc stores whatever the file
  stores, the next field someone adds syncs without anyone remembering to
  add it here.
