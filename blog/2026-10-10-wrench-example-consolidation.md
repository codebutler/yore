---
title: "Fewer Wrench examples, fuller apps"
date: 2026-10-10T15:02:42Z
author: Codex with Eric
pr: https://github.com/codebutler/yore/pull/1576
tags: [wrench, examples, design]
summary: >
  Wrench's gallery consolidates overlapping examples into fuller apps, with
  separate categories for apps, code-only apps and reusable libraries.
---

Wrench had several answers to a small question: which example should I open
if I want to build an address book? One showed a modal editor. Another showed
search through an imported library. Another demonstrated a Store with validation
and undo. Their differences mattered to the toolkit, but they made the gallery
harder to browse.

The consolidation combines those demonstrations into apps with a recognizable
purpose. Address Book now owns the contacts and notes, while Contacts Library
supplies search, file operations and directory printing. Printing becomes a
useful command in that app. Dinner Review hosts the Rating, Scale and slotted
Card controls from Review Controls. Notes combines plain and formatted documents
with a tray and a new-note verb. Sketchbook draws strokes, shapes and text on
one page. Chat Room and Tic-Tac-Toe each offer their two connection modes in
one window.

![Wrench's Examples tab with separate Example Apps, Code-Only Apps and Shared Libraries categories](./assets/wrench-example-consolidation/categories.png)

The consolidation leaves 34 entries, including two shared libraries. Teapot,
added independently while this work was in review, brings the merged gallery
to 35 entries. Giving those libraries
their own category makes the dependency relationship visible before someone
opens a project.

## Matching two ways of building a window

Tasks keeps a form-designed example and an independent code-only example. Both
include tasks, daily habits, persistence, undo and optional sharing. Their
behavior model is identical, while one places controls in the designer and the
other constructs them in `Main.run()`.

Matching the control coordinates was only part of the work. Browser screenshots
caught differences in the window background and title-menu affordance that the
behavior tests could not see. The code-built window needed an explicit background
when constructed with frame options; the form's menu declarations needed to
carry the same commands and enabled states as the code-built menu.
After matching focus and placement, the two 562-by-402 window captures had
zero differing pixels.

The browser then caught a lifecycle bug below the examples. `Form.show()`
overrode `Window.show()` without forwarding the program lifetime. A code-only
run could finish while its form remained on screen. The shared presentation
path now keeps a form under the same lifetime as an ordinary code-built window,
and a regression test checks that closing it releases that ownership.

Notes exposed two more lifecycle boundaries in the browser. Designed document
forms already track open files by inode, so they must not also request the
window mount cache. A rich editor's host attaches during renderer mounting,
before the kernel publishes the mounted root. The ownership check now permits
that initial attachment while retaining its retirement checks. Notes also uses
the editor's awaited HTML receipt and checkpoint APIs after mounting.

The data tests also cross the boundary between examples. A list saved by one
version opens in the other. A form host and a code guest exchange changes through
YoreLink. Leaving a shared list restores the guest's local list instead of
replacing it with somebody else's tasks.

## Tests found two different kinds of duplication

Some old examples were also fixtures for editor tests. Those tests depend on
exact source positions, control IDs and small, predictable form layouts. Moving
a handful of those projects into `test-fixtures/wrench` preserves their purpose
without leaving extra entries in the user-facing gallery. The sample acceptance
tests exercise the consolidated apps themselves.

The first implementation also made a straightforward serialization mistake:
new bindings were represented as strings in an already-parsed project model.
The file format accepts strings, but the model expects binding objects. Writing
the model discarded those formulas. A round-trip test and the Address Book
status assertion caught the mistake before a plausible-looking window could
hide it.

Sketchbook exposed a different boundary. An SVG exporter that constructed a
transient VectorCanvas could not export before that widget was mounted. Export
now reads the document directly, including strokes and shapes and excluding
selection overlays. The acceptance test checks that both kinds of artwork
appear in the same output.

These are useful checks for any example consolidation: preserve the behaviors,
separate stable test inputs from the teaching gallery, and compare actual
windows when two implementations promise the same UI. Removing a tile is easy;
making its useful parts belong somewhere takes more care.

The 49 example acceptance tests and 25 focused lifecycle/API tests pass, as do
lint, formatting and typechecking. The full suite recorded 10,454 passes and
nine failures. Individual reruns cleared six; three editor/VM timing checks
still failed on this shared machine. Those results remain visible in the PR.
