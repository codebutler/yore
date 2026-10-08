# Toolkit consolidation — fewer, better widgets

Wrench's Toolbox is generated from every public toolkit widget (`@wren-control`;
gate: `sdk/wren/runtime/controls/widget-control.test.ts` "every public widget is
a Toolbox control"). It has ~130 controls because `sdk/gui` has many
near-duplicates. The fix is at the source: merge the duplicates into fewer
widgets with a setting, make the designer-only parts internal, and let the
Toolbox follow. Wrench never hides, annotates or lists anything itself.

Approved by Eric, 2026-10-07. One PR per group, in this order, each stacked on
the previous one (or off main once it merges). No aliases, shims or
back-compat anywhere — Wrench is brand new, and saved `.wrench` projects that
name a removed control type get no migration or loader fallback: the bundled
samples, templates and tests change to the new widgets and that is all.

## Groups

| # | PR | Result | Replaces |
|---|---|---|---|
| 1 | Text | one `Text` with a `style` | Label, Span, Para/Paragraph, Heading, Bold, FieldLabel, Legend, SectionHeader, InlineCode, CodeBlock, Article |
| 2 | Button | one `Button` with a `look` | Button, GhostButton, ToolButton, IconButton, LabeledToolButton |
| 3 | Box | one `Box` with a `flow` (free / row / column / grid) | Box, Row, Column, Grid |
| 4 | List | one `ListView` (program rows on request, automatic virtualization) | ListBox, SelectList, VirtualList, ListRow; `Listbox` (completion popup) goes internal |
| 5 | Rest | ComboBox → Select (editable option); GroupBox + Fieldset + Panel → `Frame`; PictureBox → Canvas/Image/Box; Shape + Line → Shape; Image + Img → Image; Tabs + Segmented + ViewToggle → Segmented; Badge + Dot → Badge; Table parts → Table | |
| 6 | Internal | DesignSurface, WindowFramePreview, PrintHost, CardTableBar, CardTableButton, IconGridLabel, FileTile, Listbox leave the public surface | |

Kept apart on purpose: Link, TabbedPane, DocumentTabs, DataTable, FieldGroup,
StatTile, Icon/Glyph, Canvas/VectorCanvas, DockLayout, PropertyGrid,
ToolPalette, CodeEditor, DocumentLayout. If a merge turns out wrong once in the
code (two widgets really behave differently), keep them apart and say why in
the PR.

## Per PR

- Change the widget(s); migrate EVERY consumer (apps/, shell/, sdk/, scripts)
  with a scripted AST codemod (`scripts/migrate-*.mjs`, on `typescript-api`),
  never by hand across hundreds of sites; hand-fix only what the codemod
  reports it could not do.
- Regenerate the Wren bindings (`bun scripts/build-wren-bindings.mjs`), update
  `TOOLBOX_ORDER`, the Wrench samples/templates/tests, Help docs, Wren docs and
  `.claude/rules/gui-apps.md`'s widget list. Delete the old widget files and
  their `wrench-*` icons when unused.
- Visual parity: before/after agent-browser screenshots of every affected app
  from a known-good main worktree vs the branch; read the PNGs; upload with
  `scripts/screenshot-upload.sh`; labelled links in the PR body.
- Gates: `bun run lint && bun run format:check && bun run typecheck` plus
  targeted tests for the touched areas; the native-desktop inventory check.
- One blog post for the whole effort, in the last PR.

## PR 1 — Text (branch `toolkit-consolidate-text`)

### The widget

`Text` (`sdk/gui/internal/widgets/text.ts`, kind `"text"`), constructed from
strings and runs like Label was: `new Text("Saved ", run("x").bold())`.

`style(value)` / `getStyle()` with a closed `TextStyle`:

| style | was | what it sets |
|---|---|---|
| `body` (default) | Label, Para/Paragraph | a block of text; nothing else |
| `inline` | Span | text inside a line (an inline run among other widgets) |
| `bold` | Bold | inline, weight bold |
| `code` | InlineCode | inline, monospace; `chip()` stays as the tinted box |
| `codeBlock` | CodeBlock | a preformatted block, monospace, whitespace kept |
| `caption` | FieldLabel | a form field's caption |
| `legend` | Legend | a Fieldset/GroupBox caption (the frame's notch needs the real role) |
| `section` | SectionHeader | 12px uppercase, 0.06 letter-spacing, fg 0.55; `divider()` stays |
| `heading1`…`heading6` | Heading(level) | the type scale's size + bold, role heading with its level |

Style typography is applied the way `Heading.level` already does it: the
style's values stick only while the caller has not set that property
(`size`/`weight`/`family`/…) to something of their own, so
`new Text("x").style("heading1").size(20)` keeps 20 and a later
`style("heading3")` does not clobber it.

The DOM renderer picks the element from the style at creation (`span` for the
inline styles, `pre` for codeBlock, `legend`, `label` for caption, `div`
otherwise — the same elements the old widgets made, so computed styles are
unchanged) and, for a style change after mount, sets `display` explicitly
when the element's natural flow no longer matches. `labelFor()` (the `&`
access key) comes along from Label and applies to any style.

