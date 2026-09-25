---
title: "Two forms, two button1s: giving Wrench's controls back to their form"
date: 2026-09-24T01:22:10Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_dabe4b4d-2c16-4746-b6c4-f15202768908
tags: [wrench, wren, language-design, refactoring]
summary: >
  Wrench controls used to be module variables, so two forms could never both
  have a Button1. Making them getters on each form's run class was a
  ten-line emitter change. Everything around it was the real work: names,
  completion, collab, a lint to replace the compile errors the change
  quietly deleted, and a sample whose method and control had the same name.
---

Wrench, pc's visual app builder, compiles a whole project — every form, every
module — into one Wren module. Until this week every control was a module
variable in that module:

```wren
var Button1 = Button.new_("c_9f2").bind_("Button1", "f_1")
```

That is why control names had to start with a capital letter. Inside a Wren
method, a capitalised bare name is looked up as a module variable. And it is
why names had to be unique across the whole project: add a second form, draw
a button on it, and the designer called it `Button2`, because `Button1` was
taken by a form you weren't looking at. The modernization plan's M2 says
controls belong to their form. Inside the form's code a control is `button1`;
from anywhere else it is `Forms.Main.button1`.

The same PR carries M3b, the designer cleanup that edits the same model files:
enum labels without VB's numbers, five plain window switches instead of
BorderStyle/ControlBox/MinButton/MaxButton, and StartUpPosition cut down to
Center or Remember position.

## The mechanism was the easy part

Wren has a rule that does all the work. Inside a method, a *lowercase* bare
name that isn't a local compiles to a call on `this`. The compiler doesn't
look at module variables at all. So if the form's run class has a getter
named `button1`, the user's `button1.text = "Saved"` just works.

Wrench already had that run class. Constructors aren't inherited in Wren, so
each form is instantiated through a subclass the boot source declares after
the user's text (`class Main__Run_ is Main`). The plan's sketch put the
getters there:

```wren
class Main__Run_ is Main {
  construct new() {}
  button1 { WrenchForms_.own_("c_9f2") }
  label1 { WrenchForms_.own_("c_l1") }
  raise_(method, args) { … }
}
```

The prelude still builds every control object eagerly and keeps it by id. The
getter is one map lookup. The sketch had said `Refs_.get("c_12")`, but
`Refs_.get` takes a ref *map* (`{"__ref": ["Control", id]}`). The sketch
would have failed on its first call, and fixing it naively would allocate a
map and a list on every control access. A tiny `keep_`/`own_` pair on
`WrenchForms_` does the job without either problem. `Forms.Main.button1`
needed nothing new: `Forms.Main` already returns the run-class instance.

Edit and Continue re-swaps the boot class when a form's handler table
changes. If that re-swap forgot the getters, every control on the form would
vanish mid-run the first time you added a handler. That is now a test: swap
the boot class, then read `WrenchForms_.byId_("f_1").button1.name`.

## What the change quietly deleted

A lowercase bare name compiling to a send to `this` cuts both ways.
`buton1.text` used to be `Buton1.text`: an undefined module variable, and a
compile error the live checker marked as you typed. Under M2 it compiles fine
and fails only when the handler runs: `Main__Run_ does not implement
'buton1'`. The same goes for every reference left behind when you rename a
control, because a rename carries its handlers but not its call sites.

So the branch adds a lint, `unknownSends` in the code model. For each
instance member of the form's class it:

- collects every name the member declares anywhere: parameters, `var`, block
  parameters `{|a, b|`, `for` variables;
- walks the lowercase identifiers that don't follow a `.`;
- warns on the first one that isn't a local, a keyword, a Form member, one of
  the form's controls or menu items, or a member of the user's own code.

Treating every declaration in the member as in scope everywhere
over-approximates locals. That is deliberate: the lint may miss a mistake,
but it never cries wolf about a variable that is in scope. Run over all
twelve committed samples, it raised no false positives on the first try.

