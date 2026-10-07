---
title: "Two layouts, one split"
date: 2026-10-06T09:49:27Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code
tags: [toolkit, dock-layout, document-tabs, wrench, terminal, surf, architecture]
summary: >
  Planning split and multi-window document tabs for Terminal, Wrench and Surf
  turned up two drag systems that could not share a gesture, and a split-tree
  core hiding inside DockLayout's center rule. Phase one pulls that core out
  with zero pixels changed.
---

The ask sounded like a weekend feature: let document tabs be dragged into
side-by-side splits, into other windows, and out onto the desktop as new
windows. Terminal and Wrench already had tabs. The panel docking system
already did splits, tab groups, a drop compass and floating windows. Surely
the second could lend the first its machinery.

It can, but not the way it looks. The research for this feature turned into a
design spec, a four-phase plan (five, once Surf asked to join), and a first PR
whose entire job is to change nothing a user can see.

## Two widgets that look like siblings

`DocumentTabs` is the toolkit's dynamic tab well: an app-owned list of tabs,
one live pane per tab, hidden rather than disposed when inactive. Terminal uses
it for shell sessions and lets a tab be dragged into another Terminal window.
Wrench uses it for `Form1 [Design]` and code tabs in the middle of its IDE.

`DockLayout` is the Visual Studio–style panel system Burst and Wrench use for
their tool panels. Its arrangement is a pure value — a tree of `split | tabs |
center` — and every operation is `(value, …) => value`.

![Dragging Burst's Layers panel: the dock compass appears over the Tools group and at the layout's edges, with a dashed outline following the pointer](./assets/two-layouts-one-split/dock-compass.png)

