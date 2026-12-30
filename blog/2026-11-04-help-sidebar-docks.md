---
title: "Help's sidebar docks, and a switch that waits for its page"
date: 2026-11-04T13:26:54Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2244
tags: [help, toolkit, dock-layout, toolbar]
summary: >
  Help's Contents / Index / Search sidebar became dockable panels without
  changing how it opens, and the TypeScript/Wren control became a dropdown
  that only appears on the API Reference pages it affects.
---

Help used to have a fixed sidebar: a `TabbedPane` of Contents, Index and
Search inside a `SplitView`. The column could be resized and that was it. You
couldn't float the Index beside the article, pin Search to an edge, or put
two panels side by side. Viewer, Filer and Beacon had already moved their
sidebars onto `DockLayout`, and Help now follows them.

![Help before: a fixed tabbed sidebar and a TypeScript/Wren pill switch on every page](assets/help-sidebar-docks/before.png)

## Same layout on first open

The requirement was that a fresh profile should see the same window as
before. `DockLayout` takes a default arrangement as a value, so this is one
line:

```ts
const HELP_DEFAULT_LAYOUT = dockLayout(
  dockSplit("x", [dockTabs(["contents", "index", "search"]), dockCenter()], [224, 1]),
);
```

The 224 is the old `SplitView`'s `slotPx`, the width that fits the three tab
labels. The panel bodies are the same widgets, passed in as `content`, and the
layout re-parents them when a panel moves rather than rebuilding them. The
Contents tree keeps its expanded folders when it is floated, and a half-typed
Index filter stays put.

Two changes come from the toolkit's rules rather than from Help. Panel tabs
now draw where `DockPanelFrame` puts them, along the bottom of the group. A closable panel also needs a way back, so Help gained a status bar
whose only item is **Panels▾**. That footer is the one visible change to the
default window.

![Help after: the same three panels tabbed in a 224px column, with Panels▾ in a new status bar](assets/help-sidebar-docks/after-welcome.png)

![Panels▾ reopening a closed panel in the spot it was closed from](assets/help-sidebar-docks/panels-menu.png)

## The switch that was always there

The TypeScript/Wren control sat in the toolbar on every page. It only changes
the API Reference pages. Pressing it on the Welcome page or an app's help page
re-labelled a few rows deep in the Contents tree and did nothing visible.

The toolbar slot already handles a toolbar item that has nothing to show:
`#part` reads the item's content reactively, and `tidySeparators` drops
an entry with no content along with any separator it leaves stranded. Hiding
the control is therefore a matter of taking its content away:

```ts
effect(() => {
  const show = onReferencePage.get();
  untrack(() => languageItem.content(show ? languageSwitch() : null));
});
```

The catch is that `ToolbarItem.content()` disposes the widget it replaces, so
the control can't be parked and handed back later. It has to be built by a
factory. `onReferencePage` is a computed, so moving from one Reference page to
another doesn't rebuild it, and a unit test checks that the content widget is
the same object after such a move. The two palette commands
(`help.language-typescript` / `-wren`) are disabled off Reference pages for
the same reason.

## Then it became a dropdown

Partway through, the request changed: the control should be a dropdown, and
its border should line up with the path bar beside it. The toolkit already has
a pattern for this, the **labeled picker** (Wrench's `Run: Form1▾`):
`Button().look("tool").dropdown().bindText(label).menu(menu)`. Its menu is
built from the two existing language commands' `menuItem()`s, so the radio
checks and the palette rows come from the same place.

To line up the borders, both widgets now share a `TOOLBAR_FIELD_HEIGHT` of 24
and the path bar's frame (`accent(0.35)` border on an `accent(0.06)` fill).
Measured in the browser, both are 24px tall at y = 105.

![On a Reference page the language dropdown sits flush with the path bar](assets/help-sidebar-docks/after-reference.png)

![The dropdown's menu: a Reference Language header over TypeScript and Wren radios](assets/help-sidebar-docks/language-menu.png)

## A bug the new test found

The first version of the language test navigated to a Reference page, flipped
the language twice and disposed the view. It failed with
`widget 433 is disposed`, thrown from `MarkdownView#rebuild`.

`renderContent` is async. It awaits the page's markdown and then writes it
into the article. Its stale guard checked whether the page or the language had
changed, but not whether the window had closed. In normal use this shows up
when you quit Help while a large Reference page is still loading. The fix is a
`disposed` flag set by `onCleanup` and added to the same guard. The UI work
didn't touch that path; it was exposed because the new test was the first one
to navigate and then dispose straight away.

## Lessons

- **Check the toolkit's seam before writing a workaround.** Hiding a toolbar
  item looked like it needed `bindVisible` and some gap handling. The slot
  already treats "no content" as "not on the toolbar".
- **Check what a setter does to the value it replaces.** `content(null)`
  disposes, which turned a toggle into a factory.
- **A test that navigates and then disposes catches async writes after
  teardown.** The other Help tests never navigated, so the gap in the stale
  guard went unnoticed.
- **Give two widgets that must line up one shared constant.** Height and
  border colour are written once, so the alignment doesn't depend on matching
  two sets of defaults.