### Decisions

- `Article` had zero consumers and is a container, not text: deleted outright
  (a `Column` is what it was). Not folded into Text.
- `Para` alias and `InlineText` (the private base of Text/Bold/InlineCode) go.
- `WindowTitleChevron`, `FileTile`, `EmptyState` (subclasses of Text/Label)
  become subclasses of `Text`.
- `Link` stays its own widget (behaviour: href, external navigation).
- Wrench: `TOOLBOX_ORDER` "Label" → "Text"; the control is `Text` with a
  Style row (enum) beside Text/Alignment; its name stem is `text1`. Samples
  (`type: Label`, `Label.new`), templates and tests are rewritten; no
  migration.
- Codemod `scripts/migrate-text-widgets.mjs`: rewrites `new X(args)` and the
  toolkit import specifiers for each replaced class, `Heading(level, text)`
  with a literal level to `style("heading<level>")`, and reports (does not
  rewrite) a file where `Text` is already a different identifier or a level
  is not a literal — those are fixed by hand.

### Affected apps for the visual check

Everything that used a non-Label text widget plus two Label-heavy apps:
settings-display, settings-network, settings-yorenet (status, sharing),
settings-security, chirp, executor (hub, compat), scribe, calendar, spin,
slide, beacon, internals, archiver, buzz (scripts console), flick, wrench
(options, a sample form), page, groove, doom/scummvm windows, the Log On
panel, BSOD, calc, tasks; plus Help (MarkdownView headings/code) and the
History panel.

### As built (PR 1)

- `Text.style()` collided with the retained-boundary gate's "raw style
  access in GUI" rule, which counted every `.style` property access; the rule
  now skips a `.style(…)` CALL (a DOM `style` is a property, never a method).
- The element is chosen when the widget is first realized: a later
  `style()` updates typography, role and heading level but does not re-tag
  a `span` as a `div` (or back). In a Wrench form every control is
  absolutely positioned, so nothing shows there; in flow layout, set the
  style before the window shows.
- The section style's colour is the style's own look and yields to a
  `foreground()` the caller chose, so a Wrench Foreground row survives the
  rebuild that applies rows in alphabetical order.
- The codemod (`scripts/migrate-text-widgets.mjs`) had to cover four
  surfaces, not one: TypeScript by AST (imports from the toolkit barrel AND
  from sibling widget files, `new X(…)`, type positions, `extends`,
  `instanceof`); Wren embedded in TypeScript strings and template literals
  (`Label.new(`, `import "gui/toolkit" for …`, `as`/`is`/`or`/`of` type
  annotations — with a guard so a TypeScript `SkiaParagraph as Paragraph`
  alias is not a Wren annotation); ` * ` JSDoc `ts` examples (comments the
  AST pass never sees, but `apps/help/ts-examples.test.ts` compiles them);
  and the Wrench scope (`sdk/wren/runtime/`, `apps/wrench/`) where a
  control TYPE is a string (`addControl(doc, "Label")`) and its default
  name stem (`label1`, `label1_Click`, `label1Text`) follows the type.
  Dynamic `await import("…toolkit.ts")` destructuring (eight shell/system
  files) and the three `extends` sites were hand fixes the codemod reported.
  Regenerate the Wren bindings AFTER the codemod: the generated docs carry
  the examples. PRs 2–6 should start from this script's shape.

## PR 2 — Button (branch `toolkit-consolidate-button`, stacked on PR 1)

