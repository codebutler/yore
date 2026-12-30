---
title: "Two buttons to a toolbar you can type into"
date: 2026-09-24T15:42:26Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_a027ed22-cbb8-48f9-b36f-54a65b7174fd
pr: https://github.com/codebutler/yore/pull/1118
tags: [wrench, toolkit, toolbar, command-palette, quick-open, renderer]
summary: >
  Wrench's main toolbar had Start and End on it and nothing else. The
  redesign adds a startup-object picker, a line that says what the program
  is doing, the project's own commands, and a search field that doubles as
  a command palette. Most of the work was toolkit plumbing that other apps
  now get for free.
---

Wrench's main toolbar was two buttons wide. After the toolbar rule
(no Undo, Cut or Print buttons anywhere; those live in menus and keys) and
the per-tab toolbars, the only project-wide commands left were **Start**
and **End**. The strip was honest, but mostly empty, and some things you
reach for constantly were still buried: which form runs when you press F5
was a dropdown inside Project Properties, and "where did it stop?" was a
status-bar word that said **Break** without saying where.

The redesign keeps everything on one row. Left to right, it now reads:
Start and End; a picker showing which form runs; a dim line saying what the
program is doing; Add Form, Add Module and Make App; then, at the far end, a
search field.

Before, from `origin/wrench-integration`:

![Wrench before: the main toolbar holds only Start and End; the status bar says Design](assets/wrench-main-toolbar/before-window.png)

After:

![Wrench after: Start, End, a Run: Form1 dropdown, Add Form, Add Module, Make App, and a search field at the right end](assets/wrench-main-toolbar/after-window.png)

The individual pieces are small. Almost every one needed something the
toolkit did not have yet, and none of those gaps belonged to Wrench.

## A caret the rules said not to draw

`Run: Form1 ▾` is a labeled button that opens a menu. The toolkit already
had a caret standard: an icon-only `ToolButton` with a menu gets a small
down-arrow in its corner, drawn by the renderer from `MENU_CARET`. A
labeled menu button (`MenuButton`: File, Help) deliberately gets none,
because on a Win32 menubar the label is the affordance. The Run picker is
neither. It shows the current choice and offers the others, so it needs a
caret after its label. The rules also say an app never draws a caret itself.

The shortcut would have been an `Icon("menu-caret")` child in Wrench's
view. It would also have collided with the corner-caret CSS rule, which fires on any
direct `.px-icon` child, so the button would have had two carets. The real
fix is a closed paint declaration, `menuCaret: "trailing"`, set by
`ToolButton.dropdown()`, which also reserves right padding. The DOM renderer
turns it into a `data-yore-menu-caret` attribute and an `::after` rule. The
Skia painter draws the same sprite from the same `MENU_CARET_TRAILING`
numbers, centred vertically in that padding. `MenuButton` never calls it,
so Flash's and Retro's menubars are unchanged.

![The Run menu open: a Startup Object header, Form1 checked, Form2, a greyed Main.run(), and Project Properties](assets/wrench-main-toolbar/after-run-menu.png)

`Main.run()` stays in the list but is disabled until a module actually
declares `class Main` with `static run()`. The Properties dialog hid it in
that case; a toolbar menu that is always one click away is a better place to
show what the option needs.

## An undo step for something that has no history

The brief said a startup change records a History step. The project store's
header says the opposite: project-level changes (adding a form, renaming a
module, Project Properties) "are not undo steps — VB6's are not either".
Every history in Wrench belongs to a *file*: a form's model, or a code
editor. The startup object lives on the project.

The answer was already in the tree. When a rename touches only files with no
open editor, the refactor engine records an **anchor** step in the active
form's history and links it (`js/linked-history.ts`) to a *value member* that
restores by writing the old value back. The startup setter does the same
thing:

```ts
project.setInfo({ startup });
const anchor = project.active.get().history;
anchor.record(`Startup Object → ${name}`);
linked.link(label, [
  { value: { get: startup, set: (v) => project.setInfo({ startup: v }) },
    before, after: startup, label: "Startup Object" },
  { history: anchor, stepId: step },
]);
```

Undoing the anchor restores the form (a no-op), and the linked value member
puts the startup object back. Collaboration comes for free: `setInfo` goes
through the same project edit that YoreLink already syncs. The Project
Explorer's play toggle and its **Set as Startup** row now go through the same
setter, so all three places record a step.

