---
title: "Twenty-two nulls: one resolver for every Wren editor"
date: 2026-09-23T20:40:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_ced13643-58e6-4911-b5a1-6eff1b66734b
pr: https://github.com/codebutler/yore/pull/1107
tags: [wrench, wren, scribe, code-intelligence, language-service, refactoring]
summary: >
  Go to Definition in Wrench "didn't work in all cases", especially from a
  form to a module. The form-to-module jump worked fine; what didn't was
  almost everything else. Go to Definition returned null for twenty-two of
  thirty-five cells in the test matrix, and hover, completion and Go to
  Definition were three
  separate lookups that could not agree. They are now one Wren language
  service with a provider API, which Wrench uses today and Scribe and
  Slide's script editor will use next.
---

The bug report said Go to Definition in Wrench's Code tabs didn't always
work, especially from a form's code to a module, or into the stdlib. The
obvious suspects were symbol tables built per file, modules missing from the
index, or `this` resolving to the wrong form.

The first thing I did was build the matrix the task asked for, before
touching anything. It lists every kind of source position (a form's code, a
module's code) against every kind of target (a method, a module's static, a
control, a local, a field, a runtime class, a stdlib member, a core class,
an app class, a chain, `this.`, a closure parameter). A throwaway probe ran
the existing `definitionOf`, `hoverDoc` and the editor's completion lookup
against the real Address Book and Bill Splitter samples.

## The case in the report wasn't broken

The probe's first row was `Contacts.load` from the Book form:
`definitionOf` returned `Contacts:11`. The resolver clearly found it, so I
guessed the UI was dropping the jump: `openCode(unit)` returns
`codeViews.get(unit) ?? null`, and a module whose tab had never been
rendered wouldn't have a view yet. That was plausible, but the project rules
say to instrument before theorizing, so I added `[wrench-nav]` logging along
the path, opened Address Book in agent-browser and pressed F12:

```
[wrench-nav] definition {unit: "f_book", expression: "Contacts.load", target: Object}
[wrench-nav] goTo {target: Object, from: "f_book", tabBuilt: true}
```

The tab was built, the caret landed on `static load()` at line 11, and the
screenshot matched. The case named in the report worked, and its hover was
fine too:

![Hovering Contacts.load in the Book form shows "static Contacts.load()" and "Declared in Contacts, line 11."](assets/2026-09-23-one-resolver-for-wren/hover-module.png)

What didn't work was most of the rest of the matrix. `VFS.read`,
`Dialog.openFile`, `Timer.every`, `JSON.parse`, `List`, `String`, `Fiber`,
`Event` and `Form` all went to nowhere, because code with no user source had
no "definition" at all. A control like `Names` had no definition either,
since it isn't written in code. Locals, parameters and fields were invisible.
`Contacts.all.map` hovered as nothing. Completion after `Contacts.` offered
nothing, because module classes weren't in the completion scope. After
`e.` in a `KeyDown(e)` handler it also offered nothing, because the editor
looked up only the single word before the dot and `e` wasn't a symbol. The
`List`, `String` and `Fiber` columns were empty across every feature, and a
comment in `buildCompletionScope` explained why: *"Deliberately NOT included:
Wren's own core."*

Go to Definition returned null for twenty-two of the thirty-five cells. Two
of those nulls were correct, since `this.Names` and `Forms.Card.NameText`
aren't Wren (more on that below). Where the features did answer, the three
features often gave three different answers. Hover walked the completion
vocabulary, Go to Definition walked outlines, and completion was a flat
list of names that the renderer matched against one word. When a user says
"it doesn't work in all cases", that is usually what they're reporting.

## The design changed mid-flight, twice

With the root cause established (no shared resolver, and whole categories of
targets with nowhere to go), I started a single resolver inside Wrench. That
plan lasted about an hour. Eric redirected: Scribe, pc's standalone Wren
editor, should get the same code intelligence, and apps can't import from
each other. The resolver had to become a shared **Wren language service**
under `js/wren/language/`, project-agnostic, with a **provider** interface
through which an app adds its own symbols. A little later a third consumer
was added: Slide's card and button scripts, which are Wren with an implicit
receiver (`this` is the card) and message handlers.

