# Atlas Layers: a Map Features tree

The owner picked mockup "A · Map Features tree" for Atlas's Layers panel. The
old panel had six stacked sections: a pill edition switch over a timeline and
a card, overlays with Install buttons and sizes, Show, Points of interest,
Businesses and an opacity slider. It read like a settings page, not period
software. The new panel is a `Map:` row and one checkbox tree.

## 1. Toolkit: check rows in `Tree`

Stacked on #2476 (`installer-component-tree`), which adds the check rows
themselves for Setup's component tree: `TreeNode.check` ("on" / "off" /
"mixed"), `checkDisabled`, `detail`, `onCheck(id, on)`, and Space to toggle.
(This branch first added its own version before #2476 existed. When both
appeared, it merged #2476 and kept #2476's API.) On top of it, generic and
small:

- `TreeNode.tooltip`: the row's tooltip (why it is greyed).
- `TreeNode.legend` (`@wren-ts-only`): a recorded 22×14 picture in place of
  the glyph, for a map legend's sample.
- `treeCheckState(children)` and `treeCheckTargets(nodes, id)`: what a
  branch shows, and which leaves checking a row sets.
- `Select.onPick`: every pick from the open list, the shown value included.

## 2. Atlas: a pure tree model (`apps/atlas/layers-tree.ts`)

Headless and tested. From the layer values, each overlay's on/installed
state, the map's support flags and the year, it builds the `TreeNode[]`; and
it turns a check into layer-switch writes and overlay actions.

Groups and what each holds (every old switch is mapped; none dropped):

| Group | Rows |
|---|---|
| Roads & Borders | Interstates, Highways, Ferries, State lines |
| Water | Lakes & rivers, US hydrography (disc) |
| Places of Interest (disc) | Parks, Rest areas, Airports, Campgrounds, Historic sites |
| Businesses (YEAR) (disc) | one leaf |
| History (disc) | Railroads, Canals, Steamboat rivers, Historic counties, Former places, Interstates by year |
| Terrain (disc) | one leaf, opacity in its label; context menu for opacity |
| City names | Cities, Towns (Towns is `all`; inert unless Cities is on) |
| Pushpins (n), Route, Scale bar | leaves |

A disc's own on/off folds into its group: a child shows checked only while
the overlay is on and its switch is set. Checking a child while the overlay
is off turns the overlay on with only that child set; unchecking a
child hides its marks only; the overlay stays attached (Find and the place
cards read it). A disc not installed is a grey leaf,
"<name> — not installed"; checking it runs the Setup wizard (the engine's
`toggleOverlay`) and the row checks once the install succeeds. A status not
known yet is a disabled "<name> — checking…"; unpublished, unreachable and
unavailable discs are disabled with the reason; a stale disc works and says
"update available" in its tooltip.

## 3. The Map row

`Map: [▾] [◀] [▶]`. The drop-down lists Built-in highways, Detailed, every
edition (`1999 TIGER/Line`, dim when not installed) and, under History, the
decades 1790–1970 (years with no road map). The current year gets a row of its
own when it is none of those. ◀/▶ step one year (clamped 1790–2025) without
installing. Picking an edition that is not installed (or out of date) in the
drop-down installs it, as the card's Install/Update did — the shown one
included, through the new generic `Select.onPick` (every pick from the open
list; `onChange` stays a change). The card's other
lines move to the status bar's edition text and the row's tooltip.

Play becomes the window command **Play Years** (group Map, in the title
list), "Stop Playing" while it runs, on the existing `play.ts` playback. Its
"only under By year" gate moves into `playBlocked`.

## 4. Deleted

The timeline slider and its cursor/guard plumbing, the card, the pill switch,
and their tests, following the orphan chain.

## Verification

Bun tests for the Tree check model, the Atlas tree model (fold, cascade,
install rows, city names), year stepping and the Play command's gate. Then
agent-browser on DOM and `?renderer=skia`, before/after against origin/main.
