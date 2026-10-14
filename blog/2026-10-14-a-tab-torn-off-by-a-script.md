---
title: "A tab torn off by a script"
date: 2026-10-14T04:27:51Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 74c00a6c-4ec7-44f5-a6ae-6cf73f148b6d
pr: 1671
tags: [wren, toolkit, document-layout, bindings]
summary: >
  Five members of the toolkit were hidden from Wren. Removing the tags was
  easy; the interesting one was tear-off, which only TypeScript could do
  because it was an asynchronous host object. As a request event it works
  in Wren too, and the first real Wren run found the bug the unit tests
  missed: a window still opening asked for the pane in the wrong place.
---

Yore's rule for Wren is that a TypeScript app and a Wren script see the same
public API. The generator has an escape hatch, `@wren-hidden`, for "a
script cannot have this", and the rules file said none were in the tree.
That was no longer true: five had crept back. Two were on `designMode` and
`isDesignMode`, which Wrench's designer uses to make a widget inert. Three
were on `DocumentLayout`, the tab grid behind Wrench, Terminal, Surf and
Filer: `pane`, `windowHost` and `tabMenuItems`. Eric's direction was to remove
all of them, including the DocumentLayout three he had approved a week
earlier.

## Four of the five were about who owns what

`designMode` was public only because the designer is in another tier. It is
the designer's plumbing, so it became an internal accessor,
`setWidgetDesignMode(widget, on)`, and a protected hook,
`designModeChanged`. TerminalSurface overrides the hook to go inert with a
steady cursor. Nothing a program could call was lost.

`pane(tab => Widget)` duplicated `onPaneNeeded` → `paneContent(id, widget)`,
the on-request route Wren already used, so `pane` was deleted. Moving its
five callers over turned up a trap. `onPaneNeeded` asks for the visible pane
synchronously, so a handler that refers to its layout inside the layout's
own constructor chain hits the temporal dead zone:

```ts
const layout = new DocumentLayout().bindTabs(tabs)
  .onPaneNeeded((id) => layout.paneContent(id, build(id))); // layout: TDZ
```

Every caller now wires the handler after the `const`, as Terminal already
did, and the rule is written down where the widget is described.

`tabMenuItems(id => Menu[])` returned rows synchronously, which a worker VM
cannot do. Menus in Yore are live (an open menu redraws when its tree
changes), so the replacement passes the menu instead: `onTabMenu({ tab,
menu })`. The program adds rows whenever its answer arrives.

## Tear-off as a request

`windowHost` was the real one. It was an object with an
`open(request): Promise<void>` method, and the layout awaited it. A Wren
script cannot implement a host object, so a Wren layout could never tear a
tab off.

The cross-window machinery didn't need the host at all. When one layout
lists a tab that another layout with the same key holds, the first claims
the live pane from the second. So tear-off became a request event,
`onTearOff({ owner, tab, rect, restore? })`. The program opens a window
whose layout has the same key and moves the tab's record into it, and the
pane follows by the same claim as a drop. The only thing the promise had
been doing was letting `restore()` wait for reopened windows. It now waits
for the event that matters: the held tabs leaving this layout. A ten-second
deadline drops any tab no window took back into the grid.

The unit tests passed. Then a real Wren script ran in Scribe.

## What the browser found

The script opened a window of tabs whose panes counted their builds: "Pane
a: build #2". It tore Alpha off through the tab menu, and the new window
said "build #3". The tab had moved; its pane had been rebuilt.

The TypeScript apps never hit this because of ordering. They mount the new
window first and move the record second. The script did the natural thing
instead: it listed the tab on its new layout, dropped it from the old one,
and only then showed the window. A layout that isn't mounted has no UI
environment, and drag coordinators are per environment. So its claim went
to an empty default coordinator and found nothing. The old layout parked the
pane for one microtask, nobody claimed it, and it was disposed.

The fix is a small registry of tabs that an unmounted keyed layout is
waiting for. A holder that lets such a tab go hands the pane straight to
the waiter. The first version of that fix had a side effect a test caught:
every keyed layout built before its window mounts (most of them) stopped
building its first panes until after mount. It now waits only when a
mounted layout of the same key actually holds the tab.

![A Wren script's window and the window it tore Alpha off into; the pane still reads "build #2"](assets/a-tab-torn-off-by-a-script/torn-off-by-wren.png)

One wrong turn of my own: the first attempt to run the script went through
the droplet runner and printed nothing at all, on main too. I nearly wrote
it off as a broken runner. The real cause was that I had saved the script
with `files.write`, which wants a record, instead of `writeText`, so every
"script" was an empty file.

## What to keep

- **A hidden member usually hides a missing concept.** Here the concepts
  were "the designer's own state" and "a request the program answers". Once
  they were named, nothing had to be hidden.
- **A request event beats a host object when the work is the program's.**
  It is the same in both languages, and the layout no longer waits on a
  promise it can't see inside.
- **Run the second language for real.** Every unit test of tear-off used
  TypeScript's order of operations. One script in a browser found the case
  only a script would hit.
- **A test now fails if `@wren-hidden` comes back.** Adding one means
  listing it, with its approval, in `sdk/wren/gen/no-hidden.test.ts`.
