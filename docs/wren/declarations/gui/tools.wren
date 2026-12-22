// import "gui/tools" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ArtboardResizeOptions {
  edges as List(of "right" or "bottom" or "corner") or Null
  min as ArtboardSize or Null
  max as ArtboardSize or Null
  snap as Num or Null
}

record DockFloatRect {
  x as Num
  y as Num
  width as Num
  height as Num
}

record DockLayoutOptions {
  key as String or Null
  persistKey as String or Null
  defaultLayout as DockLayoutValue or Null
  modes as Map(of String, DockLayoutValue) or Null
}

record DockPanelConfig {
  id as String
  title as String
  icon as String or Null
  closable as Bool or Null
  minWidth as Num or Null
  minHeight as Num or Null
}

record DockPanelSpec {
  id as String
  title as String
  icon as String or Null
  content as Widget or Null
  closable as Bool or Null
  minWidth as Num or Null
  minHeight as Num or Null
  headerTools as List(of Widget) or Null
  menu as Menu or Null
}

record DocumentLayoutOptions {
  key as String or Null
  persistKey as String or Null
  tabPosition as "top" or "left" or Null
}

record DocumentLayoutTab {
  id as String
  title as String
  icon as String or Null
  dirty as Bool or Null
  closable as Bool or Null
  tooltip as String or Null
}

record DocumentPlacement {
  after as String or Null
  background as Bool or Null
}

record PropertyGridOptions {
  persistKey as String or Null
}

record ToolPaletteOptions {
  columns as Num or Null
  views as ToolPaletteViews or Null
  label as String or Null
}

record ToolPaletteViews {
  persistKey as String
  initial as "icons" or "list" or Null
}

record WindowFrameStyle {
  border as "sizable" or "fixed" or "dialog" or "tool" or "none" or Null
  active as Bool or Null
  utility as Bool or Null
  close as Bool or Null
  minimize as Bool or Null
  maximize as Bool or Null
  collapse as Bool or Null
  toolbar as WindowFrameToolbar or Null
  document as Bool or Null
  documentIcon as String or Null
}

// The widgets an editor or designer is built from: `PropertyGrid`,
// `ToolPalette`, `DockLayout`, `Artboard`, `WindowFramePreview`…
class Tools {
  // The mode a DockLayout starts in; `defaultLayout` is its default.
  static DOCK_DEFAULT_MODE = "default"

  // The window flags (no titlebar, no resize, …) a look means: mount the real
  // window with them.
  static windowFrameFlags(look as WindowFrameStyle) as WindowFrameFlags

  // A look's frame metrics: how far the chrome reaches past the client on
  // each side.
  static windowFrameInsets(look as WindowFrameStyle) as WindowFrameInsets

  // Close a docked, auto-hidden, or floating panel. An auto-hidden or
  // floating one keeps the anchor it left the tree from, so reopening docks
  // it where it last was docked.
  static closePanel(value as DockLayoutValue, panel as String) as DockLayoutValue

  // The center node: where `DockLayout.center`'s work area sits.
  static dockCenter() as DockTree

  // A whole arrangement from its docked tree; `hidden` panels start closed.
  static dockLayout(root as DockTree) as DockLayoutValue

  // A whole arrangement from its docked tree; `hidden` panels start closed.
  static dockLayout(root as DockTree, hidden as List(of String)) as DockLayoutValue

  // `children` side by side (`x`) or stacked (`y`), with one size each: a
  // panel beside the center in pixels, anything else a weight.
  static dockSplit(axis as "x" or "y", children as List(of DockTree), sizes as List(of Num)) as DockTree

  // A tab group of `panels`, `active` in front (by default the first).
  static dockTabs(panels as List(of String)) as DockTree

  // A tab group of `panels`, `active` in front (by default the first).
  static dockTabs(panels as List(of String), active as String) as DockTree

  // Float `panel` in a tool window at `rect` (screen pixels). A docked panel
  // remembers its slot, as pinning does, so `dockFloating` without a target
  // returns it there; an auto-hidden one keeps the anchor it was pinned from.
  // A floating panel just moves to `rect` and comes to the front.
  static floatPanel(value as DockLayoutValue, panel as String, rect as DockFloatRect) as DockLayoutValue

  // Auto-hide a docked panel into the edge strip on `side` (by default the
  // edge it sits nearest). Its docked position is remembered for
  // `unpinPanel`. An auto-hidden panel moves to `side` when one is given.
  static pinPanel(value as DockLayoutValue, panel as String) as DockLayoutValue

  // Auto-hide a docked panel into the edge strip on `side` (by default the
  // edge it sits nearest). Its docked position is remembered for
  // `unpinPanel`. An auto-hidden panel moves to `side` when one is given.
  static pinPanel(value as DockLayoutValue, panel as String, side as "left" or "right" or "top" or "bottom") as DockLayoutValue
}

// The classic property grid: named rows of values, grouped in categories,
// each value cell its own editor. Give it `sections` (the rows) and `values`
// (by key); it reports every change as an `onEdit` of `{ key, value, phase
// }`.
class PropertyGrid is Widget {
  // An empty grid. `persistKey` stores the name column's width and the
  // description pane's height under that key.
  construct new()

  // An empty grid. `persistKey` stores the name column's width and the
  // description pane's height under that key.
  construct new(opts as PropertyGridOptions)

  // The categories and their rows. Replacing them rebuilds the rows (and
  // disposes the widgets the old sections handed in); a values change does
  // not.
  sections as List(of PropertySection)

  // The categories and their rows. Replacing them rebuilds the rows (and
  // disposes the widgets the old sections handed in); a values change does
  // not.
  sections=(value as List(of PropertySection) or Signal(of List(of PropertySection)) or Computed(of List(of PropertySection)) or (Fn() as List(of PropertySection)))

  // The note shown while it has no properties ("" shows none).
  empty as String

  // The note shown while it has no properties ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The value of each row, by its spec's key. A key the map leaves out shows
  // empty. Every editor updates in place; the rows are not rebuilt.
  values as Map(of String, String or Num or Bool)

  // The value of each row, by its spec's key. A key the map leaves out shows
  // empty. Every editor updates in place; the rows are not rebuilt.
  values=(value as Map(of String, String or Num or Bool) or Signal(of Map(of String, String or Num or Bool)) or Computed(of Map(of String, String or Num or Bool)) or (Fn() as Map(of String, String or Num or Bool)))

  // Each key's default. A row whose value differs is drawn in bold (a key
  // with no default counts as set, as `(Name)` does in VB6). Without defaults
  // nothing is bold.
  defaults as Map(of String, String or Num or Bool) or Null

  // Each key's default. A row whose value differs is drawn in bold (a key
  // with no default counts as set, as `(Name)` does in VB6). Without defaults
  // nothing is bold.
  defaults=(value as Map(of String, String or Num or Bool) or Null or Signal(of Map(of String, String or Num or Bool) or Null) or Computed(of Map(of String, String or Num or Bool) or Null) or (Fn() as Map(of String, String or Num or Bool) or Null))

  // The rows a formula drives (F16 § 5): each shows its binding in place of
  // its editor.
  bound as List(of PropertyBinding)

  // The rows a formula drives (F16 § 5): each shows its binding in place of
  // its editor.
  bound=(value as List(of PropertyBinding) or Signal(of List(of PropertyBinding)) or Computed(of List(of PropertyBinding)) or (Fn() as List(of PropertyBinding)))

  // Keys whose rows render blank because the selection disagrees on them. An
  // edit to a blank row still emits normally, so the caller can apply it to
  // every selected object.
  mixed as List(of String)

