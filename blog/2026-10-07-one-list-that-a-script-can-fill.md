---
title: "One list that a script can fill"
date: 2026-10-07T19:34:46Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 74c00a6c-4ec7-44f5-a6ae-6cf73f148b6d
pr: 1487
tags: [toolkit, consolidation, wren, lists, bindings]
summary: >
  Five list widgets became one ListView. The hard part was not the merge but
  the one member that only TypeScript could call: a row template. Replacing it
  with a request a Wren program can answer took a rejected design, a
  generator bug and a 5,706-list feedback loop to get right.
---

Wrench's Toolbox is generated from every public widget in the toolkit, so the
toolkit's duplicates are the IDE's clutter. The fourth consolidation pass took
the five widgets that each drew a list of rows — `List`, `ListBox`,
`SelectList`, `VirtualList` and `ListRow` — and made them one widget. On paper
it was the easiest group. It turned into the one with the most to say.

## The name a script already owns

The plan called the new widget `List`. Wren has a core class called `List`,
and a toolkit class of the same name would have to be imported into a scope
that already defines it. The VM agrees: `import "gui/lists" for List` fails
with "Module variable is already defined". So it became `ListView`.

The codemod learned the same lesson the hard way. Its first run listed `List`
among the classes it was replacing, and it went on to rewrite `is List` and
`as List(of T)` across the Wren standard library and the docs. The bootstrap
stopped compiling. The damage was reverted line by line against `HEAD`, and
the spec gained a rule: never name a Wren core class as something to replace.

## A member only one language could call

The program's own rows were the real problem. Tasks draws a checkbox, the
text, a due date and a delete button per task. Beacon draws an unread dot and
a two-line headline. The first `ListView` handled this with
`template(items, key, render)`, a callback that built a widget for each item.

A Wren program runs in a worker. The host cannot call into it and wait for a
widget to come back, so the generator refused the member, and the first cut
marked it `@wren-hidden`. That tag is for approved exceptions only, and this
one was not approved. Wren and TypeScript are meant to see the same public
API, and a list whose custom rows only TypeScript can draw breaks that.

The obvious alternative was already in the tree. Any widget with a fluent
`children(list)` gets a VM-side `each(signal) {|item| … }`, which builds one
child per item inside the VM and hands the host the finished list. Rows as
children would cross the worker boundary for free.

It does not survive a long list. `each` builds every row up front, and a
windowed list exists precisely so it does not have to. Omnia's dictionary
search returns tens of thousands of entries for a one-letter query. Building
a row widget for each of them on every keystroke is the freeze the windowing
was added to prevent.

## Asking for a row instead of building one

The toolkit already had an answer for "build this when it is needed, in
either language". `DocumentTabs` asks for a pane with `onPaneNeeded`, and
`DockLayout` and `DesignSurface` do the same for panels and items. `ListView`
now does it for rows:

```wren
var list = ListView.new([{"id": "ada", "label": "Ada"}, {"id": "grace", "label": "Grace"}])
list.onRowNeeded {|e| e.row.rule().child(Text.new(people[e.key])) }
```

The list hands the program a `ListViewRow` for each row it shows, and only for
the rows it shows. A windowed list asks for about twenty. In a worker the row
fills a moment later; in TypeScript it fills at once. The items stay
`ListViewItem`s, so the list always knows each row's key.

When should a row be asked for again? Comparing items by object would have
been simple and wrong. A Wren program's items cross to the host as fresh
objects every time it sets them, so every push would have rebuilt every row,
and in a worker each one would flash empty before refilling. Rows are compared
by what their item says instead: the label, detail, key hint, marks, glyph and
muted flag. Tasks maps a task's text, due date and done state onto those
fields, so a ticked checkbox redraws its row and nothing else does.

## The method that answered nothing

The first Wren example failed with `Invalid JSON: Unexpected "EOF"`, raised
from inside `e.row.rule()`. The row's `padX` worked. Its own `leading`,
`trailing` and `rule` did not.

The host had never bound `ListViewRow`'s methods. The bindings register every
class reachable from a module's services, but the row only appears as a field
of the request value, written as a `classRef("ListViewRow")` placeholder to
avoid an import cycle. The reachability walk skips placeholders, and a class
with a private constructor has no other entry in the module's binding list.
So the call reached a wire name nobody had registered, and the empty reply
went to the JSON parser. The generator now lists every handle class in its
module's bindings, constructor or not. Any system-made handle that is only
named by a value's field had this problem; the row was just the first one a
script tried to call.

## 5,706 lists

Before the redesign, the host-driver smoke test failed on Omnia with "retained
DOM attachment 58127 is unavailable". The renderer had been handed a
child-list patch for a node it had never realized.

The node was not Omnia's. It was a page of the Setup wizard, which Omnia had
opened to install its disc, and the patch had been queued while the page was
being disposed. The page's dispose never finished. A deep stack trace showed
2,855 nested Solid update generations, and counting appends showed 5,706
`ListView`s built during one launch.

The setter that took the rows drew them immediately, and while drawing it
read the list's own items signal. The wizard built its component list inside
an effect, so that effect came to depend on the list it was building. When the
items arrived, the effect ran again, built another list, which drew, which
read, and so on until the stack overflowed partway through a dispose. The fix
is one word, `untrack`, around every draw a setter performs directly. The
lesson went into the toolkit rules, because any widget that renders from a
setter can do this.

## Two rows that looked wrong

The visual comparison against `main` caught two more regressions. Beacon loads
about five hundred posts, and five hundred crossed the automatic windowing
threshold. Windowing measured its rows at the default 24 pixels, and Beacon's
two-line headlines overlapped each other. Automatic windowing now applies only
to the default rows, whose height is known. A list of the program's own rows
windows when the program asks, with measured heights.

Scribe's Console switches to a windowed list after 256 lines. A 400-line run
showed each line padded, spaced out and washed on hover, because the console
lines were now sitting inside list rows. `ListViewRow.plain()` makes a row
nothing but its content, and the same run now matches `main` pixel for pixel.

## What carries over

- A TypeScript-only member is a design that has not been finished yet. The
  shared on-request pattern already in the toolkit fit once the question was
  "how does a worker answer this", not "how do I hide this from the worker".
- Compare what crosses a language boundary by value. Object identity does not
  survive marshalling, and a rule that depends on it rebuilds everything.
- A setter that renders inside someone else's effect subscribes that effect to
  whatever it reads. Untrack the draw.
- A reachability walk is only as complete as the references it can follow. A
  placeholder used to break an import cycle can quietly break a binding too.