`Button.look(…)`: `standard` (default), `ghost`, `tool`, `icon`, `iconLabel`.
`MenuButton` (a `ToolButton` with text and a menu, no code of its own) folded
in too: a labeled tool-look button with a `menu` is the menubar item. The
ToolButton machinery (`menu`, `shortcut`, `dropdown`, `noMenuCaret`,
`iconName`, the Toolbar overflow rows) is Button's now, so any button in a
Toolbar overflows into its » menu. `iconSize` (IconButton's) applies to any
look with a glyph. `text` is the caption; in the `icon` look it is the
tooltip and accessible name, in `iconLabel` the label under the glyph.
A look's face is written and taken back like Text's typography: on a look
change, what the old look wrote is removed where the caller left it alone.
`setButtonRecipe` is toolkit plumbing for Segmented items and tabs (faces no
look names). The codemod engine moved to `scripts/migrate-widgets-lib.mjs`
(table-driven; Wren imports can move modules: `gui/bars` → `gui/toolkit`),
with `migrate-text-widgets.mjs` and `migrate-button-widgets.mjs` as specs.

## PR 3 — Box (branch `toolkit-consolidate-box`, stacked on PR 2)

`Box.flow(…)`: `free` (default), `row`, `column`, `grid` (+ `gridColumns`,
named so because `DataTable extends Box` already has `columns(specs)`);
`bordered()` from Row/Column. `Widget.flow()` (the float-containing block
formatting context) became `textFlow()` to free the name. Wrench's biggest
change: a container's flow was a TYPE trait (`controlShape(type).flow`, from
`@wren-container flow row`); it is now the Box's own `flow` prop, read by
`flowOfControl(control)` at every site that asked the type (form-model,
run-view, print-view, surface-model, the designer outline). Own-flow
containers (Toolbar, StatusBar) keep the static spec. Grid flow reaches the
designer and the run window through `FlowProps.columns`. Switching a
populated Box between free and a flow keeps the children's stored x/y
(ignored while flowing) — no conversion. The `.wrench` migration gained a
per-control-block hook so a `type: Row` control gets `props.flow: row`
(blocks nest: a form's `- id:` holds its controls'), and the samples were
written back through the canonical writer.

## PR 4 — ListView (branch `toolkit-consolidate-listview`, off main)