  // Keys whose rows render blank because the selection disagrees on them. An
  // edit to a blank row still emits normally, so the caller can apply it to
  // every selected object.
  mixed=(value as List(of String) or Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String)))

  // Selects the row with this key (null for none) without focusing it. A
  // sections rebuild keeps the selection on the same key when that key still
  // exists, so a property stays selected while the inspected object changes —
  // the "sticky" property.
  selectedKey as String or Null

  // Selects the row with this key (null for none) without focusing it. A
  // sections rebuild keeps the selection on the same key when that key still
  // exists, so a property stays selected while the inspected object changes —
  // the "sticky" property.
  selectedKey=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Undo/redo discarded the in-progress digits. The next values push must
  // show the restored document, not the preview those keys would commit
  // again.
  abandonDraft()

  // The categories and their rows. Replacing them rebuilds the rows (and
  // disposes the widgets the old sections handed in); a values change does
  // not.
  sections(list as List(of PropertySection)) as PropertyGrid

  // The sections of rows (`sections`).
  getSections() as List(of PropertySection)

  // The note shown while it has no properties ("" shows none).
  empty(text as String) as PropertyGrid

  // The note shown while it has no properties.
  getEmpty() as String

  // Follows a signal of the note shown while it has no properties (see
  // `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as PropertyGrid

  // Follows a signal of sections (see `sections`).
  bindSections(signal as Signal(of List(of PropertySection)) or Computed(of List(of PropertySection)) or (Fn() as List(of PropertySection))) as PropertyGrid

  // The value of each row, by its spec's key. A key the map leaves out shows
  // empty. Every editor updates in place; the rows are not rebuilt.
  values(values as Map(of String, String or Num or Bool)) as PropertyGrid

  // The values shown, by key (`values`).
  getValues() as Map(of String, String or Num or Bool)

  // Follows a signal of values (see `values`).
  bindValues(signal as Signal(of Map(of String, String or Num or Bool)) or Computed(of Map(of String, String or Num or Bool)) or (Fn() as Map(of String, String or Num or Bool))) as PropertyGrid

  // Each key's default. A row whose value differs is drawn in bold (a key
  // with no default counts as set, as `(Name)` does in VB6). Without defaults
  // nothing is bold.
  defaults() as PropertyGrid

  // Each key's default. A row whose value differs is drawn in bold (a key
  // with no default counts as set, as `(Name)` does in VB6). Without defaults
  // nothing is bold.
  defaults(values as Map(of String, String or Num or Bool)) as PropertyGrid

  // Each key's default (`defaults`), or null where none were given.
  getDefaults() as Map(of String, String or Num or Bool) or Null

  // Follows a signal of defaults (see `defaults`).
  bindDefaults(signal as Signal(of Map(of String, String or Num or Bool)) or Computed(of Map(of String, String or Num or Bool)) or (Fn() as Map(of String, String or Num or Bool))) as PropertyGrid

  // The rows a formula drives (F16 § 5): each shows its binding in place of
  // its editor.
  bound(bindings as List(of PropertyBinding)) as PropertyGrid

  // The rows a formula drives (`bound`), one binding per key.
  getBound() as List(of PropertyBinding)

  // Follows a signal of bindings (see `bound`).
  bindBound(signal as Signal(of List(of PropertyBinding)) or Computed(of List(of PropertyBinding)) or (Fn() as List(of PropertyBinding))) as PropertyGrid

  // Ask the host to edit `key`'s formula (Edit Formula… from a menu).
  editFormula(key as String) as Bool

  // Ask the host to edit `key`'s formula (Edit Formula… from a menu).
  editFormula(key as String, typed as String) as Bool

  // Ask the host to edit `key`'s formula (Edit Formula… from a menu).
  editFormula(key as String, typed as String, preferCustom as Bool) as Bool

  // The answer to `onPickPath`: commits `path` as the row's value, exactly as
  // typing it would (one `commit` edit).
  pathPicked(key as String, path as String) as PropertyGrid

  // The answer to `onEditValue`: commits `value` as the row's value (one
  // `commit` edit).
  valueEdited(key as String, value as String) as PropertyGrid

  // Keys whose rows render blank because the selection disagrees on them. An
  // edit to a blank row still emits normally, so the caller can apply it to
  // every selected object.
  mixed(keys as List(of String)) as PropertyGrid

  // The keys whose rows show blank for a multi-selection's differing values
  // (`mixed`).
  getMixed() as List(of String)

  // Follows a signal of mixed keys (see `mixed`).
  bindMixed(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as PropertyGrid

  // Selects the row with this key (null for none) without focusing it. A
  // sections rebuild keeps the selection on the same key when that key still
  // exists, so a property stays selected while the inspected object changes —
  // the "sticky" property.
  selectedKey() as PropertyGrid

  // Selects the row with this key (null for none) without focusing it. A
  // sections rebuild keeps the selection on the same key when that key still
  // exists, so a property stays selected while the inspected object changes —
  // the "sticky" property.
  selectedKey(key as String) as PropertyGrid

  // The key of the selected row, or null.
  getSelectedKey() as String or Null

  // Follows a signal of the selected key (see `selectedKey`). Pair it with
  // `onSelect` to keep the signal following the user.
  bindSelectedKey(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as PropertyGrid

  // Whether a category is collapsed.
  isCollapsed(sectionId as String) as Bool

  // Collapse or expand a category.
  setCollapsed(sectionId as String, collapsed as Bool) as PropertyGrid

  // The name column's width, in px.
  nameWidth() as Num

  // Set the name column's width (clamped) and persist it.
  setNameWidth(width as Num) as PropertyGrid

  // The name column's width, in pixels (`setNameWidth`; the same as
  // `nameWidth`).
  getNameWidth() as Num

  // Focus a row's editor. With `typed`, a text-shaped editor (text,
  // multiline, number) starts a fresh value from that string — the caret
  // lands after it and a `preview` is emitted, which is what type-to-edit
  // from a designer needs. Returns false when the key has no editable row.
  focusRow(key as String) as Bool

  // Focus a row's editor. With `typed`, a text-shaped editor (text,
  // multiline, number) starts a fresh value from that string — the caret
  // lands after it and a `preview` is emitted, which is what type-to-edit
  // from a designer needs. Returns false when the key has no editable row.
  focusRow(key as String, typed as String) as Bool

  // The host edits a row's formula: a bound cell clicked, `=` typed on the
  // selected row, or `editFormula(key)`.
  onEditFormula(fn as Fn(PropertyFormulaRequest))

  // Report a context press on a property row to the host.
  onRowContext(fn as Fn(PropertyGridRowContextEvent))

  // A value was previewed, committed or cancelled in a row's editor.
  onEdit(fn as Fn(PropertyEdit))

  // A `path` row's "…" button was pressed: open a picker, then hand the
  // chosen path to `pathPicked` (nothing, when the user cancelled). Without a
  // handler, path rows are a plain text field — give it before the sections.
  onPickPath(fn as Fn(PropertyPathRequest))

  // A `dockLayout` row's "…" button (or Enter on the row) was pressed: open
  // an editor, then hand the result to `valueEdited` (nothing, when the user
  // cancelled). Without a handler, such rows are multi-line text — give it
  // before the sections.
  onEditValue(fn as Fn(PropertyValueRequest))

  // The user moved to another row (or a rebuild dropped the selected one:
  // null).
  onSelect(fn as Fn(PropertyGridSelectEvent))
}

// A palette of tools: groups of bevelled icon buttons, laid out N-up, with an
// options area underneath. Selection is value-only: the palette shows the
// tool `value` names and reports a pick with `onPick`; the app decides and
// sets `value` back. Arrow keys move between the buttons.
class ToolPalette is Widget {
  // An empty palette; give it `groups`.
  construct new()

  // An empty palette; give it `groups`.
  construct new(options as ToolPaletteOptions)

  // The buttons, in groups a rule apart. Replacing them rebuilds every
  // button; the value, the toggles and each group's value and visibility are
  // kept by id.
  groups as List(of ToolPaletteGroup)

  // The buttons, in groups a rule apart. Replacing them rebuilds every
  // button; the value, the toggles and each group's value and visibility are
  // kept by id.
  groups=(value as List(of ToolPaletteGroup))

  // The note shown while it has no tools ("" shows none).
  empty as String

  // The note shown while it has no tools ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Shows the palette's own tool `tool` pressed (null: none).
  value as String or Null

  // Shows the palette's own tool `tool` pressed (null: none).
  value=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Lets the user drag a tool out of the palette onto a widget that allows
  // drops (a designer's surface). The drag is the toolkit's own, so its
  // outline follows the pointer, and it carries `{"tool": id}` as its data.
  dragTools as Bool

  // Lets the user drag a tool out of the palette onto a widget that allows
  // drops (a designer's surface). The drag is the toolkit's own, so its
  // outline follows the pointer, and it carries `{"tool": id}` as its data.
  dragTools=(value as Bool)

  // The tool the app keeps armed for repeated use (a designer's "sticky"
  // tool): its button gets a solid accent border. Null for none.
  locked as String or Null

  // The tool the app keeps armed for repeated use (a designer's "sticky"
  // tool): its button gets a solid accent border. Null for none.
  locked=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Shows or hides the options area, its rule included.
  optionsVisible as Bool

  // Shows or hides the options area, its rule included.
  optionsVisible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // The buttons, in groups a rule apart. Replacing them rebuilds every
  // button; the value, the toggles and each group's value and visibility are
  // kept by id.
  groups(list as List(of ToolPaletteGroup)) as ToolPalette

  // The note shown while it has no tools ("" shows none).
  empty(text as String) as ToolPalette

  // The groups of tools (`groups`).
  getGroups() as List(of ToolPaletteGroup)

  // The note shown while it has no tools.
  getEmpty() as String

  // Follows a signal of the note shown while it has no tools (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as ToolPalette

  // Shows the palette's own tool `tool` pressed (null: none).
  value() as ToolPalette

  // Shows the palette's own tool `tool` pressed (null: none).
  value(tool as String) as ToolPalette

  // The palette's active tool, or null.
  getValue() as String or Null

  // Follows a signal of the active tool (see `value`).
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as ToolPalette

  // Lets the user drag a tool out of the palette onto a widget that allows
  // drops (a designer's surface). The drag is the toolkit's own, so its
  // outline follows the pointer, and it carries `{"tool": id}` as its data.
  dragTools() as ToolPalette

  // Lets the user drag a tool out of the palette onto a widget that allows
  // drops (a designer's surface). The drag is the toolkit's own, so its
  // outline follows the pointer, and it carries `{"tool": id}` as its data.
  dragTools(on as Bool) as ToolPalette

  // Whether the tools drag out (`dragTools`).
  isDragTools() as Bool

  // The tool the app keeps armed for repeated use (a designer's "sticky"
  // tool): its button gets a solid accent border. Null for none.
  locked() as ToolPalette

  // The tool the app keeps armed for repeated use (a designer's "sticky"
  // tool): its button gets a solid accent border. Null for none.
  locked(tool as String) as ToolPalette

  // The tool shown as locked, or null.
  getLocked() as String or Null

  // Follows a signal of the locked tool (see `locked`).
  bindLocked(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as ToolPalette

  // Shows `tool` pressed in the `own` group `group` (null: none).
  groupValue(group as String) as ToolPalette

  // Shows `tool` pressed in the `own` group `group` (null: none).
  groupValue(group as String, tool as String) as ToolPalette

  // The pressed tool of the `own` group `group`, or null.
  getGroupValue(group as String) as String or Null

  // Shows or hides the group `group`, its rule included; a hidden group
  // leaves the keyboard order.
  groupVisible(group as String, on as Bool) as ToolPalette

  // Whether the group `group` is shown.
  isGroupVisible(group as String) as Bool

  // Shows the `toggle` item `id` pressed or not.
  toggled(id as String, on as Bool) as ToolPalette

  // Whether the `toggle` item `id` shows pressed.
  isToggled(id as String) as Bool

  // The Icons / List choice as radio items, for the ⋯ menu of the dock panel
  // the palette fills (`DockPanelSpec.menu`): picking one keeps the menu open
  // and moves the mark. Empty without `views`.
  viewMenu() as Menu

  // The area under the tools — size pips, fill modes, a colour and a slider —
  // separated from them by the same rule as a group. Replaces what it held
  // before.
  options(content as Widget) as ToolPalette

  // Shows or hides the options area, its rule included.
  optionsVisible(on as Bool) as ToolPalette

  // Whether the options area is shown (when it has content).
  isOptionsVisible() as Bool

  // Follows a signal of the options area's visibility (see `optionsVisible`).
  bindOptionsVisible(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as ToolPalette

  // A tool was picked — by click or Enter/Space. Re-picking the active tool
  // reports it again; the app decides whether that means anything.
  onPick(fn as Fn(ToolPalettePickEvent))

  // A tool of the palette's own set was double-clicked: the app may keep it
  // armed (`locked`). Reported after the second click's `onPick`.
  onLock(fn as Fn(ToolPaletteLockEvent))

  // A tool of an `own` group was picked.
  onGroupPick(fn as Fn(ToolPaletteGroupPick))

  // An `action` item was pressed.
  onAction(fn as Fn(ToolPaletteActionEvent))

  // A `toggle` item was pressed: the app flips its option and sets `toggled`
  // back.
  onToggle(fn as Fn(ToolPaletteToggleEvent))
}

// A fixed-size work surface (a painting, a form) on a scrollable, sunken
// backdrop, with optional resize handles. The size is the program's: a handle
// drag reports proposals, and the program applies a commit by setting
// `surfaceSize`.
class Artboard is Widget {
  // An empty backdrop; give it a `surface` and a `surfaceSize`.
  construct new()

  // The surface's size: its inner box, without a `surfaceInsets` decoration.
  surfaceSize as ArtboardSize

  // The surface's size: its inner box, without a `surfaceInsets` decoration.
  surfaceSize=(value as ArtboardSize or Signal(of ArtboardSize) or Computed(of ArtboardSize) or (Fn() as ArtboardSize))

  // Space between the backdrop's bevel and the surface's top-left corner, and
  // the scrollable space past its bottom-right corner. Default 1px: Brush's
  // canvas sits right inside the bevel.
  surfaceMargin as Num

  // Space between the backdrop's bevel and the surface's top-left corner, and
  // the scrollable space past its bottom-right corner. Default 1px: Brush's
  // canvas sits right inside the bevel.
  surfaceMargin=(value as Num)

  // A decoration the surface draws around its bound size — a window frame
  // around a form. The bound size, snapping, limits and reported sizes stay
  // the inner box's; the artboard makes room for the decoration and puts the
  // handles and the drag outline on its outer edge.
  surfaceInsets as ArtboardInsets

  // A decoration the surface draws around its bound size — a window frame
  // around a form. The bound size, snapping, limits and reported sizes stay
  // the inner box's; the artboard makes room for the decoration and puts the
  // handles and the drag outline on its outer edge.
  surfaceInsets=(value as ArtboardInsets or Signal(of ArtboardInsets) or Computed(of ArtboardInsets) or (Fn() as ArtboardInsets))

  // The fixed-size work surface. Its box is the bound size (plus any
  // `bindSurfaceInsets` decoration); content that positions itself absolutely
  // resolves against it.
  surface(widget as Widget) as Artboard

  // Makes a designer's surface (an artboard of real widgets the user selects,
  // moves and resizes) and shows it as this artboard's surface.
  designSurface() as DesignSurface

  // Draws an application window's frame around the surface — the chrome real
  // windows wear, as a form designer shows the window a form runs in — and
  // returns the frame to set its look and client size. The artboard makes
  // room for the frame as its look changes; sizes stay the client's.
  windowFrame() as WindowFramePreview

  // The surface's size: its inner box, without a `surfaceInsets` decoration.
  surfaceSize(size as ArtboardSize) as Artboard

  // The surface's size (`surfaceSize`).
  getSurfaceSize() as ArtboardSize

  // Follows a signal with the surface's size.
  bindSurfaceSize(signal as Signal(of ArtboardSize) or Computed(of ArtboardSize) or (Fn() as ArtboardSize)) as Artboard

  // Space between the backdrop's bevel and the surface's top-left corner, and
  // the scrollable space past its bottom-right corner. Default 1px: Brush's
  // canvas sits right inside the bevel.
  surfaceMargin(px as Num) as Artboard

  // The space between the backdrop's bevel and the surface (`surfaceMargin`),
  // in pixels.
  getSurfaceMargin() as Num

  // A decoration the surface draws around its bound size — a window frame
  // around a form. The bound size, snapping, limits and reported sizes stay
  // the inner box's; the artboard makes room for the decoration and puts the
  // handles and the drag outline on its outer edge.
  surfaceInsets(insets as ArtboardInsets) as Artboard

  // The decoration around the surface's bound size (`surfaceInsets`).
  getSurfaceInsets() as ArtboardInsets

  // Follows a signal with the surface's decoration (`surfaceInsets`).
  bindSurfaceInsets(signal as Signal(of ArtboardInsets) or Computed(of ArtboardInsets) or (Fn() as ArtboardInsets)) as Artboard

  // Shows resize handles (`noResize` removes them).
  resizable() as Artboard

  // Shows resize handles (`noResize` removes them).
  resizable(options as ArtboardResizeOptions) as Artboard

  // Removes the resize handles (a read-only view, a fixed size).
  noResize() as Artboard

  // A handle proposed a size (`preview`), let go (`commit`) or was lost
  // (`cancel`, with the starting size).
  onSurfaceResize(fn as Fn(ArtboardResize))
}

// A picture of an application window's frame around one client widget, for a
// designer: the chrome real windows wear, drawn around the designer's
// surface. It is not a window; a press on its titlebar is reported, and
// nothing acts. An `Artboard` makes one around its surface (`windowFrame`).
class WindowFramePreview is Widget {
  // The chrome to draw. A title-only change retitles in place.
  look as WindowFrameLook

  // The chrome to draw. A title-only change retitles in place.
  look=(value as WindowFrameLook or Signal(of WindowFrameLook) or Computed(of WindowFrameLook) or (Fn() as WindowFrameLook))

  // The client box — the window's body size, not its outer size.
  clientSize as WindowFrameClientSize or Null

  // The client box — the window's body size, not its outer size.
  clientSize=(value as WindowFrameClientSize or Signal(of WindowFrameClientSize) or Computed(of WindowFrameClientSize) or (Fn() as WindowFrameClientSize))

  // The chrome to draw. A title-only change retitles in place.
  look(look as WindowFrameLook) as WindowFramePreview

  // The chrome it draws (`look`).
  getLook() as WindowFrameLook

  // Follows a signal with the chrome to draw (`look`).
  bindLook(signal as Signal(of WindowFrameLook) or Computed(of WindowFrameLook) or (Fn() as WindowFrameLook)) as WindowFramePreview

  // The client box — the window's body size, not its outer size.
  clientSize(size as WindowFrameClientSize) as WindowFramePreview

  // The client box's size (`clientSize`), or null where it sizes to its
  // content.
  getClientSize() as WindowFrameClientSize or Null

  // Follows a signal with the client box's size (`clientSize`).
  bindClientSize(signal as Signal(of WindowFrameClientSize) or Computed(of WindowFrameClientSize) or (Fn() as WindowFrameClientSize)) as WindowFramePreview

  // The frame's metrics for the current look (see `windowFrameInsets`).
  getInsets() as WindowFrameInsets

  // The frame's metrics changed with its look (an artboard hosting the
  // picture follows them itself).
  onInsetsChange(fn as Fn(WindowFrameInsets))

  // A press on the titlebar (its buttons included — they do not act).
  onTitlebarPress(fn as Fn(PressSample))

  // A press on the toolbar strip (its buttons included — they do not act):
  // where a designer opens its toolbar's customizer.
  onToolbarPress(fn as Fn(PressSample))
}

// The frame flags a look stands for — pass them to a window's mount so the
// real window and its preview are built from one description.
class WindowFrameFlags {
  // The window has no titlebar.
  noTitlebar as Bool

  // It cannot be resized.
  noResize as Bool

  // It has no close button.
  noClose as Bool

  // It has no minimize button.
  noMinimize as Bool

  // It has no maximize button.
  noMaximize as Bool

  // It has no collapse button.
  noCollapse as Bool

  // A tool window's compact titlebar.
  utility as Bool
}

// Where the chrome sits around the client box, in px. The bottom is 0: the
// frame's bottom rule is drawn over the client's last row, as on a window.
class WindowFrameInsets(of T as WindowFramePreview) {
  // The chrome's width at the left, in pixels.
  left as Num

  // Its height above the client (the titlebar).
  top as Num

  // Its width at the right.
  right as Num

  // Its height below the client.
  bottom as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Dockable panels around one fixed work area, as in an IDE: the user drags a
// panel by its header to dock it beside another, tab it, pin it to an edge or
// float it; closed panels come back from the View menu (`viewMenu`).
class DockLayout is Widget {
  // An empty layout: give it `panel`s and a `center`.
  construct new()

  // An empty layout: give it `panel`s and a `center`.
  construct new(options as DockLayoutOptions)

  // Declares simple named panels for form designers. Programs may refine
  // their titles and icons with `configurePanel` after loading the form.
  panelNames as List(of String)

  // Declares simple named panels for form designers. Programs may refine
  // their titles and icons with `configurePanel` after loading the form.
  panelNames=(value as List(of String))

  // Replaces the current mode's default arrangement. Existing user changes
  // keep their positions; Reset Layout uses this new arrangement.
  defaultLayout as DockLayoutValue

  // Replaces the current mode's default arrangement. Existing user changes
  // keep their positions; Reset Layout uses this new arrangement.
  defaultLayout=(value as DockLayoutValue)

  // A serialized default arrangement for form-designed layouts. The Panels
  // row declares its ids first; the designer can then show this arrangement
  // without running the form's program.
  startupLayout as String

  // A serialized default arrangement for form-designed layouts. The Panels
  // row declares its ids first; the designer can then show this arrangement
  // without running the form's program.
  startupLayout=(value as String)

  // The note shown while it has no panels ("" shows none).
  empty as String

  // The note shown while it has no panels ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Which screen a phone shows first: "panels" (the open panels, as tabs,
  // with a bar forward to the work area) or "center" (the work area, with a
  // bar back to the panels). Set while a phone shows the layout, it moves
  // there. A pick in a panel's list, tree or sidebar goes to the center.
  phonePane as "panels" or "center"

  // Which screen a phone shows first: "panels" (the open panels, as tabs,
  // with a bar forward to the work area) or "center" (the work area, with a
  // bar back to the panels). Set while a phone shows the layout, it moves
  // there. A pick in a panel's list, tree or sidebar goes to the center.
  phonePane=(value as "panels" or "center")

  // The back bar's text over the work area on a phone ("" for the shown
  // panel's title).
  backLabel as String

  // The back bar's text over the work area on a phone ("" for the shown
  // panel's title).
  backLabel=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The work area's name on the phone's forward bar over the panels ("" for
  // the window's title): the folder a mail list shows, say.
  centerLabel as String

  // The work area's name on the phone's forward bar over the panels ("" for
  // the window's title): the folder a mail list shows, say.
  centerLabel=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Switch to a named mode (or back to `DOCK_DEFAULT_MODE`). Each mode keeps
  // its own arrangement; switching moves the live panel content into the
  // other arrangement — content is never rebuilt.
  mode as String

  // Switch to a named mode (or back to `DOCK_DEFAULT_MODE`). Each mode keeps
  // its own arrangement; switching moves the live panel content into the
  // other arrangement — content is never rebuilt.
  mode=(value as String)

  // Declares a panel. The arrangement places it; one it does not name starts
  // closed (View menu, `show`).
  panel(spec as DockPanelSpec) as DockLayout

  // Declares simple named panels for form designers. Programs may refine
  // their titles and icons with `configurePanel` after loading the form.
  panelNames(names as List(of String)) as DockLayout

  // The ids of the panels this layout owns.
  getPanelNames() as List(of String)

  // Updates a declared panel's header and limits without replacing its
  // content.
  configurePanel(spec as DockPanelConfig) as DockLayout

  // The pane of a named panel in a form designer.
  panelSlot(id as String, widget as Widget) as DockLayout

  // The work area in the middle, which never docks or closes.
  center(widget as Widget) as DockLayout

  // Replaces the current mode's default arrangement. Existing user changes
  // keep their positions; Reset Layout uses this new arrangement.
  defaultLayout(value as DockLayoutValue) as DockLayout

  // The current mode's default arrangement, which Reset Layout returns to
  // (`defaultLayout`).
  getDefaultLayout() as DockLayoutValue

  // A serialized default arrangement for form-designed layouts. The Panels
  // row declares its ids first; the designer can then show this arrangement
  // without running the form's program.
  startupLayout(value as String) as DockLayout

  // The serialized default arrangement shown by the form designer.
  getStartupLayout() as String

  // The note shown while it has no panels ("" shows none).
  empty(text as String) as DockLayout

  // The note shown while it has no panels.
  getEmpty() as String

  // Follows a signal of the note shown while it has no panels (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DockLayout

  // The content of panel `id` (the answer to `onPanelNeeded`), replacing what
  // it showed.
  panelContent(id as String, widget as Widget) as DockLayout

  // Lets panels float in tool windows of their own (Float, or a drag out past
  // the layout's edge). Off: there is no Float affordance, and a drag
  // released outside the layout is cancelled. Needs a desktop to mount the
  // windows on.
  floating() as DockLayout

  // Lets panels float in tool windows of their own (Float, or a drag out past
  // the layout's edge). Off: there is no Float affordance, and a drag
  // released outside the layout is cancelled. Needs a desktop to mount the
  // windows on.
  floating(on as Bool) as DockLayout

  // Whether panels may float (`floating`).
  isFloatingEnabled() as Bool

  // Open a panel: reopen a closed one where it last sat, activate a docked
  // one, slide an auto-hidden one out.
  show(id as String) as DockLayout

  // Closes a panel; `show` (or the View menu) reopens it where it was.
  close(id as String) as DockLayout

  // Closes an open panel, shows a closed one.
  toggle(id as String) as DockLayout

  // Brings a panel to the front of its tab group.
  activatePanel(id as String) as DockLayout

  // Auto-hide a docked panel into an edge strip — by default the edge it sits
  // nearest.
  pin(id as String) as DockLayout

  // Auto-hide a docked panel into an edge strip — by default the edge it sits
  // nearest.
  pin(id as String, side as "left" or "right" or "top" or "bottom") as DockLayout

  // Dock an auto-hidden panel back where it was pinned from.
  unpin(id as String) as DockLayout

  // Which screen a phone shows first: "panels" (the open panels, as tabs,
  // with a bar forward to the work area) or "center" (the work area, with a
  // bar back to the panels). Set while a phone shows the layout, it moves
  // there. A pick in a panel's list, tree or sidebar goes to the center.
  phonePane(pane as "panels" or "center") as DockLayout

  // The screen a phone shows: "panels" or "center".
  getPhonePane() as "panels" or "center"

  // The back bar's text over the work area on a phone ("" for the shown
  // panel's title).
  backLabel(text as String) as DockLayout

  // The back bar's text on a phone, as given ("" for the panel's title).
  getBackLabel() as String

  // `backLabel()` that follows a signal.
  bindBackLabel(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DockLayout

  // The work area's name on the phone's forward bar over the panels ("" for
  // the window's title): the folder a mail list shows, say.
  centerLabel(text as String) as DockLayout

  // The work area's name on the phone's forward bar, as given.
  getCenterLabel() as String

  // `centerLabel()` that follows a signal.
  bindCenterLabel(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DockLayout

  // Float a panel in its own tool window at `rect` (desktop pixels) — by
  // default just off where it is docked. Needs `floating`.
  float(id as String) as DockLayout

  // Float a panel in its own tool window at `rect` (desktop pixels) — by
  // default just off where it is docked. Needs `floating`.
  float(id as String, rect as DockFloatRect) as DockLayout

  // Dock a floating or auto-hidden panel back where it came from.
  dock(id as String) as DockLayout

  // Whether a panel is floating in a tool window.
  isFloating(id as String) as Bool

  // Restore the current mode's default arrangement.
  reset() as DockLayout

  // The current mode's arrangement.
  value() as DockLayoutValue

  // The current mode's arrangement as text, the form `startupLayout` takes: a
  // designer that let the user arrange the panels stores it.
  layoutText() as String

  // Switch to a named mode (or back to `DOCK_DEFAULT_MODE`). Each mode keeps
  // its own arrangement; switching moves the live panel content into the
  // other arrangement — content is never rebuilt.
  mode(name as String) as DockLayout

  // The current mode's name.
  getMode() as String

  // The names of user-saved layouts, in save order.
  savedLayouts() as List(of String)

  // The saved layout currently applied, or null once modified or reset.
  activeLayout() as String or Null

  // Save the current arrangement under `name` (overwriting if it exists).
  saveLayout(name as String) as DockLayout

  // Apply a previously saved named layout, moving live panel content without
  // rebuilding it. No-op when `name` is not saved.
  applyLayout(name as String) as DockLayout

  // Delete a saved named layout.
  deleteLayout(name as String) as DockLayout

  // Ready-made "Layouts" submenu: saved layouts (checked when active), Save
  // Layout…, and Delete Layout ▸ — rebuilt as it opens.
  layoutsMenu() as Menu

  // Docked, floating or auto-hidden — true until the panel is closed.
  isPanelVisible(id as String) as Bool

  // The auto-hidden panel currently slid out, or null.
  slidOut() as String or Null

  // Ready-made "View" items, made fresh: the rows of the panels' View
  // commands (one per closable panel, checked while it is docked, tabbed,
  // floating or auto-hidden; choosing it toggles the panel), then Layouts ▸
  // and Reset Layout — for an app's own View menu to include as it opens.
  viewMenuItems() as List(of Menu)

  // The View items as one menu (the Panels▾ button's), rebuilt as it opens.
  viewMenu() as Menu

  // The standard Panels▾ button: an icon menu button (the renderer draws its
  // caret) whose menu is `viewMenu()`, filled as it opens so the checks
  // follow the dock. Every dock app puts it LAST in its status bar, at the
  // trailing edge — never in a toolbar. `shortcut` is the hint its tooltip
  // names, when the app binds a key to show the menu.
  panelsButton() as Button

  // The standard Panels▾ button: an icon menu button (the renderer draws its
  // caret) whose menu is `viewMenu()`, filled as it opens so the checks
  // follow the dock. Every dock app puts it LAST in its status bar, at the
  // trailing edge — never in a toolbar. `shortcut` is the hint its tooltip
  // names, when the app binds a key to show the menu.
  panelsButton(shortcut as String) as Button

  // The arrangement changed: a panel moved, opened, closed, floated, was
  // pinned or resized.
  onLayoutChange(fn as Fn(DockLayoutValue))

  // A panel without `content` is showing for the first time: build it and
  // hand it over with `panelContent(id, widget)`.
  onPanelNeeded(fn as Fn(DockLayoutPanelNeededEvent))

  // A panel dropped onto this layout from another DockLayout sharing its drag
  // key (D6). Called after the panel has been docked here.
  onPanelAdopt(fn as Fn(DockPanelAdoptRequest))
}

// A dock layout's whole arrangement: what `DockLayout` shows and stores.
// Build one with `dockLayout(dockSplit(…))`; `closePanel`, `pinPanel` and
// `floatPanel` derive others from it.
class DockLayoutValue(of T as DockLayout) {
  // The format's version.
  version as Num

  // The docked arrangement.
  root as DockTree

  // Closed panels.
  hidden as List(of String)

  // Where each closed panel returns to, by id.
  lastPosition as Map(of String, DockAnchor)

  // Auto-hidden panels, per edge strip, in strip order.
  autoHide as DockAutoHide

  // Slide-out extent (px) per panel; kept after an unpin.
  autoHideSize as Map(of String, Num)

  // Floating tool windows, in stacking order (last is the most recent), with
  // their screen geometry.
  floating as List(of DockFloating)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One node of a dock arrangement: a split, a tab group, or the center.
class DockTree {
  // What the node is.
  kind as String

  // `x` side by side, `y` stacked.
  axis as "x" or "y" or Null

  // The nodes it lays out.
  children as List(of DockTree) or Null

  // One size per child: pixels for a panel beside the center, else a weight.
  sizes as List(of Num) or Null

  // The panels' ids, in tab order.
  panels as List(of String) or Null

  // The id of the panel in front.
  active as String or Null
}

// An artboard of real widgets, one per item, that the user selects, moves,
// resizes, draws new items on and drops into containers — a designer's
// surface. The app owns the items: every gesture is reported as an `onChange`
// proposal, and the app commits it by giving new `designItems`. Each item's
// widget is asked for when the item first appears (`onItemNeeded` →
// `itemContent`) and kept while the item's id and `contentKey` stay. An
// `Artboard` makes one (`designSurface`) and shows it as its surface.
class DesignSurface is Widget {
  // The artboard's size, in pixels.
  surfaceSize as DesignSize

  // The artboard's size, in pixels.
  surfaceSize=(value as DesignSize or Signal(of DesignSize) or Computed(of DesignSize) or (Fn() as DesignSize))

  // The grid step, in pixels, that gestures snap to (1: none).
  grid as Num

  // The grid step, in pixels, that gestures snap to (1: none).
  grid=(value as Num)

  // Whether gestures snap to the grid step (Alt still bypasses it). Off, the
  // dots can stay visible while moves and resizes land on any pixel.
  snap as Bool

  // Whether gestures snap to the grid step (Alt still bypasses it). Off, the
  // dots can stay visible while moves and resizes land on any pixel.
  snap=(value as Bool)

  // Draws the grid's dots.
  showGrid as Bool

  // Draws the grid's dots.
  showGrid=(value as Bool)

  // The smallest a resize or a new item may make an item, in pixels.
  minItemSize as Num

  // The smallest a resize or a new item may make an item, in pixels.
  minItemSize=(value as Num)

  // The note shown while it has no items ("" shows none).
  empty as String

  // The note shown while it has no items ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The items: one widget each, placed by its rectangle. Give a new list to
  // commit a change; an item keeps its widget while its id and `contentKey`
  // stay.
  designItems as List(of DesignItem)

  // The items: one widget each, placed by its rectangle. Give a new list to
  // commit a change; an item keeps its widget while its id and `contentKey`
  // stay.
  designItems=(value as List(of DesignItem) or Signal(of List(of DesignItem)) or Computed(of List(of DesignItem)) or (Fn() as List(of DesignItem)))

  // Selects the items with these ids (without reporting it).
  selection as List(of String)

  // Selects the items with these ids (without reporting it).
  selection=(value as List(of String) or Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String)))

  // What a press does: select and move (`pointer`), draw a new item
  // (`create`), or hand the pointer to one item's widget (`interact`).
  tool as DesignTool

  // What a press does: select and move (`pointer`), draw a new item
  // (`create`), or hand the pointer to one item's widget (`interact`).
  tool=(value as DesignTool or Signal(of DesignTool) or Computed(of DesignTool) or (Fn() as DesignTool))

  // Shows where a tool held over the surface would land (a drag from a tool
  // palette): a box of the given size at the place `createAt(token, x, y)`
  // would put it — snapped, inside the container under the point and kept
  // within it, or as an insertion line in a row or column. x and y are the
  // point in the surface's own pixels (a DragOver sample's), width and height
  // the size the new item will have; null clears it.
  dropPreview as DesignRect or Null

  // Shows where a tool held over the surface would land (a drag from a tool
  // palette): a box of the given size at the place `createAt(token, x, y)`
  // would put it — snapped, inside the container under the point and kept
  // within it, or as an insertion line in a row or column. x and y are the
  // point in the surface's own pixels (a DragOver sample's), width and height
  // the size the new item will have; null clears it.
  dropPreview=(value as DesignRect)

  // The artboard's size, in pixels.
  surfaceSize(size as DesignSize) as DesignSurface

  // The artboard's size.
  getSurfaceSize() as DesignSize

  // Follows a signal of the artboard's size (see `surfaceSize`).
  bindSurfaceSize(signal as Signal(of DesignSize) or Computed(of DesignSize) or (Fn() as DesignSize)) as DesignSurface

  // The grid step, in pixels, that gestures snap to (1: none).
  grid(step as Num) as DesignSurface

  // The grid step gestures snap to, in pixels.
  getGrid() as Num

  // Whether gestures snap to the grid step (Alt still bypasses it). Off, the
  // dots can stay visible while moves and resizes land on any pixel.
  snap(enabled as Bool) as DesignSurface

  // Whether gestures snap to the grid step.
  isSnap() as Bool

  // Draws the grid's dots.
  showGrid(show as Bool) as DesignSurface

  // Whether the grid's dots are drawn.
  isShowGrid() as Bool

  // The smallest a resize or a new item may make an item, in pixels.
  minItemSize(size as Num) as DesignSurface

  // The smallest a resize or a new item may make an item, in pixels
  // (`minItemSize`).
  getMinItemSize() as Num

  // The note shown while it has no items ("" shows none).
  empty(text as String) as DesignSurface

  // The note shown while it has no items.
  getEmpty() as String

  // Follows a signal of the note shown while it has no items (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DesignSurface

  // The items: one widget each, placed by its rectangle. Give a new list to
  // commit a change; an item keeps its widget while its id and `contentKey`
  // stay.
  designItems(list as List(of DesignItem)) as DesignSurface

  // The items shown.
  getDesignItems() as List(of DesignItem)

  // Follows a signal of the items (see `designItems`).
  bindDesignItems(signal as Signal(of List(of DesignItem)) or Computed(of List(of DesignItem)) or (Fn() as List(of DesignItem))) as DesignSurface

  // The widget of item `id` (the answer to `onItemNeeded`), replacing the one
  // it had. It fills the item's rectangle.
  itemContent(id as String, widget as Widget) as DesignSurface

  // Makes `widget`, a part of item `id`'s content (a split's pane), the
  // container its children with `slot: name` sit in: they are drawn inside
  // it, their x/y in its frame, and a create or move dropped over it lands
  // there (the change carries `slot`). `flow` says the widget lays them out
  // itself (a toolbar), for the drop's insertion line. A child whose slot was
  // not given sits in the item's first. `itemContent` clears an item's slots:
  // give them again for the new content.
  itemSlot(id as String, name as String, widget as Widget) as DesignSurface

  // Makes `widget`, a part of item `id`'s content (a split's pane), the
  // container its children with `slot: name` sit in: they are drawn inside
  // it, their x/y in its frame, and a create or move dropped over it lands
  // there (the change carries `slot`). `flow` says the widget lays them out
  // itself (a toolbar), for the drop's insertion line. A child whose slot was
  // not given sits in the item's first. `itemContent` clears an item's slots:
  // give them again for the new content.
  itemSlot(id as String, name as String, widget as Widget, flow as DesignFlow) as DesignSurface

  // Selects the items with these ids (without reporting it).
  selection(ids as List(of String)) as DesignSurface

  // The selected items' ids, in picking order.
  getSelection() as List(of String)

  // Follows a signal of the selection (see `selection`). Pair it with
  // `onSelectionChange` to keep the signal following the user.
  bindSelection(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as DesignSurface

  // What a press does: select and move (`pointer`), draw a new item
  // (`create`), or hand the pointer to one item's widget (`interact`).
  tool(next as DesignTool) as DesignSurface

  // The current tool.
  getTool() as DesignTool

  // Follows a signal of the tool (see `tool`).
  bindTool(signal as Signal(of DesignTool) or Computed(of DesignTool) or (Fn() as DesignTool)) as DesignSurface

  // Place a tool dropped on this surface at its default size: x and y are in
  // the surface's own pixels (a Drop sample's). It lands where `dropPreview`
  // showed it.
  createAt(token as String, x as Num, y as Num) as Bool

  // Shows where a tool held over the surface would land (a drag from a tool
  // palette): a box of the given size at the place `createAt(token, x, y)`
  // would put it — snapped, inside the container under the point and kept
  // within it, or as an insertion line in a row or column. x and y are the
  // point in the surface's own pixels (a DragOver sample's), width and height
  // the size the new item will have; null clears it.
  dropPreview(preview as DesignRect) as DesignSurface

  // The drop being previewed (see `dropPreview`), or null.
  getDropPreview() as DesignRect or Null

  // `placed()`, with a drag's preview applied: the items it moves or resizes
  // carry the rectangle they show at this moment.
  previewed() as List(of DesignItem)

  // Rings the items that could take what a connect drag carries (its valid
  // targets); `active` is the one under the pointer, drawn brighter. An empty
  // list clears them.
  highlight(ids as List(of String)) as DesignSurface

  // Rings the items that could take what a connect drag carries (its valid
  // targets); `active` is the one under the pointer, drawn brighter. An empty
  // list clears them.
  highlight(ids as List(of String), active as String) as DesignSurface

  // Items as laid out. A child of a flow container carries the rectangle its
  // container measured, in that container's frame; every other item is
  // unchanged. An overlay that hit-tests or positions against the artboard
  // (tab order) uses this — a flowed child's stored x/y is not where it sits.
  placed() as List(of DesignItem)

  // A layer over the surface that takes every press (a designer mode, a
  // tab-order view); null removes it, disposing it.
  overlay() as DesignSurface

  // A layer over the surface that takes every press (a designer mode, a
  // tab-order view); null removes it, disposing it.
  overlay(widget as Widget) as DesignSurface

  // A selected item's resize handle was double-clicked (size to content).
  onHandleDoubleClick(fn as Fn(DesignHandleDoubleClick))

  // An item appeared (or its `contentKey` changed) and has no widget: build
  // it and hand it over with `itemContent(item.id, widget)`.
  onItemNeeded(fn as Fn(DesignItem))

  // The user changed the selection (a click, a Shift-click, a marquee), or an
  // item left and took its id out of it.
  onSelectionChange(fn as Fn(DesignSurfaceSelectionChangeEvent))

  // A gesture proposes a change — a move, a resize, a new item, a drop into a
  // container. Nothing moves until the app gives new `designItems`.
  onChange(fn as Fn(DesignChange))

  // An item was double-clicked (null: the empty surface).
  onActivate(fn as Fn(DesignSurfaceActivateEvent))

  // A press landed outside the `interact` item: leave it.
  onDismiss(fn as Fn(DesignSurfaceDismissEvent))

  // A drag gesture began or ended (an app batches its undo steps).
  onGesture(fn as Fn(DesignSurfaceGestureEvent))

  // The surface was right-clicked, over an item or not.
  onContextMenu(fn as Fn(DesignContextMenu))

  // A drag is previewing: the items it moves or resizes sit where
  // `previewed()` says, not where they are stored (a layer that follows them
  // live — the cords — re-places on it).
  onPreview(fn as Fn(DesignSurfacePreviewEvent))

  // A connect drag (F16 § 8.4): a Ctrl-drag or right-button drag from an
  // item, past the drag threshold, reported as it begins, moves and ends. A
  // Ctrl-click that does not drag selects as a click does; a right-click that
  // does not drag opens the context menu on release.
  onConnect(fn as Fn(DesignConnect))
}

// Document tabs in a grid of groups that split side by side or stacked, as in
// an editor: the app owns the tab list (`tabs`) and every close (a request),
// the layout owns where each tab sits (`value`). A tab dragged to a group's
// edge, or split from its menu, starts a new group; each tab's pane is built
// the first time it shows (`onPaneNeeded` → `paneContent`) and kept, moving
// with its tab, while it is hidden.
class DocumentLayout is Widget {
  // An empty layout. Layouts made with one `key` take each other's tabs
  // (across windows); with a `persistKey` it remembers its arrangement.
  construct new()

  // An empty layout. Layouts made with one `key` take each other's tabs
  // (across windows); with a `persistKey` it remembers its arrangement.
  construct new(options as DocumentLayoutOptions)

  // Shows the tab `id` in its group and gives that group the focus (null:
  // leave things as they are).
  activeTab as String or Null

  // Shows the tab `id` in its group and gives that group the focus (null:
  // leave things as they are).
  activeTab=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Where each group's tab strip sits: `"top"` (horizontal, the default) or
  // `"left"` (vertical along the group's leading edge).
  tabPosition as "top" or "left"

  // Where each group's tab strip sits: `"top"` (horizontal, the default) or
  // `"left"` (vertical along the group's leading edge).
  tabPosition=(value as "top" or "left" or Signal(of "top" or "left") or Computed(of "top" or "left") or (Fn() as "top" or "left"))

  // The drag key this layout was made with.
  key as String or Null // read-only

  // The app's tab records, in any order. Rows are kept by id (reuse a record
  // to keep its row), and where each tab sits is the layout's.
  tabs(list as List(of DocumentLayoutTab)) as DocumentLayout

  // Follows a signal of the tab records (see `tabs`).
  bindTabs(signal as Signal(of List(of DocumentLayoutTab)) or Computed(of List(of DocumentLayoutTab)) or (Fn() as List(of DocumentLayoutTab))) as DocumentLayout

  // Shows the tab `id` in its group and gives that group the focus (null:
  // leave things as they are).
  activeTab() as DocumentLayout

  // Shows the tab `id` in its group and gives that group the focus (null:
  // leave things as they are).
  activeTab(id as String) as DocumentLayout

  // The focused group's shown tab, or null.
  getActiveTab() as String or Null

  // Follows a signal of the focused group's tab (see `activeTab`); the layout
  // writes it back when the user activates a tab or one closes.
  bindActiveTab(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DocumentLayout

  // Where each group's tab strip sits: `"top"` (horizontal, the default) or
  // `"left"` (vertical along the group's leading edge).
  tabPosition(position as "top" or "left") as DocumentLayout

  // Where each group's tab strip sits (`"top"` or `"left"`).
  getTabPosition() as "top" or "left"

  // Follows a signal of where each group's tab strip sits (see
  // `tabPosition`).
  bindTabPosition(signal as Signal(of "top" or "left") or Computed(of "top" or "left") or (Fn() as "top" or "left")) as DocumentLayout

  // The pane of the tab `id` (the answer to `onPaneNeeded`), replacing any it
  // had. The layout keeps it while the tab is hidden or moves.
  paneContent(id as String, widget as Widget) as DocumentLayout

  // Shown in the pane area while there are no tabs.
  emptyState(widget as Widget) as DocumentLayout

  // A widget pinned at the end of the focused group's strip (Terminal's "+").
  trailing() as DocumentLayout

  // A widget pinned at the end of the focused group's strip (Terminal's "+").
  trailing(widget as Widget) as DocumentLayout

  // Where every tab sits now: the groups and the focused one.
  value() as DocumentLayoutValue

  // The groups, depth-first, as menus and commands name them. Read inside a
  // computed or effect, it follows the arrangement.
  groups() as List(of DocumentLayoutGroup)

  // The focused group's tabs, in strip order (Ctrl+Tab cycles these).
  focusedTabs() as List(of String)

  // Every tab the stored arrangement holds (this window's, then its editor
  // windows'); empty when nothing is stored. What is stored is read where the
  // layout is shown, so ask once it is in its window. The app reopens the
  // ones that still exist, then calls `restore()`.
  restoredTabs() as List(of String)

  // Place the reopened tabs as stored, and reopen the stored editor windows
  // once mounted (an `onTearOff` request each). Resolves when every one of
  // their tabs has left this layout for its window, or after ten seconds; a
  // tab no window took by then lands in this grid.
  restore()

  // Place this layout's tabs as `value` arranges them (a restored window).
  arrange(value as DocumentLayoutValue) as DocumentLayout

  // Say where a tab the app is about to add should land: right after `after`,
  // in `after`'s group (else at the end of the focused group), and — with
  // `background` — without taking that group's active tab. Used once, when
  // the tab first appears; a tab added without one joins the focused group
  // and becomes active.
  placeNext(id as String) as DocumentLayout

  // Say where a tab the app is about to add should land: right after `after`,
  // in `after`'s group (else at the end of the focused group), and — with
  // `background` — without taking that group's active tab. Used once, when
  // the tab first appears; a tab added without one joins the focused group
  // and becomes active.
  placeNext(id as String, options as DocumentPlacement) as DocumentLayout

  // Open a new window (through the window host) and move the tab into it.
  moveTabToNewWindow(id as String) as DocumentLayout

  // The live pane for a tab id, once built.
  paneFor(id as String) as Widget or Null

  // Move a tab into a new group on `side` of its own.
  splitTab(id as String, side as "left" or "right" or "top" or "bottom") as DocumentLayout

  // Move a tab to the end of the group `group` (an id from `groups`).
  moveTabToGroup(id as String, group as String) as DocumentLayout

  // Move a tab into the group beside its own (a new one when there is none).
  moveTabToNeighbour(id as String, direction as "left" or "right" or "up" or "down") as DocumentLayout

  // Give the focus to the group beside the focused one.
  focusGroup(direction as "left" or "right" or "up" or "down") as DocumentLayout

  // A tab's right-click menu.
  tabMenu(tab as String) as Menu

  // The tab `id` is shown for the first time and has no pane yet: answer with
  // `paneContent(id, widget)`. Asked once per tab; the pane is kept while the
  // tab is hidden or moves, even to another window.
  onPaneNeeded(fn as Fn(DocumentLayoutPaneNeededEvent))

  // A close REQUEST — the layout never removes a tab itself.
  onClose(fn as Fn(DocumentLayoutCloseEvent))

  // The last tab left the layout.
  onEmpty(fn as Fn(DocumentLayoutEmptyEvent))

  // The user activated a tab (press, drag, menu, command) — fired after its
  // pane is shown, the moment it can measure and focus itself.
  onActivate(fn as Fn(DocumentLayoutActivateEvent))

  // A tab from another window's layout (same key) was dropped here.
  onAdopt(fn as Fn(DocumentAdoptRequest))

  // A tab is torn off into a window of its own (dropped outside every window,
  // Move to New Window, or a stored window reopening): open a window whose
  // DocumentLayout has this one's key and move the tab's record into it —
  // list it there, then drop it here — and its live pane follows, even before
  // that window has shown. Without a handler there is no tear-off and no Move
  // to New Window.
  onTearOff(fn as Fn(DocumentTearOffRequest))

  // A tab's right-click menu is opening: add the program's rows to the
  // request's `menu` (after the layout's own Split, Move and Close).
  onTabMenu(fn as Fn(DocumentTabMenuRequest))

  // A press landed anywhere in the layout — a strip, a pane, a divider — even
  // one a pane consumes (capture phase). An app whose panels follow "the
  // window you are working in" listens here.
  onPress(fn as Fn(DocumentLayoutPressEvent))
}

// One category and the rows under it. `content` is the composition slot for
// the affordances a property row cannot express (an align bar, a row of style
// chips, a button) — not a styling escape hatch.
class PropertySection {
  // Stable identity: a collapsed category stays collapsed across pushes.
  id as String

  // Omitted → the rows sit flush, with no category row.
  label as String or Null

  // Right-hand affordances on the category row (Burst's "+ Add", an effect's
  // move/remove buttons).
  tools as List(of Widget) or Null

  // Its rows, in order.
  specs as List(of PropertySpec) or Null

  // Extra content below the rows, inside the category.
  content as List(of Widget) or Null
}

// A row driven by a formula (a designer's binding, F16 § 5): the grid shows
// it instead of the row's editor — a direction glyph, then `= ` and the
// formula's text — and asks the host to edit it.
class PropertyBinding {
  // The spec key of the row it drives.
  key as String

  // The formula's text, as the user wrote it (no leading `=`).
  formula as String

  // The row writes back to the formula's cell.
  twoWay as Bool or Null

  // Why the formula's last read failed (one line naming the error), when the
  // value shown elsewhere is an older one: the row is dimmed and the reason
  // is its tooltip.
  stale as String or Null
}

// The grid asking its host to edit a row's formula: a click on a bound cell,
// `=` typed on the selected row (`typed`), or Edit Formula…. The bounds are
// the row's value cell, to hang a popover from.
class PropertyFormulaRequest(of T as PropertyGrid) {
  // The row's key: the property whose formula is asked for.
  key as String

  // The value cell's box, where a popover anchors.
  bounds as ScreenBounds

  // A character typed on the selected row that started the edit (`=`), if one
  // did.
  typed as String or Null

  // Start the host editor in its expression mode.
  preferCustom as Bool or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// `preview` fires continuously while a value is being dragged or typed;
// `commit` fires once when the gesture ends (blur, Enter, a picked option);
// `cancel` fires when an editor that can be abandoned was (Escape in a text
// field, the colour or "…" popover dismissed) and carries the value the
// gesture STARTED with, so a caller that has been applying previews can
// restore it.
class PropertyEdit(of T as PropertyGrid) {
  // The key of the row that was edited.
  key as String

  // The value previewed, committed, or restored on cancel.
  value as String or Num or Bool

  // How far the gesture got.
  phase as "preview" or "commit" or "cancel"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A `path` row's "…" asking for a file (`onPickPath`).
class PropertyPathRequest(of T as PropertyGrid) {
  // The row's key: answer with `pathPicked(key, path)`.
  key as String

  // The row's current value, where a picker may start.
  current as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A row the host edits in a window of its own (a `dockLayout` row's "…",
// `onEditValue`).
class PropertyValueRequest(of T as PropertyGrid) {
  // The row's key: answer with `valueEdited(key, value)`.
  key as String

  // The row's current value, where the editor starts.
  current as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A run of buttons; a rule separates it from the group before.
class ToolPaletteGroup {
  // Its buttons, in order.
  items as List(of ToolPaletteItem)

  // Names the group, for `groupVisible` and, with `own`, `groupValue`.
  id as String or Null

  // Its tools are a single-selection set of their own — sub-tools that belong
  // to one tool, like Slide's paint tools under Paint: pressed against
  // `groupValue(id)` and reported by `onGroupPick`. Needs an `id`.
  own as Bool or Null

  // A caption over its buttons, under the rule: whose tools these are
  // (Wrench's Toolbox names each library's UserControls by its pack).
  label as String or Null
}

// A tool of an `own` group was picked (`onGroupPick`).
class ToolPaletteGroupPick(of T as ToolPalette) {
  // The group's id.
  group as String

  // The tool's id.
  tool as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A surface size, in pixels.
class ArtboardSize {
  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num
}

// Fixed decoration the surface draws around its sized box (a window frame
// around a form's client area), in px.
class ArtboardInsets {
  // The decoration left of the box, in pixels.
  left as Num

  // The decoration above the box, in pixels.
  top as Num

  // The decoration right of the box, in pixels.
  right as Num

  // The decoration below the box, in pixels.
  bottom as Num
}

// A proposed surface size and where the drag is.
class ArtboardResize(of T as Artboard) {
  // `preview` while dragging, `commit` on release (possibly the unchanged
  // size), `cancel` — carrying the size the drag started from — when the
  // pointer is lost.
  phase as "preview" or "commit" or "cancel"

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A closed description of a window's chrome. Buttons default to shown and are
// then limited by the border (a `dialog` never shows maximize).
class WindowFrameLook {
  // The text in the titlebar.
  title as String

  // Active windows wear the striped titlebar; inactive ones fade. Default
  // true.
  active as Bool or Null

  // The kind of frame: sizable, fixed, dialog, tool or none.
  border as "sizable" or "fixed" or "dialog" or "tool" or "none" or Null

  // A compact utility titlebar on any border. `tool` implies it.
  utility as Bool or Null

  // Whether the close button shows.
  close as Bool or Null

  // Whether the minimize button shows.
  minimize as Bool or Null

  // Whether the maximize button shows.
  maximize as Bool or Null

  // The roll-up button at the titlebar's right.
  collapse as Bool or Null

  // The window's toolbar, drawn between the titlebar and the client while it
  // has an entry (a real window draws none for an empty one).
  toolbar as WindowFrameToolbar or Null

  // Document title casing and icon.
  document as Bool or Null

  // The document icon beside the title, by name.
  documentIcon as String or Null
}

// A window's client box: its body's size, in pixels.
class WindowFrameClientSize {
  // The body's width, in pixels.
  width as Num

  // The body's height, in pixels.
  height as Num
}

// A panel dropped onto this layout from another DockLayout sharing its drag
// key.
class DockPanelAdoptRequest(of T as DockLayout) {
  // The adopted panel's id.
  panel as String

  // True when this layout took over the source's live panel (it was not
  // previously declared here); false when this layout already declared the
  // panel and docked its own copy while the source closed its copy.
  transferred as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where a closed panel returns to.
class DockAnchor {
  // How it returns: `tab` beside another panel, or `beside` them in a group
  // of its own.
  kind as String

  // The panel it was tabbed with.
  beside as String or Null

  // Its tab position.
  index as Num or Null

  // Every leaf of the neighbouring subtree (panel ids, or DOCK_CENTER).
  of as List(of String) or Null

  // The side of them it sat on.
  side as "left" or "right" or "top" or "bottom" or Null

  // Pixel extent when the slot was a fixed one.
  px as Num or Null

  // Share of the combined extent when the slot was a weight.
  share as Num or Null
}

// The auto-hidden panels on each edge strip, in strip order.
class DockAutoHide {
  // The left strip's panels.
  left as List(of String)

  // The right strip's panels.
  right as List(of String)

  // The top strip's panels.
  top as List(of String)

  // The bottom strip's panels.
  bottom as List(of String)
}

// A panel floating in a tool window, and where.
class DockFloating {
  // The panel's id.
  panel as String

  // The window's left edge, in desktop pixels.
  x as Num

  // The window's top edge, in desktop pixels.
  y as Num

  // The window's width, in pixels.
  width as Num

  // The window's height, in pixels.
  height as Num
}

// A double-click on a selected item's resize handle — Figma's "size to
// content" gesture — for the axes that handle sizes.
class DesignHandleDoubleClick(of T as DesignSurface) {
  // The item's id.
  id as String

  // The handle double-clicked.
  handle as "nw" or "n" or "ne" or "e" or "se" or "s" or "sw" or "w"

  // Whether the handle sizes the width.
  width as Bool

  // Whether the handle sizes the height.
  height as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A right-click on a design surface.
class DesignContextMenu(of T as DesignSurface) {
  // The item under the pointer, or null for the empty surface.
  itemId as String or Null

  // Where the pointer was, in pixels from the left of the window.
  x as Num

  // Where the pointer was, in pixels from the top of the window.
  y as Num

  // The left edge, in pixels.
  left as Num

  // The top edge, in pixels.
  top as Num

  // The right edge, in pixels.
  right as Num

  // The bottom edge, in pixels.
  bottom as Num

  // The widget's rectangle when it happened.
  bounds as Rect

  // The modifier keys held.
  modifiers as EventModifiers

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A connect drag on a design surface (F16 § 8.4): Ctrl-drag or right-drag
// from an item pulls a rope the app binds with. Points are in the surface's
// frame.
class DesignConnect(of T as DesignSurface) {
  // The item the drag started on.
  from as String

  // "begin" once the drag passes the threshold, "move" while it goes, "end"
  // on release, "cancel" when the pointer is lost.
  phase as "begin" or "move" or "end" or "cancel"

  // Where the pointer is, in pixels from the surface's left edge.
  x as Num

  // Where the pointer is, in pixels from the surface's top edge.
  y as Num

  // The item under the pointer (not `from`), or null.
  over as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A tab dropped here from another layout with the same key: the app moves its
// record from `from`'s list to this window's (its pane follows).
class DocumentAdoptRequest(of T as DocumentLayout) {
  // The dropped tab's id.
  tab as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A tab torn off into a window of its own (dropped outside every window, Move
// to New Window, or a stored window reopening): the program opens a window
// holding a DocumentLayout with this one's key and moves `tab`'s record into
// it; the tab's live pane follows on its own. `rect` is the new window's
// frame, in desktop pixels.
class DocumentTearOffRequest(of T as DocumentLayout) {
  // The tab's id.
  tab as String

  // Where the new window goes.
  rect as DocumentWindowRect

  // Reopening a stored window: move every one of `tabs` in (`tab` is the
  // first), then `arrange(value)` the new window's layout.
  restore as DocumentTearOffRestore or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A tab's right-click menu is opening: add the program's own rows to `menu`,
// after the layout's. The menu is live, so rows added a moment later still
// show.
class DocumentTabMenuRequest(of T as DocumentLayout) {
  // The tab's id.
  tab as String

  // The menu that is opening.
  menu as Menu

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where every tab sits: a tree of groups, and the group with the focus.
class DocumentLayoutValue {
  // The value's format: 1.
  version as Num

  // The groups, split side by side or stacked.
  root as DocTree

  // The group new tabs land in and the commands act on.
  focusedGroup as String
}

// One group, for menus and commands.
class DocumentLayoutGroup {
  // The group's id.
  id as String

  // "Group N", by position.
  label as String

  // Its tab ids, in strip order.
  tabs as List(of String)

  // The group's shown tab (null only for the lone empty group).
  active as String or Null
}

// One node of a document arrangement: a split or a group.
class DocTree {
  // What the node is.
  kind as String

  // `x` side by side, `y` stacked.
  axis as "x" or "y" or Null

  // The nodes it lays out.
  children as List(of DocTree) or Null

  // One weight per child.
  sizes as List(of Num) or Null

  // The group's id, stable while it exists.
  id as String or Null

  // Its tab ids, in strip order.
  tabs as List(of String) or Null

  // The shown tab (null only for the lone empty group).
  active as String or Null
}

// One row of a property grid, by `kind`: what it shows and how its value is
// edited.
class PropertySpec {
  // The kind of row: how its value is shown and edited.
  kind as String

  // The smallest value the field takes.
  min as Num or Null

  // The largest value the field takes.
  max as Num or Null

  // The field's step (its arrow keys).
  step as Num or Null

  // The key of the row's value (in `values`, and in its edits).
  key as String

  // The name the row shows.
  label as String

  // Shown in the grid's description pane while the row is selected.
  description as String or Null

  // Spoken row name when the visual label needs surrounding context.
  ariaLabel as String or Null

  // An opt-in value shown as a child of another property row.
  indent as Bool or Null

  // Shows a link button on the selected or hovered row (filled while the row
  // is bound): one press asks the host to edit the row's formula, the same
  // request as `editFormula(key)`. Needs `onEditFormula`.
  bindable as Bool or Null

  // The key the mode dropdown edits.
  modeKey as String or Null

  // The sizing modes on offer (Fixed, Hug, Fill).
  modes as List(of SelectOption) or Null

  // The mode in which the number is editable.
  fixedMode as String or Null

  // The choices on offer.
  options as List(of PropertyOption) or Null

  // A label for "no colour" (clearing commits ""), e.g. "Theme".
  unset as String or Null

  // The formula may be two-way (`↔`): the control writes it back.
  linkable as Bool or Null

  // The faces on offer: the value stored, and the name shown.
  families as List(of SelectOption) or Null

  // The smallest size the editor takes.
  minSize as Num or Null

  // The largest size the editor takes.
  maxSize as Num or Null

  // The icons the row offers, by name.
  icons as List(of String) or Null
}

// One button of a tool palette.
class ToolPaletteItem {
  // Reported by the events; unique across the palette.
  id as String

  // Bare icon name (no `px-` prefix).
  icon as String

  // Tooltip and accessible name.
  label as String

  // Shown in the tooltip as "Label (P)". The app binds the key itself.
  shortcut as String or Null

  // `tool` (the default): one of a single-selection set, shown pressed while
  // it is the value, reported by `onPick`. `action`: a momentary command
  // (Burst's Place image), reported by `onAction`. `toggle`: an on/off option
  // (Burst's Snap), shown pressed while `toggled`, reported by `onToggle`.
  kind as "tool" or "action" or "toggle" or Null

  // With `dragTools`, whether this tool drags out (true by default; a
  // designer's Pointer places nothing, so it does not).
  drags as Bool or Null
}

// A toolbar to draw in the frame: its entries in order and how its buttons
// look.
class WindowFrameToolbar {
  // The strip's entries, left to right.
  entries as List(of WindowFrameToolbarEntry)

  // Icons alone, or icons with their text.
  labels as "icons" or "icons-and-text"
}

// A window's frame, in desktop pixels.
class DocumentWindowRect {
  // Its left edge.
  x as Num

  // Its top edge.
  y as Num

  // Its width.
  width as Num

  // Its height.
  height as Num
}

// A stored window reopening: the tabs it held and how they sat.
class DocumentTearOffRestore {
  // How the window's tabs were arranged.
  value as DocumentLayoutValue

  // Every tab it held, the request's `tab` first.
  tabs as List(of String)
}

// One choice of an `enum` or `segmented` row.
class PropertyOption {
  // Bare icon name (no `px-` prefix): a segmented row's button shows it (its
  // label when there is none). An enum row's dropdown shows the label only.
  icon as String or Null

  // The value the option stands for.
  value as String

  // The text the option shows.
  label as String

  // An icon shown after the label.
  trailingIcon as String or Null

  // Shown dimmed: still picked like any other, but not what the list suggests
  // (a binding source that does not fit its row).
  muted as Bool or Null
}

// One thing on a previewed toolbar.
class WindowFrameToolbarEntry {
  // A command's text (its tooltip, and its caption in the icons-and-text
  // style).
  label as String

  // A command's glyph, or null for none.
  icon as String or Null

  // A command's button, or a separator or space.
  kind as "command" or "separator" or "space" or "flexible-space"
}

// What a PropertyGrid's RowContext event carries.
class PropertyGridRowContextEvent(of T as PropertyGrid) {
  // Report a context press on a property row to the host.
  key as String

  // Report a context press on a property row to the host.
  x as Num

  // Report a context press on a property row to the host.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a PropertyGrid's Select event carries.
class PropertyGridSelectEvent(of T as PropertyGrid) {
  // The user moved to another row (or a rebuild dropped the selected one:
  // null).
  key as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ToolPalette's Pick event carries.
class ToolPalettePickEvent(of T as ToolPalette) {
  // A tool was picked — by click or Enter/Space. Re-picking the active tool
  // reports it again; the app decides whether that means anything.
  tool as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ToolPalette's Lock event carries.
class ToolPaletteLockEvent(of T as ToolPalette) {
  // A tool of the palette's own set was double-clicked: the app may keep it
  // armed (`locked`). Reported after the second click's `onPick`.
  tool as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ToolPalette's Action event carries.
class ToolPaletteActionEvent(of T as ToolPalette) {
  // An `action` item was pressed.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ToolPalette's Toggle event carries.
class ToolPaletteToggleEvent(of T as ToolPalette) {
  // A `toggle` item was pressed: the app flips its option and sets `toggled`
  // back.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DockLayout's PanelNeeded event carries.
class DockLayoutPanelNeededEvent(of T as DockLayout) {
  // A panel without `content` is showing for the first time: build it and
  // hand it over with `panelContent(id, widget)`.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DesignSurface's SelectionChange event carries.
class DesignSurfaceSelectionChangeEvent(of T as DesignSurface) {
  // The user changed the selection (a click, a Shift-click, a marquee), or an
  // item left and took its id out of it.
  ids as List(of String)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DesignSurface's Activate event carries.
class DesignSurfaceActivateEvent(of T as DesignSurface) {
  // An item was double-clicked (null: the empty surface).
  id as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DesignSurface's Dismiss event carries.
class DesignSurfaceDismissEvent(of T as DesignSurface) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DesignSurface's Gesture event carries.
class DesignSurfaceGestureEvent(of T as DesignSurface) {
  // A drag gesture began or ended (an app batches its undo steps).
  phase as "begin" or "end"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DesignSurface's Preview event carries.
class DesignSurfacePreviewEvent(of T as DesignSurface) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DocumentLayout's PaneNeeded event carries.
class DocumentLayoutPaneNeededEvent(of T as DocumentLayout) {
  // The tab `id` is shown for the first time and has no pane yet: answer with
  // `paneContent(id, widget)`. Asked once per tab; the pane is kept while the
  // tab is hidden or moves, even to another window.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DocumentLayout's Close event carries.
class DocumentLayoutCloseEvent(of T as DocumentLayout) {
  // A close REQUEST — the layout never removes a tab itself.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DocumentLayout's Empty event carries.
class DocumentLayoutEmptyEvent(of T as DocumentLayout) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DocumentLayout's Activate event carries.
class DocumentLayoutActivateEvent(of T as DocumentLayout) {
  // The user activated a tab (press, drag, menu, command) — fired after its
  // pane is shown, the moment it can measure and focus itself.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DocumentLayout's Press event carries.
class DocumentLayoutPressEvent(of T as DocumentLayout) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
