---
title: "Wrench prints a page"
date: 2026-09-23T03:37:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_799a9d2b-73cf-48c4-b073-03709226e3bf
tags: [wrench, printing, toolkit, wren]
summary: >
  F13 gives Wrench VB6's printing: Print… for the form image and the code,
  Print Setup…, Me.printForm() and a Printer object. The toolkit's print
  capability was already built; the work was printing things that never
  appear on screen, plus one line on page 1 that had been in every printout.
---

Visual Basic 6 could print three ways. File ▸ Print sent a picture of the
form and its code to the printer. `PrintForm` printed a running form. The
`Printer` object let a program build a report line by line and send it with
`Printer.EndDoc`. Wrench, the VB-style designer that runs Wren on Yore, had
none of them. F13 adds all three.

The main part was already done. Roadmap I15 gave every toolkit widget a
`print()`. It does not capture anything. It marks the chain of ancestors from
the widget up to `<body>`, and an `@media print` sheet hides everything off
that chain, so the live widget paginates where it stands. Tasks and Page
already used it. That made `Me.printForm()` look like a one-liner: call
`print()` on the run window's form.

## The form that printed as nothing

It wasn't a one-liner. The print sheet releases the printed widget's height
(`height: auto !important`) so a tall list can flow onto page two. Wrench's
running form is a fixed-size box with every control *absolutely* positioned
inside it. With its fixed height released, it has no in-flow content, so its
height drops to zero. The controls still overflow visibly, but the form's own
background and its place in the page are gone.

The fix is small. The run view now puts a plain wrapper round the form, and
`printForm` prints the wrapper. The wrapper's height comes from its content,
and that content is the form at its real size. The live form keeps its
geometry because only the wrapper is released.

## Printing what isn't on screen

The other two jobs print things that never appear on screen. A code listing
is not a widget anywhere in the IDE: the Code tab is CodeMirror and shows only
a slice of the code. A `Printer` document exists only as data until
`endDoc()`. Both need a place in the live tree that paints nothing but still
prints.

The first idea was a `hidden()` box. The print sheet un-clamps every ancestor
of the target with `display: block !important`, which should win over hidden.
But the toolkit also registers `[hidden] { display: none !important; }`. Both
rules are `!important` with the same specificity, so inside a shadow root the
winner depends on stylesheet order. That was too fragile to build on.

The replacement uses only rules the print sheet already has.
`PrintHost` is a new toolkit widget: a 0×0, clipped, inert box. On screen it
is invisible and unfocusable, and screen readers skip it. When its content prints, the host
is an ancestor of the target, so the sheet un-clamps it like any other
ancestor (static, auto-sized, overflow visible), and the content flows at
page width:

```ts
printHost.printContent(printJob(doc, what, projectName), {
  title: project,
  orientation: "landscape",
  margin: "narrow",
});
```

The widget keeps the last content until the next print. This matters for the
`yore.print.hold` debugging flag, which leaves a print applied so a PDF export
can show it. If the content were disposed straight away, a held print would
show a blank page.

The second toolkit addition is `Widget.pageBreakBefore()`, a closed layout
hint realized as `break-before: page`. It works only on a child in block flow,
so every printed page and section is a plain block box. Only the form image's
own row is a flex container, so the window frame shrinks to fit the form
instead of stretching across the page.

## One print job, four pages

Print… offers Form Image, Code and Form As Text as checkboxes, and sends them
as *one* job, each section on a new page. Two `window.print()` calls in a row
would open two browser print dialogs. The form image is rebuilt from the
model with the designer's own `WindowFramePreview` frame and design-mode
controls. It does not capture the designer, which would have printed grid
dots and selection handles. The code section prints the code as typed,
including edits that have not reached the model yet.

![Print… with every section ticked: the form image, the code in a wrapping monospace font, and Form As Text flowing onto a fourth page](assets/wrench-prints-a-page/print-dialog-pages.png)

## The line at the bottom of page 1

The first PDF export looked right except for a thin blue rule across the foot
of page 1, and nowhere else. Its colour matched the desktop's accent, so it
came from the live UI.

Guessing wasn't needed. With the print still held, a script walked every
element on the printed path and listed any with generated content:

```
DIV.yore-window-body.yore-print-path::after pos=absolute b=0px h=1px bg=rgba(120, 180, 255, 0.55)
```

The window body draws its bottom rule as an absolutely positioned `::after`.
The print sheet made the body `position: static`, so the rule was placed
against the page instead of the window. It sat at the bottom of the first
page, as it has in every Tasks and Page printout since I15. The mask hides the
path's *siblings*; pseudo-elements are not siblings. One rule in the shared
sheet now drops `::before` and `::after` on the path. It is a separate commit
with its own test, and it fixes those two apps as well.

## The Printer object

`Printer` is a static Wren class in the generated prelude. It is a reserved
name, listed in the Object Browser and offered by completion. Every member
goes through one `wrench.printer` host call. The document is a closed value:
pages of lines, each line carrying the font it was printed in (the same five
Font keys F3's Font row stores). A pure reducer in `print-model.ts` updates
it, the same one the bun tests run on the real Wren VM. `endDoc()` hands the
finished document to the run view. The view renders one block per page with
the controls' own font mapping, puts it in the run window's `PrintHost`, and
prints it.

![The Print Demo sample's Printer document: a large bold title and a numbered list on page 1, and the list in a monospace italic heading on page 2, landscape](assets/wrench-prints-a-page/printer-document.png)

Some behaviour differs from VB6. `print` is always exactly one line, with no
`;` or `,` column tricks, and there are no `CurrentX`/`CurrentY` or drawing
methods. VB6 sent an unfinished document when the program ended. Here the run
window that would print it is closing, so the document is dropped and Output
says so. A `newPage()` directly before `endDoc()` does not print a blank
sheet.

`Me.printForm()` prints the running form as it is at that moment. In the
test run, the item typed after the program started ("Tea") is in the
printout:

![Me.printForm(): the running form's client area on a landscape page, with the item typed at run time](assets/wrench-prints-a-page/print-form.png)

## Lessons

- **Check what a printed root does to its own layout.** The print sheet
  releases the target's height, so a box whose children are all absolutely
  positioned collapses. Print a wrapper round a fixed-size canvas-like box.
- **Don't rely on stylesheet order between two `!important` rules.** When a
  rule you depend on ties with another, find an approach that avoids the tie.
  `PrintHost` uses only rules the print sheet already applies to ancestors.
- **Look at generated content on the path.** A pseudo-element is part of its
  ancestor, so masking siblings never hides it. With the hold flag on, a
  short walk over `getComputedStyle(el, "::after")` found the stray line.
- **Print into PDFs and read them.** Every result above came from
  `yore.print.hold`, an agent-browser PDF export and `pdftoppm`. No print
  dialog ever opened, and the smoke test now sets the same flag.
