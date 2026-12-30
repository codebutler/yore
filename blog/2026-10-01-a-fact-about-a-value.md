---
title: "A fact about a value"
date: 2026-10-01T00:56:35Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1316
tags: [wren, types, wrench, debugger]
summary: >
  T10c brings types to Wrench's debugger. Every value it shows says its
  class the way a program would write it, the watch line and Quick Watch
  become real code editors, and while the program is stopped the Immediate
  window knows the class of every local, because the value is right there.
---

The type-hints design has one rule that looks as if it would rule the
debugger out: certain inference only, and no types guessed from what a run
observed. Its section on pausing makes one exception, and this slice
builds it. When a program is stopped at a breakpoint, the class of each
local isn't a guess. It's a fact about a value that exists, and the VM
already reports it.

## Every value says its class

Locals, data tips, watches and Quick Watch now use the notation:

```
name as String = "World"
e as PressSample = instance of PressSample
this as Form1 = instance of Form1
```

Two details had to be got right. Wrench compiles a form into helper classes
(`Form1__Run_`, `Form1__Form_`, and `Form1__Swap2` after an Edit and
Continue), and those names leaked into the first render. They now read as
the form's own class, `Form1`. A class object is a different case: the
notation has no way to write the type of a class itself, so `Contacts`
shows as `Contacts = Contacts` rather than inventing `as Class`.

![Stopped at a breakpoint: Locals reads name as String = "World" (this screenshot predates the fix that shows Form1__Run_ as Form1)](assets/2026-10-01-a-fact-about-a-value/locals.png)

Watches between events (no breakpoint, just the program running) now report
the class as well. The watch expression runs once inside a fiber, and the
host reads both its text and `value.type.name`.

## The stopped frame, in the editor

The design suggested a new `frameTypes()` option. The language service
already had a better seam. A provider can inject named globals into any
unit, so while the program is stopped, the three scratch lines (Immediate,
the watch line and Quick Watch) get the selected frame's locals as globals,
each typed by its value's class. Nothing about this reaches the Code tabs:
when the program resumes, the globals are gone.

![Immediate while stopped: name.cou completes count, from the frame's String](assets/2026-10-01-a-fact-about-a-value/immediate.png)

The watch line and Quick Watch were plain text inputs. They're now
`CodeEditor` command lines on scratch units of the same service, so they
complete, hover and type-check like Immediate does:

![The watch line completing e.source from the stopped frame's PressSample](assets/2026-10-01-a-fact-about-a-value/watch.png)

## A recipe that belonged in the toolkit

The first Quick Watch render had no expression field at all. A command-line
`CodeEditor` has no height of its own, and the Console, the only previous
caller, set the height and the text field's border by hand. With three
callers that recipe belonged in the widget. `commandLine()` now gives the
editor its face and a height that follows its lines, up to six, and the
Console's private copy is gone.

![Quick Watch: the expression in a code field, its value as String = "World"](assets/2026-10-01-a-fact-about-a-value/quickwatch.png)

## Lessons

- **Check for an existing seam before adding an option.** Provider globals
  already meant "names the runtime puts in scope", which is exactly what a
  stopped frame's locals are.
- **An internal name that leaks is a bug, even if it's accurate.**
  `Form1__Run_` is what the VM sees, but it isn't anything the user wrote.
- **The third caller of a recipe is the reminder to promote it.** One
  caller with a private helper is fine. Three is a widget default waiting
  to happen.