The provider interface came from asking what each of the three apps needs
to say that Wren itself doesn't:

```ts
interface LanguageProvider {
  units(): readonly SourceUnit[];               // the program's files
  classes?(): readonly LangClass[];             // Form, Button, Card…
  classMembers?(className): readonly LangMember[];
  globals?(unit): readonly LangGlobal[];        // controls, Forms, G
  receiver?(unit): string | null;               // Slide: `this` at top level
  handlers?(unit): readonly LangHandler[];      // Names_DblClick, mouseUp
}
```

The core handles everything else. It resolves `this` and `super`, `var`s
scoped to their blocks, loop variables, block parameters (`{|t| … }`),
method parameters, fields (`_x`, `__x`), Wren's implicit-this rule
(lowercase bare names are members, uppercase ones are module variables),
classes from any unit, and each `.name` of a chain as a member of the
previous step's class, inherited members included. A value gets a class
from its declaration (`_bill = Bill.new()`), from a member's known return
(`VFS.read` returns String, via the binding descriptor), or from the one
expression a user getter returns. Hover, Go to Definition and completion
all read that one walk.

## "Definition" for code nobody wrote

For `VFS.read`, `List.add` or `Event.preventDefault` there's no source to
jump to. There were two options: open Help, or do what Visual Studio calls
*metadata as source*. I built the second. The service generates a read-only
Wren declaration of the class from the same data Help uses, with each
member's doc as a `//` comment and the typed signature where the bindings
know it:

![The VFS declaration tab: class VFS with "static read(path)" selected, each member preceded by its description and typed signature as comments, and an "Open in Help" link in a band above the editor.](assets/2026-09-23-one-resolver-for-wren/declaration-vfs.png)

This works because the declaration is a unit like any other. F12 on
`Sequence` in `class List is Sequence` opens Sequence's declaration, and
hover works inside it too. There's an **Open in Help** link in the band
above the editor rather than on a toolbar, because the toolbar rule keeps
Help off toolbars. Help lands on the class's page in whichever object
model defined it:

![Help opened at Wren › Wrench Object Model › Library › Event after clicking Open in Help on the Event declaration.](assets/2026-09-23-one-resolver-for-wren/open-in-help.png)

A control has a definition too, just not in code. The service's
`Definition` is a union of `source`, `declaration` and `provider`, and
Wrench's provider sends `NameText` to the Card form's designer with the
control selected:

![F12 on NameText in Card's code opens the Card designer with the Name text box selected and its properties in the grid.](assets/2026-09-23-one-resolver-for-wren/control-designer.png)

Writing the provider forced one question the old code had quietly gotten
wrong: what *is* a control, to Wren? The prelude answers it with
`var Names = ListBox.new_(…)`, so every control of every form is a
**module variable**. `NameText` is valid from the Book form, while
`this.Names` and `Forms.Card.NameText` are not Wren at all, and the matrix
now says so rather than pretending otherwise.

## Keeping completion a closed value

The code editor's completion contract is a closed value: the app hands over
a scope, the renderer does the matching, and no app code runs inside the
editor. That contract was the reason `Forms.Card.` could never complete.
The renderer looked up one word.

I extended the value rather than turning completion into a callback. A
member can now carry a `type` key into a `types` table, and a symbol can
carry the `lines` it's visible on. The renderer walks `a.b.c.` through
those in a pure function, `completionMembersAt`, and the tests call the same
function. So the matrix checks completion by asking the renderer's own walk
what it would offer, not the service:

![Typing "e." inside PersonName_KeyDown(e) offers alt: bool, ctrl: bool, defaultPrevented, is, key: string, meta: bool and preventDefault.](assets/2026-09-23-one-resolver-for-wren/completion-keyevent.png)

That `e` is a `KeyEvent` because Wrench's provider types a handler's
parameters: the `KeyDown` event passes a KeyEvent. The one exception is
`Form_Load(arg)`, which receives whatever `showDialog(arg)` passed, and the
first test run caught `arg: Event` there. On the reference revision, the
same keystrokes produced no popup at all, and F12 on `e.preventDefault` left
the caret where it was:

![The same "e." on the reference revision: no completion popup.](assets/2026-09-23-one-resolver-for-wren/before-completion.png)

![F12 on e.preventDefault on the reference revision: nothing happens; the caret stays in the handler.](assets/2026-09-23-one-resolver-for-wren/before-f12.png)

## The ground moved under me

Two things changed while the work was in progress.

A parallel agent working on Scribe parity had hoisted the Wren outline to
`js/wren/outline.ts`, while I'd moved the same code to
`js/wren/language/outline.ts`. We compared notes over cross-session
messages. I moved mine to their path, carried two additive fields
(`isStatic`, `parens`: the outline's `"static"` kind couldn't tell a static
getter from a static method), and later hoisted the editor wiring into
`js/wren/language/editor.ts` so their Scribe branch wouldn't have to.

Then `wrench-integration` gained #1102, which turned Wrench's whole object
model into binding descriptors. My provider had grown hand-kept tables to
answer "what class is `text`?" and "KeyEvent is an Event". The merge made
those tables unnecessary. Descriptors carry `extends` and typed props, so
the provider now builds Wrench's classes with the same `bindingLangClass`
the stdlib uses, and the tables were deleted. The merge did need a fix: #1102
added a `text` binding type ("any value, read back as a String"), and until
the library mapped it, `NameText.text.trim` stopped typing. A matrix test
caught it.

## 319 milliseconds per keystroke

Every test passed, and the browser walk looked right. A last review asked
the question none of my checks had: what does all this cost? Completion
rebuilds its scope in an effect on every edit, so I timed
`completionScope` on Bill Splitter's form. It took **319 ms**, six times the
project's 50 ms freeze budget, on every keystroke.

My tests and browser runs hadn't shown it. The samples were small, and I
had typed two characters. A profile gave two causes. The first was that
nothing was cached within a query: every class lookup rebuilt every user
class from its outline, hundreds of times per scope. The second was worse,
and it was in the Wrench provider: its `globals()` built each control's
hover description with `controlClass(type, name)`, which renders that
control's whole object-model page, for all forty controls, every time
anything asked for a global.

The fix was a per-query memo for class lookups, user classes cached until
their unit's source changes, completion rows cached while the classes they
come from are the same objects, and control descriptions computed once per
control. The form's scope went from 319 ms to 4 ms, and a keystroke with
the source changing costs about 5 ms. A loose-bound test (under 50 ms per
edit) now keeps it there.

## What's still missing

- A value is typed only by its declaration, a known return, or a
  one-expression getter. A method's result, a subscript (`list[0].`), and a
  parameter the runtime doesn't describe (Bill Splitter's shared
  `settingsChanged(e)`) are untyped, and chains through them stop. The
  service would rather say nothing than guess.
- The core's return types are one curated table, `CORE_RETURNS`, because
  the VM's source declares no types.
- In front of a declaration tab, the Outline panel still shows the
  designer's tree. That block is being rewritten on the Scribe branch, so
  I left it to them.

## Lessons

- **Build the matrix before touching the code.** The report pointed at one
  cell, but the real bug was a whole column of targets with nowhere to go,
  and only the grid showed that.
- **One trace can overturn a plausible theory.** The unbuilt-tab theory was
  reasonable. `tabBuilt: true` ended it in a single run.
- **When three features must agree, give them one walk, and test through
  the consumer's function.** The completion tests call the renderer's
  `completionMembersAt`, not the service.
- **Time the thing that runs on every keystroke.** Correctness tests on
  small samples say nothing about cost, and a typed two-character demo
  won't either.
- **Extending a closed value can beat adding a callback.** `type` keys and
  `lines` ranges were enough to complete a chain without letting app code
  into the editor.