Reading both side by side, the first surprise was that they don't drag the same
way at all. `DocumentTabs` reorders through the browser's HTML5 drag and drop
(`Widget.reorderable`, a shared MIME string so two Terminal strips can adopt
each other's tabs). `DockLayout` drags with pointer capture: its frames report
raw grip samples and the layout decides what a drag means. And
`DockPanelFrame`'s tab strip runs *both* at once, getting away with it only
because the dock drag waits until the pointer leaves the strip before it
lifts.

That is survivable when one gesture has two outcomes. It is not survivable for
the feature on the table, where a single tab drag can end as a reorder, a join
into another group, a new split, a move into a different window, or a brand-new
window. Those decisions need one state machine that sees the whole drag. The
HTML5 path had to go.

## What "different behaviour" turned out to mean

The brief was explicit that document tabs behave differently from panels:
inside a window they stay inside their own container and never join the side
panels. Working through the open questions one at a time made the shape
concrete:

- a new public `DocumentLayout` owns the grid, and `DocumentTabs` becomes its
  internal per-group frame — the same pairing as `DockLayout` and
  `DockPanelFrame`;
- drop targets are VS Code-style regions (a group's edges split it, its middle
  joins it), not the dock's compass buttons;
- layouts that share a key accept each other's tabs, so Wrench can scope moves
  to one project and Terminal can move tabs between any of its windows;
- a dragged pane moves *alive*. If a tab id leaves one layout and shows up in
  another with the same key within the same microtask, the second layout adopts
  the first one's pane instead of building a new one. Apps move records; panes
  follow.

Two findings reshaped the spec on the way. The cross-window drag needs to know
which window is frontmost under the pointer, and nothing public answers that —
stacking order is private to the renderer, and a `Window` exposes its band but
not its rank. So the design adds exactly one seam below the toolkit,
`windows.frontmostAt(x, y)`, which returns a frame id and nothing you could
reach a DOM node through. And Wrench, it turned out, never restored open tabs
at all: it reopens the startup form's designer every time. Saving a split
arrangement per project therefore also means saving which tabs were open.

Surf joined late. It has no tabs today — every launch is a window with its own
history, page frame and sidebar — so adding it meant carving one page out of
`view.ts` into a per-tab view, keeping one address bar per window that follows
the focused tab, and teaching `WebView` to say *how* a link was opened
(`disposition: "current" | "new-tab"`), because a plain `onLink(href)` cannot
tell a middle-click from a click.

## The center was a size policy all along

Phase one is the boring, load-bearing part: get the split code out of
`DockLayout` so `DocumentLayout` can stand on it.

The obstacle was that `dock-layout-model.ts` never had "split code" as such.
Its splits were entangled with its one special leaf. A split that holds the
center sizes in pixels, with the center's branch as a flexing sentinel `1`; any
other split sizes in weights. That rule ran through `normalize`, `insertBeside`,
the divider arithmetic and the slot layout. A document grid has no center, so
copying the code would have meant copying the rule and then deleting it
everywhere — or worse, keeping two split implementations that drift.

The extraction that worked was to name the rule instead of moving it:

```ts
export interface SplitSizePolicy<L extends SplitLeaf> {
  /** Whether `node` holds the flexing child of a pixel split. */
  flexes(node: SplitTree<L>): boolean;
  readonly minPx: number;
  readonly minWeight: number;
}

export const DOCK_SIZE_POLICY: SplitSizePolicy<DockLeaf> = {
  flexes: (node) => hasCenter(node),
  minPx: DOCK_MIN_PX,
  minWeight: MIN_WEIGHT,
};
```

`split-tree.ts` is now a generic, headless tree of splits over whatever leaves
the caller defines, and `split-shell.ts` is the retained view of one split
node — slots, dividers, live drag sizing, and the rule for adopting an
existing shell in place. The dock passes "the center flexes"; the document
grid will pass "nothing flexes", and every one of its splits is a weight split
for free. `DockLayout` lost about 130 lines and its tests didn't notice.

## Proving nothing happened

A refactor that "changes nothing" needs evidence, so the plan front-loaded it.
A characterization test takes a layout string serialized by the pre-change
model — with a pinned panel and a floating one, so every field is present — and
demands it parse and re-serialize byte for byte. It passed before the refactor
by design, which is exactly when a guard like that proves nothing, so a quick
script confirmed it does fail when a size clamps differently.

Then the browser: Burst and Wrench rendered on the commit before the first task
and on the branch, diffed at **0 changed pixels** for both. On the branch, the
canvas divider dragged 60px left wrote `[112, 1, 260]` to `yore-dock.burst.dock`
and survived a reload, and Layers dragged onto the left guide docked there with
its row intact.

![Burst after the re-dock: Layers on the far left, then Tools, the canvas, and Properties filling the right column](./assets/two-layouts-one-split/redocked.png)

Not everything went cleanly. The first plan named the shared module
`split-view.ts`, which already exists as the public `SplitView` widget — caught
only when checking imports for the edit. The plan's first draft also left a
test full of `as never` casts with a note to "replace them later", which is a
placeholder by any other name; it got the real `drag` event type before
execution started. And the verification shell was zsh, which does not
word-split an unquoted `$FILES`, so the first "run every suite that renders
DockLayout" command ran nothing at all — the "0 files" was the clue that the
command, not the code, was wrong.

## Phase two: the grid in one window

`DocumentLayout` stands on both of Phase one's modules. Its model is a split
tree over tab *groups* — `{ kind: "group", id: "g2", tabs, active }` — where
every split is a weight split, because nothing in a document grid plays the
dock center's part. Its widget keeps one permanent host per tab id, so a pane
that moves between groups is the same live widget before and after.

![Dragging Wrench's Form1 [Code] tab: the right half of the pane is tinted where the new group will go, and a ghost label follows the pointer](./assets/two-layouts-one-split/wrench-drag-preview.png)

![After the drop: Form1 [Design] on the left, the code editor in its own group on the right, its text intact](./assets/two-layouts-one-split/wrench-split.png)

The bug class worth naming came from Wrench's store, not the widget. Closing
a tab used to activate its neighbour in the store's flat tab list. With splits,
"the next tab in the list" can sit in another group, so closing the last tab
on the right would yank focus to the left. The fix moved the decision to
where the arrangement lives: the store now writes `null`, and the layout,
which knows the closed tab's group, writes back a neighbour from that group.

Two of the plan's own tests were wrong, and one test-first step was skipped.
One test fixture expected the wrong active tab. Another called
`splitTab("b", "down")` — a direction where a side (`"bottom"`) belongs —
which the compiler would have caught except that test files sit outside the
strict `tsconfig`; it built a split with no axis. And for the group frame the
tests went in after the code, so their worth was proven backwards: a mutation
that dropped the close button's `consume()` made the "a close-button press
starts no drag" test fail, as it should. The first mutation tried, widening
the grip lookup, did not — because the close button consumes its press before
the grip ever sees it. That is the more interesting result: the guard the
test protects is not where the code's comment said it was.

The browser pass needed raw CDP for two gestures agent-browser's `mouse`
can't make — a right-click for the tab menu and `Ctrl+\` from inside a
CodeMirror editor. Drag to split, Move to Group to merge and Escape mid-drag
all behaved. A single-group well still renders pixel-identical to before; the
only differing pixels were the taskbar clock.

Closing a group's last tab *looked* right too: the group collapsed and the
designer filled the width. The fresh-context review found what the screenshot
couldn't show. The layout disposed the collapsing group's frame before moving
the empty-state widget out of it — and since pressing a tab's close button
focuses its group first, the empty state was almost always inside the group
about to go. Disposal took it along, the next line threw `widget 350 is
disposed`, and every render after that threw too, at the very end, after the
pixels were already right. The app's active-tab signal was left naming the
closed tab. The same review caught a drag whose tab was closed underneath it
wedging that group's grip for good, and a collapsed group's space being shared
by every sibling instead of going to its neighbour. All three got a failing
test first; the re-run in the browser — split, close the right tab, close the
last tab, reopen — finished with an empty error log.

## Phase three: the tab leaves the window

Moving a tab between windows has two halves that live in different places.
The *record* belongs to the app — Terminal's per-window store, with the
running shell attached. The *pane* belongs to the toolkit — a live widget
tree with a renderer and scrollback. The first design draft had apps hand
pane widgets back and forth, the way the old `DocumentTabs.releaseContent`
did. The one that shipped never lets an app touch a pane: layouts that share
a drag key register with a small coordinator, a tab that leaves a layout is
*parked* there for one microtask, and a layout the same tab id arrives in
*claims* it. If the app happens to add before it removes, the arriving layout
asks the one still holding the tab to *release* it. The app moves records;
the live pane follows.

Finding the drop target needed one fact the toolkit couldn't know: which
window is frontmost under the pointer. Stacking order lives in the window
system, two tiers up, and the UI environment is built before that system
exists. The answer became a late-bound slot in `sdk/platform/window-stack.ts`
the shell fills once windows exist — the same move `shellViewport.install`
made — so the DOM, canvas and native Metal desktops all get it without
touching their service literals.

![Dragging a Terminal tab onto the bare desktop: a dashed outline shows where the new window will open](./assets/two-layouts-one-split/terminal-tear-preview.png)

![The torn-off window at the drop point, still running the same shell with its scrollback](./assets/two-layouts-one-split/terminal-torn-off.png)

Two things went wrong on the way, both in the test harness rather than the
code, and both cost time because they looked like the code. The recording
renderer's `emit` targets the *last* mounted tree, so every pointer event aimed
at the first window's tabs went to the second window and vanished — the
drag "didn't work" because it never started. And peers register in
`afterMount`, which runs on the environment's scheduler; the recording
environment's scheduler is manual, so nothing registered until a test flushed
it. One real bug came from the browser instead: a tab torn off near the
bottom-right corner opened a window hanging off the screen, which became a
small tested `fitWindowRect`.

The fresh review then found the case every browser check had walked past.
All of them dragged tabs out of a window with a single group. Split the window
first, drag the right group's only tab away, and the pane arrived blank: the
parked pane still sat inside its group's frame, the group collapsed because it
was now empty, and disposing the frame took the pane with it — synchronously,
before any other window could claim it. The fix moved parked panes into a
stash the layout owns. That fixed the test and broke the terminal in a new
way: a tab torn off a split window came up in a font far too small.

![A Terminal window split in two, each group re-fitting its text to its own width](./assets/two-layouts-one-split/terminal-split.png)

This time the theory came after the measurement. Terminal already ships a fit
trace (`localStorage["yore.terminal.fitDebug"]`). It showed every fit after the
move landing on the right box — `318x293` — and returning the wrong grid,
`60x21`, which is what a terminal 558 pixels wide and 339 tall would get. That
was the stash's size: absolutely positioned over the whole layout, it had
laid the parked pane out at the layout's size for the moment it waited, the
terminal had fitted to that, and after the cross-window move it kept
measuring it. An A/B made it certain — with the stash move disabled the same
drag fitted correctly, `358x314 → 38x19` — and flushing after the stash move
did not help, so it was the size, not the ordering. Each parked pane now waits
in a holder sized to the rect it already had, and a unit test that fails on
the previous commit pins it.

`DocumentTabs` is gone. Its replacement's group frame does everything it did,
and Terminal — its last user — now splits, moves and tears off tabs with the
same widget Wrench uses.

## Phase three, continued: Wrench's editor windows

Terminal's windows are peers: each one is a whole terminal. Wrench's are not.
The IDE has one Toolbox, one Project Explorer, one Properties grid, and a tab
dragged out of it should become a *bare* window — just the document grid —
that belongs to the IDE window it came from. That is
`editorWindowHost` in `sdk/system/windows/toolkit-app.ts`: an owned window
that stacks above its owner, hides when the owner is minimized, and closes
with it. Wrench's project store grew a placement for every tab — which
window it lives in — and "the tab in front", the one the panels follow,
became the front window's active tab.

The browser found two bugs the unit tests could not. The first: a tab moved
into an editor window *also* stayed in the main window's strip. The store's
per-window list was a computed built lazily, the first time anything asked —
and the first thing to ask was a view effect, so the computed was born as a
child of that effect's scope. When the effect re-ran, its scope disposed the
computed, and the main window's strip was left bound to a dead list. One
`root()` around it, and a store test that reads the list inside a scope it then
disposes.

The second: the moved code editor came up unstyled and wouldn't take a
selection. CodeMirror remembers the root it was created in — a window body's
shadow root — and keeps styling and reading the selection through it after the
renderer adopts the editor into another window's root. CodeMirror already has
`setRoot`; the renderer now calls it after an adoption, for every editor in the
moved subtree.

![A Wrench form torn off into an editor window; pressing the main window's Properties grid edits it without taking the panels back](./assets/two-layouts-one-split/wrench-editor-window-properties.png)

The fresh review then caught what those checks had missed. A press anywhere
on the main window made it the front window, *including* a press on the
Properties grid, which belongs to the main window and serves whichever window
is in front. Tear Form2 off, press its editor window, click a property — and
the press-down flipped the panels back to Form1 before the click landed. Every
browser check had asked "do the panels follow the pressed window?" and none
had then *used* the panels. Only a press among the main window's documents
counts now. The review found three more, smaller: Split Right acted on the
main layout whatever window was in front; tab titles stopped following a
rename once the tab list changed (the same scope bug as the store's, one level
up); and two YoreLink peer windows of the same host shared a drag key, so
they could take each other's panes.

![Split Right in an editor window: Form2 and Form1 side by side, with the main window's document area empty behind](./assets/two-layouts-one-split/wrench-editor-window-split.png)

## Phase four: the layout remembers

Persistence looked like the easy phase: serialize the arrangement, read it
back. The arrangement was already a pure value, and DockLayout already
persisted one the same way. The work turned out to be in deciding *when* a
write is true.

The main window's layout is the one that stores. It writes its own grid and
every other layout of its drag key that holds tabs, with that window's frame;
those are its editor windows. Then came the case that looks identical to a
user's action and isn't. When the user closes an editor window, Wrench moves
its tabs back into the main window, and the next write correctly forgets that
window. When the user closes the *IDE* window, its editor windows close with
it, and Phase 3b's host did exactly the same thing: it handed every tab back
to a main window that was itself about to disappear. The next write
recorded "no editor windows", and reopening the project put everything in
one grid. So the host now tells the app *why* a window is going.
`closed(editor, { ownerClosed })` lets Wrench leave the tabs where they were,
since the store dies with the IDE window anyway.

![Before: the LayoutTest project split in two, with Form2 torn off into its own editor window at the bottom left](./assets/two-layouts-one-split/wrench-before-reload.png)

![After closing and reopening the project: the same split and the same editor window at the same place](./assets/two-layouts-one-split/wrench-after-reopen.png)

Restore has an ordering problem of its own. The app reopens the stored tabs
first, all of them into the main window, because that is where `open` puts a
tab. Then the layout reopens the editor windows, asynchronously, and moves
tabs out. In between, a sync would reconcile those tabs into the main grid's
focused group and make the last one active, which loses the stored active
tab. The fix is a small `#held` set: tabs waiting for their window stay out of
the grid, writes are suspended until every window has opened, and whatever a
window failed to take lands back in the main grid at the end. A pre-review
read of the plan caught the active-tab loss and one more: a restored window
must not take the focus from the IDE, the way a restored float doesn't.

One scare was the harness, not the code. A second browser session opened
the saved project and found it empty: no module, a different file id.
agent-browser sessions are separate browser profiles, so the second session
had an empty IndexedDB, and Wrench had created a blank project at the path.
The reopen check went back into one session.

The fresh review found two races and a raise. A project closed while its
stored windows were still mounting left an orphan, because the owner-close
guard was installed after the mount's `await`. A `restore()` on a layout
disposed before it mounted never settled. And the "give the owner back its
place" raise fired on every return from another virtual desktop, pulling
Wrench above whatever was in front there; it now fires only on a restored
window's first show.

## Phase five: Surf learns tabs

Surf had no tabs at all: every launch was a window with its own history,
page and sidebar. The work was mostly a cut: everything that belongs to ONE
page moved out of `view.ts` into `tab-view.ts`, and the window kept its
chrome, now bound to whichever tab is in front.

The spec had asked for a toolkit change that turned out to have no caller.
`WebView.onLinkOpen` was meant to tell a middle-click from a plain click. But
Surf stopped using `WebView` when every page moved into Gecko, and Gecko
already reports "this link wants a new window". The plan dropped the change
with a ruling instead of building an API for a widget nobody uses.

Two ordering problems were caught on paper, before any code. The first: a
store can't decide where a new tab lands. The layout reconciles every new id
into the focused group and makes it active, so "open a background tab right
after this one" needed a hint on the layout itself, `placeNext(id, { after,
background })`. The second: a tab dragged onto the desktop may move only
after its new window exists. A parked pane lives for one microtask, and an
unclaimed Gecko pane is disposed with its page.

![A Surf window split in two: a status page on the left, My Site rendered by Gecko on the right](./assets/two-layouts-one-split/surf-split.png)

The risk going in was the live engine. CodeMirror had needed a fix to
survive a move between shadow roots, and a Gecko canvas seemed likely to need
one too. So the fix point was decided in advance, then measured instead of
assumed. The live page moved into a torn-off window, reflowed to its new
width, and came back. The visitor counter on the page never ticked, so the
page was never reloaded. No fix was needed.

![The Gecko tab torn off into its own Surf window, still on its page](./assets/two-layouts-one-split/surf-torn-off.png)

The review found two real problems. Opening two windows at once mixed up
their tabs: the app learned which window it had just built from shared
variables, and two concurrent opens raced on them. The generic fix is that
`toolkitApp.show()` now resolves to the window it built, with a `prepare`
hook that runs before the window shows. The second problem was a claim. The
spec said only visible pages run; in fact a parked engine is hidden but keeps
running once it has booted, because the engine surface has no suspend. That
is now written down plainly, as a gap and not a feature.

## Afterwards: the loose ends

The merge left a list of nine known gaps, and the follow-up took them on in
one branch. Most were small. The interesting ones were the two the list got
wrong, and one bug the list didn't know about.

**Placement.** A torn-off window could open under the taskbar, because
`fitWindowRect` fitted to the viewport. A maximized editor window was stored
at its maximized size, so it reopened covering the desktop. Both answers
belong to the window system, two tiers above the toolkit. So they arrive the
way the window stack already does: through a late-bound slot,
`sdk/platform/desktop-area.ts`. The window system installs `workArea()` and
`normalFrame(frameId)`, and the layout asks without knowing who answers.
The review found an older bug under the new one. A snapped window dragged
out by its titlebar kept its snap region and pre-snap rect, so the layout
would have stored a frame the window had already left. A user drag or resize
now ends the snap in the window system, too.
Wrench's editor windows also kept the title they opened with after a Save
As. Their label is now a signal.

**Undo across a move.** A code tab moved to another group or window lost its
undo history. The kernel's editing session, which owns the undo buffer, is
keyed to the widget's attachment, and a move is a new attachment. The fix
carries the history, the selection and the bookmarks on the node, in a
`WeakMap`, from the session a move ends to the one it starts. The new session
takes them over only when the document is unchanged. A kernel test types
"one", splits the editor into another group, and undoes it there. It then
types "two", moves the editor into another root, and undoes that too. It
failed first with `Received: "one"`.

Verifying that in the browser turned up the bug the list didn't have. Move to
New Window from an editor window made the tab disappear. The new window was
owned by the editor window the tab left. That window closed once it was
empty, and an owned window closes with its owner. Editor windows are now
owned by the window at the top of the owner chain.

**Surf's keys.** Ctrl+T, W and N belong to the browser outside an installed
app, so Surf got a titlebar menu that names them. Its first screenshot had
two rows half again as tall as the rest. The `⇥` in "⌃⇥" isn't in the UI
font, and the fallback font's taller line stretched the row. Fixing it in the
menu engine with a fixed line height made every row with a shortcut 26px, the
height of a row without one.

**The two the list got wrong.** "A hidden tab's Gecko keeps running" looked
like a missing `park()` call. Reading the engine fork showed it is a
property of the engine. Its init forces
`layout.testing.top-level-always-active`, so content animation runs at full
rate in a windowless browser. Its `evalChrome` runs in the content global,
with no chrome privileges to change that. What pc *can* stop is its own
500 ms location-and-title poll. It is now stopped while a tab is parked. The
measurement: 55 polls before, 55 after ten seconds hidden, and two a second
again once shown. The page itself was not reloaded; its visitor counter
still read 1. Making the engine idle needs a command in the fork and a new
disc, and that is now a stated gap.

"DocumentLayout has no Wren bindings" looked like a missing export. The
generator, asked for a dry run, returned a checklist:
- the pane factory is a callback that returns a widget;
- the window host is an async object;
- the tab menu is a callback that returns rows;
- the tab records carry signals;
- the class is generic.

Eric approved `@wren-hidden` for the three members a worker VM can't
answer. The rest became Wren-shaped, borrowing main's `DocumentTabs` shapes:
`tabs(list)` and `activeTab(id)` setters under the bind methods, and
`onPaneNeeded` → `paneContent`, so a script can fill panes after all. Two
traps came up on the way. `active` was already `Widget.active(style)`. And a
`version: 1` literal maps as an `Int` in a record but a `Num` in its value
twin, which the generator refuses to treat as one type.

## What carries forward

- **Look at how two systems handle input before planning to share their
  output.** The split trees were shareable; the drag mechanisms were not, and
  that decided the architecture.
- **When code is entangled with a special case, extract the special case as a
  policy.** A generic split tree plus "the center flexes" beat both copying the
  dock model and abstracting around it.
- **A characterization test that passes first still needs to be shown it can
  fail.** Otherwise it's a comment with an assertion.
- **Pick the reference revision for what you changed, not for what's
  convenient.** The parity shots were taken against the commit right before the
  first task, so the diff could only be this branch's doing.
- **Split ownership along the line of what can move.** Records move between
  app stores; live widgets move between layouts. Neither side needs to know
  how the other does it.
- **Holding something "invisibly" can still change it.** A hidden container
  is still a layout box; a pane parked in one is re-measured at its size.
- **Measure, then A/B, then fix.** A shipped trace and one toggled line told
  the stash's size apart from a renderer bug in two runs.
- **When a test says "nothing happened", check that the event arrived.** A
  harness that routes to the wrong tree fails silently, exactly like a bug.
- **Let whoever owns the arrangement choose the neighbour.** A flat list's
  "next tab" stopped meaning anything once tabs had groups.
- **"It looked right" is not "nothing threw".** A render that fails after it
  has already painted is invisible in a screenshot; listen for errors.
- **A lazily built reactive value belongs to whoever asked first.** If that
  was a view effect, the value dies with it. Build shared derivations in a
  root of their own.
- **Verify a feature by using it, not by looking at it.** The panels
  followed the editor window in every screenshot; they stopped the moment a
  click tried to edit through them.
- **When two events look identical, pass the reason along.** A user
  closing an editor window and an IDE closing its editor windows ran the
  same code. Only a flag saying *why* lets the app treat them differently.
- **A persisted value is a claim about the present.** Suspend writes while
  the state is half-built, so a reload in that moment can't store the
  half-built state.
- **A planned API with no caller is a ruling, not a task.** The spec's link
  intent was right when it was written and wrong by the time it was built.
- **Shared "the thing I just made" variables race.** Return what you built
  to the caller that asked for it.
- **Keep test files type-checked, or treat their literals as suspect.** A
  `"down"` where `"bottom"` belonged compiled fine in a file the strict config
  never sees.
- **Read the engine before writing the suspend.** "It keeps running" was a
  pref the engine sets on purpose. The pc-side fix is the part pc owns.
- **Ask the generator first.** Its dry run is the list of API decisions, and
  each item is smaller than the redesign it looks like.
- **Verifying a fix is also testing its neighbours.** The undo check walked
  straight into the owner-chain bug.