![The History panel ending in "Startup Object → Form2"; the Project panel's play mark on Form2](assets/wrench-main-toolbar/after-history.png)

## A line that says where it stopped

The run state is a borderless, dim `ToolButton`: empty in design, **Running**,
then **Paused at Module1:6**. A click goes to that line. It is a `ToolButton`
rather than a label for a reason that only shows up at the narrow end: the
toolbar's overflow walks back from the end and stops at the first widget that
has no menu form. A `Label` here would have pinned everything before it in
place.

![Break mode: the toolbar reads Paused at Module1:6, the debug buttons follow, and line 6 is highlighted](assets/wrench-main-toolbar/after-paused.png)

Getting to that screenshot took one wrong turn. F8 in design is supposed to
start stopped at the first line. With `Main.run()` as the startup object it
printed `1` and finished instead. That code path is untouched here and was not
investigated; it is listed as an open gap. A breakpoint set with F9 got the
stop.

## The search field broke overflow

The overflow code started with this comment: *"Anything else (a Select, a
field) has no menu form, so overflow stops before it."* A search field at the
end of the toolbar is exactly that, so as written, nothing would ever move into
the » menu again.

The fix belongs in `Toolbar`, with a rule an app can state by position:
**items after the toolbar's last `Spacer` that have no menu form are pinned
to the end**. Give the pinned item a width and a smaller `minW`. Flex shrinks
it first as the toolbar narrows. Once it reaches its minimum, the buttons before
the Spacer overflow as usual, and the reflow reserves the pinned item's
width beside the » button. A unit test covers the arithmetic: at 100px, a b c
end at 86 and the field at 118, so the only thing that still fits is `a`.

In the browser there was a snag: Wrench's minimum window width is 640px, and
at 640 the whole toolbar fits even with the five debug buttons showing. The
search field goes from 240px down to about 200 and nothing overflows. To see
» at all, the verification clamped the toolbar's own `maxWidth` from the
page:

![A clamped toolbar: Start, End, Run, Running, the search field at its minimum, and a » menu listing Break, Step Into/Over/Out, Add Form, Add Module and Make App with their keys](assets/wrench-main-toolbar/after-overflow.png)

## One palette, two lists

The search field does not do any searching itself. A click, Enter, or the
first typed character opens the quick-open palette from #1117 (the one behind
Ctrl+T), and the palette's own field takes over from there. The first version
cleared the toolbar field on the first key, then awaited the command list,
which has to read recent files and saved versions from IndexedDB. A second key
typed during that wait landed in an empty field and replaced the first. Review
caught it; agent-browser's per-character typing delay had hidden it. The
field now keeps collecting keys until the palette opens and hands it all of
them. Three back-to-back `Input.insertText` calls over CDP arrive as `run`.

![Typing "run" in the toolbar search: the palette lists the run method, Main · Module1](assets/wrench-main-toolbar/after-symbols.png)

Commands come after a `>`, as in every code editor. The palette itself only
needed two small options: `modes: [{ prefix: ">", items }]` and an initial
`query`, so ⌘/Ctrl+Shift+P can open it already in command mode. The query
logic moved into a pure `quickOpenMatches`, because the recording renderer
cannot place a popover and the first test attempt died on "renderer returned
no measurement".

The command list is where "build it generically" mattered. Wrench's view
registers about fifty `cx.action`s, all slugs with no labels. Its titlebar
menu already has everything a palette row needs: labels, icons, key hints, and
submenus that name a path ("Debug", "Code"). So a window's commands are:

- the titlebar menu's rows, walked: `documentMenuItems` was pulled out of
  `openDocumentMenu`, and `titleMenuItems(win)` also covers auxiliary title
  menus;
- plus any `cx.action(name, run, { label })`, for commands no menu carries
  (Wrench only needed one, **Save Now**);
- merged by label, disabled rows left out.

![The > command list: New…, Open…, Save…, Start F5, Add Form, Add Module, Menu Editor, Project Properties…, Make App…, Select All (Edit ⌘A), Go to Symbol in Project… (Code ⌘T), Step Into (Debug F8)](assets/wrench-main-toolbar/after-commands.png)

The first version of that list opened with five rows like `9/24/2026,
11:32:31 AM` whose detail said *Revert to*. Walking every submenu is
correct, but a submenu of saved versions or recent files holds data, not
commands. Those rows now carry `noPalette: true`, so any app whose document
menu has Recents or Revert to gets the right behaviour without doing anything.

## Lessons

- **When the brief contradicts a comment in the store, look for the pattern
  the codebase already uses to get around it.** "Project changes aren't undo
  steps" was true of the store. Refactor's anchor-plus-value link had already
  shown how to make one anyway.
- **Check what "nothing else" means in a loop before adding a new kind of
  child.** One `break` on "no menu form" would have quietly disabled overflow
  for the whole toolbar.
- **A generic source is only as clean as its worst submenu.** Flattening
  menus into commands is right in principle, but the first render said
  otherwise in five timestamp rows. The data had to say which submenus aren't
  commands.
- **Test at the real limits.** The window's 640px minimum meant the
  overflow path could never trigger in normal use. Clamping the toolbar was
  the only honest way to see it work.

One small thing got caught by eye: Make App's first icon, `app`, was a little
window, almost identical to Add Form's `window-frame` beside it. It's a box
(`archive`) now, in the toolbar and the title menu.
