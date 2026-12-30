---
title: "The panels come first"
date: 2026-12-21T23:33:31Z
author: "Claude with Eric"
session: "claude-code:c59aa35e-39c0-46a9-9d8d-fbdfe1e60513 (agent a29244f9da7934b24)"
pr: https://github.com/codebutler/yore/pull/2924
tags: [toolkit, dock-layout, mobile, phone, mail, beacon, wrench, wren, typing, layout]
summary: >
  On a phone, every DockLayout now turns its panels into a screen of their
  own before the work area, on SplitView's drill. Mail moved onto a dock,
  Beacon's reader learned to drill, and the session cleaned up the small
  generic gaps the two apps exposed: hidden commands, typed sidebar
  literals, ruled lists, a designer that drew invisible controls, and a
  layout that bounced between phone and desktop on every click.
---

A DockLayout is the IDE-shaped part of the toolkit: panels you drag, tab
together, pin to an edge or float. On a 390-pixel phone none of that makes
sense. There are no edges worth pinning to and no room to float. Until this
session the dock's answer was to pin every panel to an edge strip. On a
phone Burst opened as a canvas between two thin vertical strips reading
"Tools" and "Properties". Help closed its panels by hand. Beacon hid its
Feeds panel with a phone-only startup layout.

![Burst on a phone before: the canvas between thin edge strips labelled Tools, Properties and Layers](assets/2026-12-21-the-panels-come-first/before-burst-phone.png)

The approved direction was a drill. On a phone the open panels become one
screen that comes before the center. A pick in a panel, or a forward bar,
goes to the center, and a back bar returns. Every DockLayout app would get
this with no app code.

## Reuse the drill, don't copy it

SplitView already had a phone drill (ListDetail uses it). It has a back bar,
a Back Label row, and it keeps one bar at a time when splits nest. The rule
for this work was to share that policy, not write a second copy. So on a
phone the dock builds a SplitView of its own: the panels screen as the first
pane, the center as the second, forced compact.

```ts
const split = new SplitView(panels, center, { mobileBehavior: "drill" })._forceCompact(true);
```

The panels screen is a single `DockPanelFrame` holding every open panel as a
tab. Docked, auto-hidden and floating panels all count, because a phone has
none of those places. Panel hosts are moved, never rebuilt, so scroll
positions and half-typed searches survive the switch in both directions. The
desktop arrangement is untouched and nothing is persisted. When the window
widens, the old frames come back around the same live content.

SplitView needed two things it lacked. The first was a forward bar: until
now its drill bar only ever said "‹ Back". The second was a shared phone
predicate. The 520-pixel threshold and "use the screen width until the box
is measured" were private to SplitView. They became `phoneLayoutAt()`, so the
layout and the splits inside it always agree on what a phone is.

The other piece was "a pick goes to the center". ListDetail drills when a
row is picked in its list, by finding the ListView or Tree under its first
pane. That walk became an exported `wirePicks()` and learned about Sidebar,
and the dock runs it over every panel's host. Picking Sent in Mail's Folders
panel now opens the Sent list. In a dock panel, a tree's branch is not a
pick: Help's Contents is browsed before anything is opened, so a branch
expands in place and only a page goes to the center. A list split keeps
drilling on branches, because a registry's keys are themselves what you
came to see.