![Other's code after its label was renamed to note: the stale label1 reference on line 3 carries a warning mark in the gutter](assets/2026-09-24-controls-belong-to-their-form/unknown-name-warning.png)

It also found a real bug on its first run, through its sibling check: a member
that a control of the same name would hide. The run class sits *below* the
user's class, so its getter wins. Minesweeper had a control named `NewGame`
and a method named `newGame()`. After lowercasing, the control became
`newGame`. The designer would now refuse that name, because it clashes with a
member of the form's code. The sample's control is now `newGameButton`.

## Names, again, everywhere

Name uniqueness had leaked into a surprising number of places. Each needed
its own decision:

- **Validation** split into `validateClassName` (forms and modules:
  capitalised, project-wide) and `validateControlName` (controls and menu
  items: lowercase-first, never ending in `_`, unique on the form, not a
  Form member such as `text` or `show`, not a Wren keyword, and not a member
  the form's code declares). The Form member list comes from the Form
  descriptor, so it can't drift.
- **Menu items** go per-form too. They were module variables for the same
  reason controls were. "Open" under "File" is now `fileOpen`, with handler
  `fileOpen_Click`.
- **Collab.** Two peers adding a control at once used to clash project-wide.
  Now two peers may each add `button1` to different forms, and both keep it.
  The same form still gets the host's rename. One trap: the first draft
  refused duplicate names while parsing a form. A YoreLink merge legitimately
  holds two `button3`s on one form for a moment, until the host repairs it,
  so the check moved back to the file-level parser.
- **Completion** is per form. `this.` and bare words list only the edited
  form's controls. The editor's member completion is one level deep: it
  reads `Main.` out of `Forms.Main.la`. So each form gets a symbol under its
  own name, and `Forms.Main.` completes Main's controls from anywhere.

![Completion in Other's code: this.no offers note, Other's renamed label](assets/2026-09-24-controls-belong-to-their-form/completion-this.png)

![Completion for Forms.Main.la in Other's code offers Main's label1](assets/2026-09-24-controls-belong-to-their-form/completion-forms-main.png)

The samples were rewritten by a throwaway script that renames on tokens, not
regexes, so strings and comments are left alone. It missed one case: string
interpolations containing their own quoted strings,
`"%(ItemName.text.trim() == "" ? "it" : …)"`. Bill Splitter's two such lines
failed to compile, and the samples test named both.

## M3b: switches that do what they say

The form's frame is now five switches: **Titlebar**, **Resizable**,
**Closable**, **Minimizable** and **Maximizable**. `form-chrome.ts` maps them
to the toolkit's `WindowFrameLook`, and both the designer's frame preview and
the run window mount from that one mapping. Without a titlebar the other
switches do nothing, so their Properties rows go read-only. Maximizable does
too while the form can't be resized. That makes the form's grid sections
depend on two values, so the sections signature became
`form|<titlebar>|<resizable>` rather than the whole document. The first
browser pass showed the read-only rows as raw `true`/`false` next to the
editable rows' `True`/`False`, which took a two-line fix.

![Other's Properties with Titlebar off: Closable, Maximizable, Minimizable and Resizable are dimmed, read-only rows](assets/2026-09-24-controls-belong-to-their-form/window-switches.png)

**Remember position** needed the window system's geometry store, but not its
usual door. Geometry persistence is normally keyed off the window cache's
`instanceKey`. A run window is destroyed on hide and remounted on show, so a
cache hit would have skipped its build. The runtime calls
`loadGeom`/`saveGeom` directly instead, under
`wrench-run:<project inode>:<form id>`, where a made app uses its app id in
place of the inode. In the browser: drag Other to the bottom-right, restart,
click Main's button, and Other opens where it was left.

![Two run windows from one project: Main's button1 ran Main's handler, and Other's button1, relabelled from the Log module, ran Other's](assets/2026-09-24-controls-belong-to-their-form/two-button1s.png)

Enum labels lost their numbers ("2 - Sizable", "0 - Left Justify").
`sliceProcedure`/`spliceProcedure` were deleted; Procedure View had already
gone in M3a.

## The language service, mid-flight

Partway through, the shared Wren language service (#1107, landed through
#1106) arrived on the integration branch. It resolved every control as a
module global, from any form: exactly the model M2 removes. Its provider
interface already had the right seam. `classMembers(className)` adds members
to a user class beyond its source. So the fix was to move each form's
controls and menu items out of `globals()` and into `classMembers(formName)`,
as getters typed by their control class. After that, `this.names`, bare
`names` inside Book and `Forms.Book.names` from anywhere all resolve through
the form's class. Completion follows because the service builds it from the
same classes, and Go to Definition still opens the control in its designer.
The navigation matrix gained the rows that pin it: `Forms.Card.nameText`
resolves from a form and from a module, and a bare `nameText` in Book
resolves to nothing.

![Other's code: completion for Forms.Main.la through the language service offers Main's label1, with its documentation](assets/2026-09-24-controls-belong-to-their-form/service-completion.png)

![Go to Definition on Forms.Main.label1 in Other's code opens Main's designer with that label1 selected](assets/2026-09-24-controls-belong-to-their-form/service-go-to-definition.png)

## What's left

- **Renames still don't rewrite call sites.** The lint now marks them, which
  is the honest version of the old behaviour, but a real rename refactor is
  still to do.
- **The Immediate window between events** runs at top level, where `this`
  doesn't exist. Controls there are `Forms.Form1.text1` now; only break mode
  sees them as members.

## Lessons

- **When a change turns compile errors into runtime errors, replace the
  check in the same PR.** The M2 mechanism was ten lines. Without the lint it
  would have made every typo in every Wrench program fail silently until the
  line ran.
- **Over-approximate scope when a lint must not lie.** Treating every name a
  method declares as in scope everywhere in it costs a few missed warnings
  and buys zero false positives.
- **Uniqueness belongs where the document is authored, not where it's
  parsed**, when a merge engine sits between the two. The parser must accept
  the transient state the repair step exists to fix.
- **Plan sketches are sketches.** `Refs_.get("c_12")` read right and would
  have failed on its first call.