Named `ListView` because `List` is Wren's core class: a toolkit `List`
cannot be imported ("Module variable is already defined", verified on the
VM). One widget replaces List, ListBox, SelectList, VirtualList and ListRow:
`ListViewItem` rows by default (SelectList's row: label, glyph, detail,
shortcut, marks), the classic string-options face kept verbatim for the
Wrench list box (`options`, `addOption`, `sorted`, `selectedIndex`, …;
string rows are keyed by index), and the program's own rows on request:
`onRowNeeded(({ key, index, row }) => …)` hands it a `ListViewRow`
(`leading`/`trailing`/`rule`, made only by the list) to fill for each row it
shows. The first cut had a TypeScript-only `template(items, key, render)`
under `@wren-hidden`; Eric rejected that, so the program side became the
toolkit's on-request idiom (`onPaneNeeded`, `onItemNeeded`), the same in
both languages. The VM-side `each(signal)` route was considered first and
rejected: it builds every row up front, which a windowed list cannot afford
(Omnia's dictionary search returns tens of thousands of entries). A row is
asked for again only when its item says something new (compared by what it
says, not by object, since a Wren program's items cross as new objects).
Making it work in Wren exposed a generator gap: a system-made handle class
named only by a value's field (`classRef`) was never bound, so a script
could not call it; the generator now lists every handle class in its
module's host bindings. Virtualization is `virtual(opts)` or automatic past
`AUTO_VIRTUAL_ROWS` (default rows only — a program's rows have no known height); Console's `scrollToIndex`/`visibleRange`/`restoreTop`/
`onContentHeightChange` stay. `picking(false)` keeps the hover wash for rows
that are not choices (Tasks, the installer, Filer's columns). `Listbox` (the
popup) got a private constructor behind `openListbox`, and the G1.5 gate's
exclusion for it went. The old `List` widget's SelectionModel multi-select
had no consumers and was not carried over. The codemod had to learn two
things: never list a Wren core name as a replaced class (a first run renamed
`is List` across the stdlib and docs; reverted line by line against HEAD),
and type-alias renames (`SelectListItem` → `ListViewItem`, the event classes)
apply to Wren files too. Eleven standalone ListRow sites and the three
VirtualList pull-protocol sites were rewritten by hand onto `onRowNeeded`.

Review follow-ups on PR 4: a program's row is asked for again when its item
changes; a windowed list sizes its window from the measured viewport; keyboard
reveals coalesce on the owning clock; and the direct draws in
`onRowNeeded()`/`virtual()` are `untrack`ed — drawing inside the caller's effect
made the Installer's page effect depend on the list it was building (a
5,706-ListView loop the host-driver smoke caught as a stale-attachment page
error). The lesson is now a bullet in `.claude/rules/gui-apps.md`.

## PR 5 — Rest (branch `toolkit-consolidate-rest`, stacked on PR 4)

Eight merges, one codemod (`scripts/migrate-rest-widgets.mjs`, tested by
`scripts/migrate-rest-widgets.test.js`) plus hand edits where a merge changed
shape:

- **Select ← ComboBox.** ComboBox was never editable (a Select over
  StringListWidget's options), so the plan's "editable option" was not needed.
  Select keeps its rich `entries()` (renamed from `options()`) and gains the
  classic string face ComboBox and ListView's list box share: `options`,
  `addOption`, `insertOption`, `setOption`, `removeOptionAt`, `clearOptions`,
  `sorted`, `selectedIndex`, `selectedOption`. `string-list-widget.ts` went.
- **Frame ← GroupBox + Fieldset + Panel.** One box with a `look`: `group`
  (the native group box), `panel` (the tinted box with a small caption),
  `section` (the settings section: border, band with glyph and title) and
  `plain`. The first cut made the group look a `<fieldset>` holding the
  children, and Wrench's Booking sample moved: a fieldset measures an
  absolutely placed child from below its legend. The border and legend are
  now a face (`FrameFace`, internal) drawn behind the children, as GroupBox's
  was, so a placed child measures from the frame's top-left and the
  settings panels that used Fieldset stay byte-identical (the legend follows
  `padX`, as a fieldset's does).
- **Canvas / Image / Box ← PictureBox.** No designer widget drew pictures
  that Canvas cannot: the analog-clock and beat-box samples paint on a Canvas
  with `gui/drawing`'s Paint; the tic-tac-toe boards are Boxes.
  `framed.ts` and the internal drawing helper went with it.
- **Shape ← Line.** A Shape's `figure` gains the four line figures
  (`horizontalLine`, `verticalLine`, `diagonalDown`, `diagonalUp`); a Line's
  direction became its figure.
- **Image ← Img.** `lazy()` is the one thing Img added.
- **Segmented ← Tabs + ViewToggle.** `variant`: `tabs`, `pill`, `strip`
  (the tinted tab strip Tabs drew), `subtle`, `icons` (ViewToggle's pair).
- **Badge ← Dot.** `dot(size)` plus `light`/`ring`/`glow`.
- **Table parts.** TableHead/Body/Row/Cell/HeaderCell have private
  constructors; a program makes them through `Table.head()`, `Table.body()`,
  `row()`, `cell(text)` and `headerCell(text)`, so only `Table` is a control.

Visual parity against PR 4: the 36 app windows and 45 `--scenes all`
windows unchanged apart from Spin's random hostname; the Frame consumers
(chirp, executor, internals, machines, settings-display, -network,
-security, -yorenet) 0 of 16 changed after the face rework.

Review follow-ups on PR 5: Segmented's look was constructor-only, so a
Segmented dropped in Wrench (built with no arguments) could never be a strip
or an icon toggle once Tabs and ViewToggle were gone; `variant(v)` is now a
design row that rebuilds the look over the same segments and value
(`TabStripFill`/`TabStripOverflow` gained `dispose`). `Table.head()`/`body()`
make a section again when the cached one was taken out by
`clearChildren`/`replaceChildren`.

## PR 6 — Internal (branch `toolkit-consolidate-internal`, stacked on PR 5)

The seven widgets are used by apps (Wrench, Slide, Solitaire, Hearts, Filer),
so "leave the public surface" could not mean `internal/` (apps may not import
it), `@wren-hidden` (one public API) or a TypeScript-only module. Each became
a system-made handle instead — the class stays public for its methods, its
constructor is private, and what it belongs to makes it:

- **PrintHost** → internal. `Window.printContent` already did the job; Wrench
  prints through its window.
- **DesignSurface** → `Artboard.designSurface()` (made and shown as the
  artboard's surface).
- **WindowFramePreview** → `Artboard.windowFrame()` (wraps the surface and
  follows the frame's insets itself, deleting Wrench's hand wiring); Wrench's
  printouts use the internal maker.
- **CardTableBar / CardTableButton** → `cardTableBar()` (`Cards.cardTableBar()`
  in Wren: handle classes cannot have generated statics yet, and the module
  is the `Cards` service) and `bar.button(label)`.
- **FileTile** → `IconGrid.fileTile(opts, glyph)` (glyph is a parameter: a
  record field may not mix a value with scalars); `IconGrid.iconTile(opts)`
  replaces Wrench's hand-built icon-over-label tile.
- **IconGridLabel** → the desktop's (`sdk/gui/desktop.ts`): desktop icons and
  Filer's list and column rows use it.

The Toolbox went from 115 controls before PR 1 to 74. Visual parity against
main: 4 of 53 windows changed (`--scenes all` over solitaire, hearts, filer,
slide, wrench), all of them dealt card faces, which are random.