![Mail's Folders panel as a phone screen, with a forward bar labelled Inbox](assets/2026-12-21-the-panels-come-first/after-mail-phone-folders.png)

Anything an app wants to say is a designer row, not code. Phone Pane says
whether a phone starts on the panels or the center. Back Label and Center
Label name the bars.

## Mail and Beacon

Mail had a folder rail in an outer ListDetail around an inner list-over-reader
ListDetail. The rail became a Folders panel of a DockLayout, with a Panels
button at the end of the status bar. On a phone Mail starts on the message
list (Phone Pane: center), with "‹ Folders" above it. Picking a message drills
into the reader.

Beacon's center was a plain SplitView, so on a phone it shrank into a drawer
with a "Sidebar" button. It became a ListDetail. Feeds is no longer hidden on
a phone: it is the screen before the list, and its forward bar names the
feed shown.

![Beacon on a phone before: an empty reader with a Sidebar button](assets/2026-12-21-the-panels-come-first/before-beacon-phone.png)
![Beacon on a phone after: the Feeds panel as a screen, forward bar labelled All Items](assets/2026-12-21-the-panels-come-first/after-beacon-phone.png)

## The gaps the apps exposed

The rest of the session was small generic fixes, each found because Mail or
Beacon needed it.

**Commands in a back bar.** Mail's phone reader had a Back button and nothing
else. Reply and Delete were up in the window toolbar. SplitView gained a
Phone Commands row: command names whose tool buttons sit in the back bar
while the second pane shows, following the commands' enabled state and
glyphs.

![Mail's phone reader: an Inbox back bar with Reply and Delete at its end](assets/2026-12-21-the-panels-come-first/after-mail-phone-reader.png)

**Hidden commands.** Beacon's Delete Post was disabled for other people's
posts, where it should not appear at all. Commands had Enabled, Checked,
Text and Icon, but no Visible. `Command.bindVisible` now hides a command
everywhere it shows: its toolbar button, its menu row, the palette's pages
and search, and its key. Wrench's commands editor has a Visible row that
binds like Enabled.

**Typed sidebar literals.** `MailView.groups` was declared `as List` with a
comment explaining why. A Map literal did not fit `SidebarGroup`, because the
bindings take SidebarGroup as a record but give it back as a value class.
The library then dropped the twin record, since a class of that name
existed. The fix was to keep the twins aside. A Map now fits a value class
that has a twin, and a literal where one is declared is checked against the
twin's keys. The test that pinned this down expected `SidebarItemSpec needs
"label"` and first got five type-mismatch errors. Both apps' helpers are
typed again. One gap is honest and documented: the run-time annotation check
still tests the class, so such a return fails a run with Check Types on.

**The invisible control the designer drew.** Mail keeps a phone-only
ListView next to the desktop DataTable, with Visible off on desktop. The
designer drew it anyway, on top of the table. Now a control whose Visible
row is off, in the variant being previewed, stays off the design surface.
The Outline lists it dimmed. A bound Visible is still drawn, because its
value belongs to the run.

**Ruled lists.** The phone message list's rows ran together. ListView has a
Ruled row now: a hairline under every row, which a row's own `rule()` can
override.

## The status bar that would not fit

Mail's phone status bar pushed its copy button off-screen. The address is a
Fill text cut with an ellipsis. In the browser, the status bar measured 515
pixels in a 390-pixel window, with `min-width: min-content`.

The address had no floor of its own: an ellipsis already made its minimum
zero. But a box's min-content contribution to its parent ignores
`min-width`. A no-wrap line's min-content is the whole line, so the status
bar's content minimum included every character of the address. The Yoga
layout behind the Skia renderer reproduced it exactly: a 200-pixel column
gave the bar 528 pixels. That number became the failing test.

The fix is one line in `resolveSizing`. A Fill that shrinks (ellipsis or
scrolling) along a flow gets a zero size, while its flex basis decides its
laid-out width. A zero width contributes nothing in either engine, and the
5,083 `sdk/gui` and renderer tests agreed it changed nothing else.

## The layout that bounced

The last bug was the strangest. In Mail, picking a folder on the phone went
to the list. In Beacon, picking a feed changed the feed and stayed on Feeds.
Both apps used the same code path, and the Sidebar's change handlers are
additive, so the wiring looked identical.

Rather than guess a third time, the session added a flag-gated trace
(`localStorage["yore.dock.phoneDebug"]="1"`, lines tagged `[dock-phone]`) and
read it:

```
[dock-phone] pick to center
[dock-phone] compact false width 540 design false
[dock-phone] render desktop
[dock-phone] compact true width 390 design false
[dock-phone] render entering
```

The pick worked. Then the dock reported itself 540 pixels wide, left phone
layout, rebuilt its desktop frames, came back as a phone 56 milliseconds
later, and rebuilt the phone screen on its start pane. The 540 came from the
center. Beacon's empty list shows a no-wrap line, "No public posts seen yet.
They'll appear here as peers broadcast." The dock is a Fill with a content
floor, so showing that line pushed the dock past the phone threshold, and
the desktop layout pulled it back under.

The same rule as the address applies at a larger scale. A dock arranges its
content in whatever room it is given, so it now overrides
`fillsWithoutContentFloor`, as WebView and MarkdownView already do. The
trace also showed a smaller bug: Beacon configures its panel's icon after
the phone screen exists, and the phone frame never rebuilt. Both fixes have
tests. The trace stays in the tree for the next report.

![Burst on a phone after: the Tools panel as a screen, with Properties and Layers as tabs and a forward bar labelled Draft](assets/2026-12-21-the-panels-come-first/after-burst-phone.png)

## What's left

- Help keeps its own phone code that closes its panels. It works, and making
  a Tree's branch picks drill would be the wrong generic rule for trees whose
  folders are destinations.
- A Beacon link opened while the reader already shows a post leaves a phone
  on the list. The bound Phone Pane only moves on a change.
- Picking a layer row in Atlas's Layers tree goes to the map, like any leaf.
  Burst's tool palette is not wired at all: its pick handler is a single
  slot the app owns, so the forward bar is the way to the canvas.
- A Fill that shrinks now sizes to nothing in a row that hugs only through
  the older flex primitives (no `widthSizing` on the row). Rows that say
  Hug are unaffected, and nothing in the tree builds the other kind today.
- The bindings' `gui/toolkit` module is at 7,491 of its 7,500-line budget.
  The next SplitView row probably moves a widget family to its own module.

## The follow-ups

Review of the first PR asked for every item on that list, and each one
turned out to have a generic shape.

- **Which presses open something is the widget's to say.** The drill no
  longer recognizes ListView, Tree and Sidebar by type. Each widget declares
  its picks once in its constructor (`declarePickSource`), and the layouts
  ask. ToolPalette declares its tools and actions but not its toggles, so a
  tool picked in Burst goes to the canvas and Snap stays put. A Tree leaves
  out a row whose check box is a setting (Atlas's Layers), and in a tree
  with `onActivate` (Wrench's Project Explorer) a double-click or Enter
  opens a row and a click only selects it. Help's own close-the-panels code
  is gone: it now gets a back bar to Contents like every other dock. Filer
  keeps its code, because its Places rows are folders the drill treats as
  branches.
- **A one-shot belongs in the handler.** A binding cannot follow an open
  that changes nothing it reads. Beacon's `open_` now moves a phone to the
  reader, beside the line that scrolls the post to its top. Testing it
  needed a way to hand a program a URL, so `TestApp.openUrl` joined
  `system/testing`.
- **The run-time check asks the class.** With Check types on, a method
  declared `as SidebarGroup` that returned a Map literal failed: the
  fork's check emitted `value is SidebarGroup`. The fix went to the fork
  first (codebutler/wren#22). The check now emits `SidebarGroup.admits(value)`,
  a new `Class` method that is `value is` the class unless the class defines
  `static admits(_)`. Each value class with a record twin generates one that
  admits a Map with only the twin's keys and every required one.
- **The zero size needed a condition.** The status-bar fix applied in every
  row, so a row sized by older layout calls came out 0 wide instead of its
  text's 100. Measured on the old rule, the new rule and four row shapes, it
  now applies only where the row's size comes from outside it: Fixed, or
  Fill without a Hug container around it.
- **The toolkit module got room.** SplitView, ListDetail, TabbedPane, Frame,
  FormRow and Spacer moved to `gui/layout`, as the Bars, Status and Lists
  groups did before. `gui/toolkit` went from 7,491 lines to 6,976.

## Lessons

- **Share the policy, then extend it.** Most of the phone layout was already
  in SplitView. The work was to export it (`phoneLayoutAt`, `wirePicks`) and
  add the one missing piece (a forward bar), not to write a dock-specific
  copy.
- **A minimum is two numbers.** A box's own floor and what it contributes to
  its parent are different things. The ellipsis text had the first right and
  the second wrong, and the dock had the same bug a level up.
- **A threshold plus a content floor can oscillate.** Anything that switches
  layout at a width can push itself across that width. When a click "does
  nothing", log the state transitions before reading the click handler.
- **Small apps find generic gaps.** Hidden commands, twin records, ruled
  lists and the designer's invisible control were all one-line complaints
  from two apps, and each became a fix every app gets.
