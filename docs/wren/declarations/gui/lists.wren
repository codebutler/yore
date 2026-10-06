// import "gui/lists" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record DataTableColumn {
  id as String
  header as String
  sortable as Bool or Null
  resizable as Bool or Null
  width as Num or Null
  minWidth as Num or Null
  maxWidth as Num or Null
  align as "left" or "right" or "center" or Null
}

record DataTableRow {
  id as String
  cells as List(of String or Num or Widget)
  sortKeys as List(of String or Num) or Null
  selected as Bool or Null
  muted as Bool or Null
}

record FileTileBadges {
  isAlias as Bool or Null
  isShared as Bool or Null
  syncing as "up" or "down" or Null
}

record GlyphComposite {
  img as String or Null
  avatarImg as String or Null
  fileImg as String or Null
  base as String or Null
  inside as String or Null
  overlay as String or Null
}

record IconGridKeyInput {
  key as String
  metaKey as Bool or Null
  ctrlKey as Bool or Null
  altKey as Bool or Null
  shiftKey as Bool or Null
}

record IconGridTileOptions {
  id as String
  selected as Bool or Null
  selectable as Bool or Null
  dimmed as Bool or Null
}

record ListRowOptions {
  leading as WidgetNode or Null
  trailing as WidgetNode or Null
  borderBottom as Bool or Null
}

record SelectEntry {
  value as String or Null
  label as String or Null
  trailingIcon as String or Null
  header as String or Null
}

record SelectListItem {
  id as String or Num
  label as String
  leading as WidgetNode or Null
  muted as Bool or Null
  detail as String or Null
  shortcut as String or Null
  marks as List(of Num) or Null
}

record SidebarGroup {
  header as String or Null
  items as List(of SidebarItemSpec)
  extra as Widget or Null
}

record SidebarItemSpec {
  id as String
  label as String or Widget
  count as Num or Null
  trailing as Widget or Null
  disabled as Bool or Null
  stacked as Bool or Null
}

record TreeNode {
  id as String
  label as String
  icon as String or Null
  glyph as TreeNodeGlyph or Null
  count as Num or Null
  children as List(of Map) or Null
  muted as Bool or Null
  toggles as List(of TreeNodeToggle) or Null
  renamable as Bool or Null
  fixed as Bool or Null
  holds as Bool or Null
}

record TreeNodeGlyph {
  base as String or Null
  inside as String or Null
  overlay as String or Null
  img as String or Null
}

record TreeNodeToggle {
  id as String
  icon as String
  offIcon as String or Null
  label as String
  on as Bool
}

record TreeSortOptions {
  topLevel as Bool or Null
}

record VirtualListOptions {
  estimateSize as Num
  overscan as Num or Null
  measureRows as Bool or Null
}

// Lists, pickers and trees: `ListBox`, `ComboBox`, `Select`, `SelectList`,
// `Sidebar`, `FileList`… — the Toolbox's Lists group.
class Lists {
  // The ids of every node with children, at any depth (for a tree opened all
  // the way).
  static treeBranchIds(nodes as List(of TreeNode)) as List(of String)
}

// A table of rows under sortable, resizable, reorderable column headers —
// Filer's list view, Mail's message list. Rows are values (`data`): an id and
// cells. The app keeps the selection (a row's `selected`); clicks and the
// arrow keys report a row through `onRowClick`, Enter and a double-click
// through `onRowDblClick`. `persist(key)` remembers the columns' order,
// widths and sorting.
class DataTable is Box {
  // Makes an empty table (no columns, no rows).
  construct new()

  // The note shown while it has no rows ("" shows none).
  empty as String

  // The note shown while it has no rows ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The note shown while it has no rows ("" shows none).
  empty(text as String) as DataTable

  // The note shown while it has no rows.
  getEmpty() as String

  // Follows a signal of the note shown while it has no rows (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DataTable

  // Sets the columns.
  columns(columns as List(of DataTableColumn)) as DataTable

  // Sets the rows. Widgets in cells of rows that are gone are disposed.
  data(rows as List(of DataTableRow)) as DataTable

  // `data()` that follows a signal.
  bindData(signal as Signal(of List(of DataTableRow)) or Computed(of List(of DataTableRow)) or (Fn() as List(of DataTableRow))) as DataTable

  // Remembers the columns' order, widths and sorting under `key`.
  persist(key as String) as DataTable

  // The app shows a selection through its rows' `selected`: the arrow keys
  // move it (reporting each row through `onRowClick`). Without this they move
  // a cursor ring and Enter opens the row.
  rowSelection() as DataTable

  // The app shows a selection through its rows' `selected`: the arrow keys
  // move it (reporting each row through `onRowClick`). Without this they move
  // a cursor ring and Enter opens the row.
  rowSelection(on as Bool) as DataTable

  // The app's selection takes Shift: Shift+Up/Down/Home/End/PageUp/PageDown
  // report the row with `shift` set, as a Shift-click does, so the app can
  // extend its range from its own anchor. Single-select tables leave Shift
  // chords to the window.
  multiSelect() as DataTable

  // The widget of the row with this id, while it is shown.
  rowWidget(id as String) as Widget or Null

  // The rows' ids in the order shown (sorted).
  visibleRowIds() as List(of String)

  // Runs when a row is clicked, or reached by the arrow keys.
  onRowClick(fn as Fn(DataTableRowClick))

  // Runs when a row is double-clicked, or Enter is pressed on it.
  onRowDblClick(fn as Fn(DataTableRowDblClickEvent))

  // Runs when a row is right-clicked.
  onRowContextMenu(fn as Fn(DataTableRowContext))

  // Runs when the table's empty area is right-clicked.
  onEmptyContextMenu(fn as Fn(DataTableBackgroundContextMenuInfo))

  // A row's widget was built (the table rebuilds its rows when the data,
  // columns or sorting change): style it, or make it a drag source, through
  // `rowWidget(id)`.
  onRowBuilt(fn as Fn(DataTableRowBuiltEvent))
}

// A file in an icon view: its glyph over its name, with the alias, shared and
// syncing badges. Place it in an `IconGrid` tile.
class FileTile is Span {
  // A tile named `title`, with the glyph `spec` (a plain file's when null).
  construct new()

  // A tile named `title`, with the glyph `spec` (a plain file's when null).
  construct new(title as String)

  // A tile named `title`, with the glyph `spec` (a plain file's when null).
  construct new(title as String, spec as String or GlyphComposite)

  // A tile named `title`, with the glyph `spec` (a plain file's when null).
  construct new(title as String, spec as String or GlyphComposite, badges as FileTileBadges)

  // The file's name, under its glyph.
  title as String

  // The file's name, under its glyph.
  title=(value as String)

  // The file's name, under its glyph.
  title(text as String) as FileTile

  // The file's name.
  getTitle() as String

  // A better glyph, once the file's content type is known.
  spec() as FileTile

  // A better glyph, once the file's content type is known.
  spec(value as String or GlyphComposite) as FileTile

  // The syncing badge, and the tooltip naming its direction.
  syncing() as FileTile

  // The syncing badge, and the tooltip naming its direction.
  syncing(value as "up" or "down") as FileTile

  // Edits the name in place (see `IconGridLabel.beginRename`): the new name,
  // or null when the edit was cancelled or changed nothing.
  beginRename() as String or Null
}

// A drop-down list of one-line texts the user picks one of: the same options,
// sorting and selection as a ListBox, shown in a drop-down.
class ComboBox is Widget {
  // Makes a drop-down of those options.
  construct new()

  // Makes a drop-down of those options.
  construct new(options as List(of String))

  // Replaces the options (the selection is cleared).
  options as List(of String)

  // Replaces the options (the selection is cleared).
  options=(value as List(of String))

  // Shows the options in alphabetical order (or, given false, as added).
  sorted as Bool

  // Shows the options in alphabetical order (or, given false, as added).
  sorted=(value as Bool)

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex as Num or Null

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex=(value as Num)

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption as String or Null

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption=(value as String)

  // Replaces the options (the selection is cleared).
  options(options as List(of String)) as ComboBox

  // The options, in the order shown.
  getOptions() as List(of String)

  // How many options there are.
  getOptionCount() as Num

  // The option at an index.
  getOption(index as Num) as String

  // Where an option is, or -1.
  indexOfOption(option as String) as Num

  // Adds an option at the end (where sorting puts it, when sorted).
  addOption(option as String) as ComboBox

  // Inserts an option at an index.
  insertOption(index as Num, option as String) as ComboBox

  // Replaces the option at an index.
  setOption(index as Num, option as String) as ComboBox

  // Removes the option at an index (the selection stays on its option, or
  // clears).
  removeOptionAt(index as Num) as ComboBox

  // Removes every option.
  clearOptions() as ComboBox

  // Shows the options in alphabetical order (or, given false, as added).
  sorted() as ComboBox

  // Shows the options in alphabetical order (or, given false, as added).
  sorted(value as Bool) as ComboBox

  // Whether the options are shown in alphabetical order.
  isSorted() as Bool

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex() as ComboBox

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex(index as Num) as ComboBox

  // Which option is selected, counting from 0; null when none is.
  getSelectedIndex() as Num or Null

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption() as ComboBox

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption(option as String) as ComboBox

  // The selected option's text, or null.
  getSelectedOption() as String or Null

  // The user picked an option: its index (null when the pick cleared it).
  onChange(fn as Fn(ComboBoxChangeEvent))
}

// The files in a folder that match a pattern (`*.txt;*.md`; empty or `*.*`
// lists them all), sorted by name, for the user to pick from. `value` is the
// picked file's name.
class FileList is Widget {
  // Makes a list of the files in a folder that match a pattern.
  construct new()

  // Makes a list of the files in a folder that match a pattern.
  construct new(folder as String)

  // Makes a list of the files in a folder that match a pattern.
  construct new(folder as String, pattern as String)

  // Lists the files in that folder.
  folder as String

  // Lists the files in that folder.
  folder=(value as String)

  // Lists only the files that match (`*.txt;*.md`; `*.*` lists all).
  pattern as String

  // Lists only the files that match (`*.txt;*.md`; `*.*` lists all).
  pattern=(value as String)

  // Selects the file with that name (null: none; a name not listed selects
  // none).
  value as String or Null

  // Selects the file with that name (null: none; a name not listed selects
  // none).
  value=(value as String)

  // Lists the files in that folder.
  folder(path as String) as FileList

  // The folder whose files are listed.
  getFolder() as String

  // Lists only the files that match (`*.txt;*.md`; `*.*` lists all).
  pattern(value as String) as FileList

  // Which files are listed.
  getPattern() as String

  // The names of the files listed, in order.
  getFiles() as List(of String)

  // Selects the file with that name (null: none; a name not listed selects
  // none).
  value() as FileList

  // Selects the file with that name (null: none; a name not listed selects
  // none).
  value(name as String) as FileList

  // The selected file's name, or null.
  getValue() as String or Null

  // Reads the folder again (files added or removed since show up).
  reload() as FileList

  // The user picked a file: its name (null when the pick cleared it).
  onChange(fn as Fn(FileListChangeEvent))

  // The user double-clicked a file: its name.
  onItemDoubleClick(fn as Fn(FileListItemDoubleClickEvent))

  // The folder was read: the names of the files now listed.
  onLoad(fn as Fn(FileListLoadEvent))
}

// The folders from the root down to the open folder, then the folders inside
// it, indented, for the user to open: double-clicking a row opens that
// folder, and `onChange` reports it. Pair it with a FileList by setting the
// list's `folder` from `onChange`.
class FolderList is Widget {
  // Makes a list that opens that folder.
  construct new()

  // Makes a list that opens that folder.
  construct new(folder as String)

  // Opens that folder: its ancestors and the folders inside it are listed.
  folder as String

  // Opens that folder: its ancestors and the folders inside it are listed.
  folder=(value as String)

  // Opens that folder: its ancestors and the folders inside it are listed.
  folder(path as String) as FolderList

  // The open folder.
  getFolder() as String

  // Reads the open folder again (folders added or removed since show up).
  reload() as FolderList

  // The user opened a folder (double-clicked its row): the open folder now.
  onChange(fn as Fn(FolderListChangeEvent))
}

// A list of one-line texts the user picks one of. Options are changed by
// index (`addOption`, `insertOption`, `setOption`, `removeOptionAt`,
// `clearOptions`) or all at once (`options`); `sorted` shows them in
// alphabetical order. The pick is `selectedIndex` (or `selectedOption`, its
// text); `onChange` reports the user's.
class ListBox is Widget {
  // Makes a list of those options.
  construct new()

  // Makes a list of those options.
  construct new(options as List(of String))

  // Replaces the options (the selection is cleared).
  options as List(of String)

  // Replaces the options (the selection is cleared).
  options=(value as List(of String))

  // Shows the options in alphabetical order (or, given false, as added).
  sorted as Bool

  // Shows the options in alphabetical order (or, given false, as added).
  sorted=(value as Bool)

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex as Num or Null

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex=(value as Num)

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption as String or Null

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption=(value as String)

  // Replaces the options (the selection is cleared).
  options(options as List(of String)) as ListBox

  // The options, in the order shown.
  getOptions() as List(of String)

  // How many options there are.
  getOptionCount() as Num

  // The option at an index.
  getOption(index as Num) as String

  // Where an option is, or -1.
  indexOfOption(option as String) as Num

  // Adds an option at the end (where sorting puts it, when sorted).
  addOption(option as String) as ListBox

  // Inserts an option at an index.
  insertOption(index as Num, option as String) as ListBox

  // Replaces the option at an index.
  setOption(index as Num, option as String) as ListBox

  // Removes the option at an index (the selection stays on its option, or
  // clears).
  removeOptionAt(index as Num) as ListBox

  // Removes every option.
  clearOptions() as ListBox

  // Shows the options in alphabetical order (or, given false, as added).
  sorted() as ListBox

  // Shows the options in alphabetical order (or, given false, as added).
  sorted(value as Bool) as ListBox

  // Whether the options are shown in alphabetical order.
  isSorted() as Bool

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex() as ListBox

  // Selects the option at an index (null: none). Raises no change event.
  selectedIndex(index as Num) as ListBox

  // Which option is selected, counting from 0; null when none is.
  getSelectedIndex() as Num or Null

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption() as ListBox

  // Selects the option with that text (null: none). Raises no change event.
  selectedOption(option as String) as ListBox

  // The selected option's text, or null.
  getSelectedOption() as String or Null

  // The user double-clicked an option: its index.
  onItemDoubleClick(fn as Fn(ListBoxItemDoubleClickEvent))

  // The user picked an option: its index (null when the pick cleared it).
  onChange(fn as Fn(ListBoxChangeEvent))
}

// A grid of icon tiles: selection (click, marquee, arrow keys), open and
// right-click. Each tile's content is a widget of the caller's — a
// `FileTile`, or an icon over an `IconGridLabel`.
class IconGrid is Widget {
  // An empty grid.
  construct new()

  // The note shown while it has no tiles ("" shows none).
  empty as String

  // The note shown while it has no tiles ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The width of every tile and of the grid's columns (80 by default).
  tileWidth(px as Num) as IconGrid

  // Adds a tile showing `content`.
  tile(content as Widget, opts as IconGridTileOptions) as IconGrid

  // The tile (the box around its content) with this id, if there is one.
  tileWidget(id as String) as Widget or Null

  // Selects these tiles (and no others); ids that are not selectable tiles
  // are left out.
  value(ids as List(of String)) as IconGrid

  // The selected tiles' ids, in the order they were added.
  selectedIds() as List(of String)

  // Moves the selection with an arrow key to the nearest tile that way; true
  // when the key was one the grid uses.
  handleKey(input as IconGridKeyInput) as Bool

  // Removes every tile.
  clear() as IconGrid

  // The note shown while it has no tiles ("" shows none).
  empty(text as String) as IconGrid

  // The note shown while it has no tiles.
  getEmpty() as String

  // Follows a signal of the note shown while it has no tiles (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as IconGrid

  // The user changed the selection (click, marquee or keys): the selected
  // ids.
  onSelectionChange(fn as Fn(IconGridSelectionChangeEvent))

  // A tile was opened: double-clicked, or tapped on a touch screen.
  onOpen(fn as Fn(IconGridOpenEvent))

  // A tile was right-clicked (it is selected first).
  onTileContextMenu(fn as Fn(IconGridTileContext))

  // The grid's empty area was right-clicked.
  onEmptyContextMenu(fn as Fn(IconGridPoint))
}

// The name under an icon grid tile, editable in place.
class IconGridLabel is Widget {
  // A label showing `text`.
  construct new()

  // A label showing `text`.
  construct new(text as String)

  // Edits the name in place: the label becomes a field until Enter, Escape or
  // a click elsewhere. Resolves with the new name, or null when the edit was
  // cancelled or left the name as it was (the label shows the new name either
  // way; refusing it is the caller's, by setting the text back).
  beginRename() as String or Null
}

// A scrolling single-select list with keyed rows: a row kept by identity
// keeps its widget. One Tab stop: a click focuses the list, and Up/Down/
// Home/End/PageUp/PageDown move the selection through `onChange`, as a click
// does. The list shows `value` as selected; it never changes it itself, so
// the caller writes the pick back.
class SelectList is Widget {
  // Makes a list of those rows.
  construct new()

  // Makes a list of those rows.
  construct new(initial as List(of SelectListItem))

  // Shows the row with that id as selected (null: none).
  value as String or Num or Null

  // Shows the row with that id as selected (null: none).
  value=(value as String or Num or Signal(of String or Num or Null) or Computed(of String or Num or Null) or (Fn() as String or Num or Null))

  // Sets the text shown when there are no rows.
  empty as String

  // Sets the text shown when there are no rows.
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets the rows.
  rows(value as List(of SelectListItem)) as SelectList

  // Follows a signal with the rows.
  bindRows(signal as Signal(of List(of SelectListItem)) or Computed(of List(of SelectListItem)) or (Fn() as List(of SelectListItem))) as SelectList

  // Shows the row with that id as selected (null: none).
  value() as SelectList

  // Shows the row with that id as selected (null: none).
  value(id as String or Num) as SelectList

  // The id of the row shown as selected, or null.
  getValue() as String or Num or Null

  // Follows a signal with the selected row's id.
  bindValue(signal as Signal(of String or Num) or Computed(of String or Num) or (Fn() as String or Num)) as SelectList

  // Sets the text shown when there are no rows.
  empty(text as String) as SelectList

  // The text shown when there are no rows.
  getEmpty() as String

  // Follows a signal with the text shown when there are no rows.
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as SelectList

  // Picks a row when the primary button goes down on it, as desktop list
  // boxes do, instead of on the click: a press that goes on to drag has
  // already picked the row it started on.
  selectOnPress() as SelectList

  // Picks a row when the primary button goes down on it, as desktop list
  // boxes do, instead of on the click: a press that goes on to drag has
  // already picked the row it started on.
  selectOnPress(value as Bool) as SelectList

  // The user picked a row (a click, or a navigation key): its id.
  onChange(fn as Fn(SelectListChangeEvent))

  // The user double-clicked a row: its id (reported from the same click as
  // `onChange`, so a refresh the change causes cannot lose it).
  onItemDoubleClick(fn as Fn(SelectListItemDoubleClickEvent))
}

// A drop-down list: the user picks one of its options.
class Select is Box {
  // Makes a drop-down list of options.
  construct new()

  // Makes a drop-down list of options.
  construct new(entries as List(of SelectEntry))

  // Shows the disclosure chevron (true, the default) or hides it. A dense
  // inspector (PropertyGrid) shows it on the row the user is on and nowhere
  // else.
  caretVisible as Bool

  // Shows the disclosure chevron (true, the default) or hides it. A dense
  // inspector (PropertyGrid) shows it on the row the user is on and nowhere
  // else.
  caretVisible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Picks the option with this value.
  value as String

  // Picks the option with this value.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Open 11px disclosure chevron used by low-emphasis form selectors.
  subtleCaret() as Select

  // Shows the disclosure chevron (true, the default) or hides it. A dense
  // inspector (PropertyGrid) shows it on the row the user is on and nowhere
  // else.
  caretVisible(on as Bool) as Select

  // Whether the disclosure chevron shows.
  isCaretVisible() as Bool

  // Follows a signal with whether the disclosure chevron shows.
  bindCaretVisible(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Select

  // Preserve controls whose historical dropdown used the context-menu
  // presentation.
  popupStyle(value as "select" or "context") as Select

  // Sets the options the list offers.
  options(entries as List(of SelectEntry)) as Select

  // Follows a signal with the options the list offers.
  bindOptions(signal as Signal(of List(of SelectEntry)) or Computed(of List(of SelectEntry)) or (Fn() as List(of SelectEntry))) as Select

  // Picks the option with this value.
  value(value as String) as Select

  // Follows a signal with the picked option.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Select

  // The picked option's value.
  getValue() as String

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as Select

  // The user picked an option: its value.
  onChange(fn as Fn(SelectChangeEvent))
}

// A tree of rows: branches open and close, one row (or, with `multiSelect`,
// several) is selected, and the keyboard walks the visible rows. Rows are
// `TreeNode` values; the selection and what is open are the program's, shown
// with `value`/`values` and `expanded`.
class Tree is Widget {
  // An empty tree.
  construct new()

  // The note shown while it has no items ("" shows none).
  empty as String

  // The note shown while it has no items ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The note shown while it has no items ("" shows none).
  empty(text as String) as Tree

  // The note shown while it has no items.
  getEmpty() as String

  // Follows a signal of the note shown while it has no items (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Tree

  // The top-level rows (each with its own `children`).
  nodes(value as List(of TreeNode)) as Tree

  // The branches that are open (and no others).
  expanded(value as List(of String)) as Tree

  // The selected row. A value that differs from the selection last
  // established (by the app or a click/key) is REVEALED: its collapsed
  // ancestors open — each reported through `onToggle`, like a twisty — and
  // the row scrolls into view if it is not already, now or once the tree is
  // laid out and the node exists. Re-pushing the same value (a refresh, or
  // the app echoing a click) reveals nothing, so it never re-opens a branch
  // the user closed. Never takes focus.
  value() as Tree

  // The selected row. A value that differs from the selection last
  // established (by the app or a click/key) is REVEALED: its collapsed
  // ancestors open — each reported through `onToggle`, like a twisty — and
  // the row scrolls into view if it is not already, now or once the tree is
  // laid out and the node exists. Re-pushing the same value (a refresh, or
  // the app echoing a click) reveals nothing, so it never re-opens a branch
  // the user closed. Never takes focus.
  value(value as String) as Tree

  // Opt in to multi-select (single-select is the default). The selection is
  // the app's: show it with `values()`/`bindValues()` and take proposals from
  // `onSelectionChange` — a click selects one row, Ctrl/Cmd-click toggles
  // one, Shift-click selects the visible range from the anchor (Ctrl/Cmd +
  // Shift adds it); Shift+arrows/Home/End/PageUp/PageDown extend the range,
  // Ctrl/Cmd+arrows move the focus row alone, Space toggles it. `onSelect` is
  // not reported, and Enter is left to `onKeys` and the window. A sortable
  // drag of a selected row moves its selected siblings with it; a `dnd()`
  // drop onto a branch moves every selected row (see `onMove`). Dragging a
  // row that is not selected selects it first, and it moves alone.
  multiSelect() as Tree

  // The multi-selection to show (ids that are not in the tree are ignored).
  // When it changes from outside the tree — the app selected something itself
  // — and no longer holds the focus row, the focus and anchor move to its
  // last id so the next key continues from there, and that row is revealed as
  // `value()` reveals one. The app answering a proposal (a click, a key)
  // reveals nothing.
  values(ids as List(of String)) as Tree

  // Shows a signal's ids as the selection (see `values`).
  bindValues(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as Tree

  // Lets rows be dragged INTO a branch (reported by `onMove`).
  dnd() as Tree

  // Opens one branch.
  expand(id as String) as Tree

  // Start renaming a row (a menu's Rename). False when rename is not enabled,
  // the row is not on screen, or the node opts out.
  beginRename(id as String) as Bool

  // Enable drag-to-reorder among siblings: the drop line sits between rows
  // (the lower half of an open branch lands as its first child). A row marked
  // `fixed` does not move; a drop lands only among the children of a row that
  // `holds` (every row, unless it says otherwise), or at the top level when
  // `topLevel` allows. Distinct from `dnd()`, which drops INTO branches and
  // reports through `onMove`.
  sortable() as Tree

  // Enable drag-to-reorder among siblings: the drop line sits between rows
  // (the lower half of an open branch lands as its first child). A row marked
  // `fixed` does not move; a drop lands only among the children of a row that
  // `holds` (every row, unless it says otherwise), or at the top level when
  // `topLevel` allows. Distinct from `dnd()`, which drops INTO branches and
  // reports through `onMove`.
  sortable(options as TreeSortOptions) as Tree

  // A multi-select tree's proposed selection (a click or key): show it with
  // `values`.
  onSelectionChange(fn as Fn(TreeSelection))

  // A row was selected (single-select): its id, and whether it is a branch.
  onSelect(fn as Fn(TreeSelectEvent))

  // A branch was opened or closed.
  onToggle(fn as Fn(TreeToggleEvent))

  // A row, or the empty area, was right-clicked.
  onContext(fn as Fn(TreeContext))

  // A `dnd()` drop INTO a branch (`targetId`; null = the tree's top level).
  // `sourceId` is the row the drag started on; `ids` is everything that
  // moves, in tree order — `[sourceId]`, unless a `multiSelect()` tree
  // dragged a selected row, when it is every selected row except those inside
  // another selected row (they travel with their parent). One drop is one
  // call.
  onMove(fn as Fn(TreeMoveEvent))

  // Runs for each key pressed while the tree has focus, before its own
  // navigation; `preventDefault()` takes the key.
  onKeys(fn as Fn(TreeKey))

  // A row was opened: a double-click, or Enter on the selected row (after the
  // click Enter already stands for). Registering this takes the double-click
  // from inline rename, which F2 and `beginRename` still start — a tree whose
  // rows open something (a project explorer) wants the double-click for that.
  onActivate(fn as Fn(TreeActivateEvent))

  // Enable inline rename: F2 on the selected row or a double-click swaps its
  // label for a text field. Enter or leaving the field reports the trimmed
  // name (only when it changed); Escape cancels. The report is a REQUEST —
  // the row shows the node's label until `nodes()` says otherwise, so a
  // rejected name simply stays the old one.
  onRename(fn as Fn(TreeRenameEvent))

  // A row toggle was pressed: `on` is the state it asks for.
  onRowToggle(fn as Fn(TreeRowToggleEvent))

  // A `sortable` drag landed: the rows, their new parent and place.
  onReorder(fn as Fn(TreeReorder))
}

// A selectable list row: leading and trailing slots around its content, the
// hover wash, and the selected wash while `selected` (or `bindSelected`) says
// so. A click is its `onClick`.
class ListRow is Box {
  // Makes a row with its slots.
  construct new()

  // Makes a row with its slots.
  construct new(opts as ListRowOptions)
}

// A list of rows the program builds itself: one child per item, laid out top
// to bottom (or left to right), with an empty note while there are none.
// `each` keeps one row per item of a Signal; `rowsSelectable` adds the
// desktop's list selection — a click picks a row, the list is one Tab stop,
// Up/Down/Home/End/PageUp/PageDown move the pick and Enter (or a
// double-click) activates it. The pick is reported by index; the list never
// changes an item.
class Repeater is Widget {
  // Makes an empty list.
  construct new()

  // Which way the rows stack: top to bottom ("column") or left to right
  // ("row").
  direction as "row" or "column"

  // Which way the rows stack: top to bottom ("column") or left to right
  // ("row").
  direction=(value as "row" or "column" or Signal(of "row" or "column") or Computed(of "row" or "column") or (Fn() as "row" or "column"))

  // Sets the note shown while there are no rows.
  empty as String

  // Sets the note shown while there are no rows.
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Whether the user may pick a row: a click picks it, the list becomes one
  // Tab stop, the arrow keys move the pick and Enter activates it.
  rowsSelectable as Bool

  // Whether the user may pick a row: a click picks it, the list becomes one
  // Tab stop, the arrow keys move the pick and Enter activates it.
  rowsSelectable=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves.
  selectedIndex as Num or Null

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves.
  selectedIndex=(value as Num or Signal(of Num or Null) or Computed(of Num or Null) or (Fn() as Num or Null))

  // Which way the rows stack: top to bottom ("column") or left to right
  // ("row").
  direction(value as "row" or "column") as Repeater

  // Which way the rows stack.
  getDirection() as "row" or "column"

  // Follows a signal with the direction.
  bindDirection(signal as Signal(of "row" or "column") or Computed(of "row" or "column") or (Fn() as "row" or "column")) as Repeater

  // Sets the note shown while there are no rows.
  empty(text as String) as Repeater

  // The note shown while there are no rows.
  getEmpty() as String

  // Follows a signal with the note shown while there are no rows.
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Repeater

  // Whether the user may pick a row: a click picks it, the list becomes one
  // Tab stop, the arrow keys move the pick and Enter activates it.
  rowsSelectable() as Repeater

  // Whether the user may pick a row: a click picks it, the list becomes one
  // Tab stop, the arrow keys move the pick and Enter activates it.
  rowsSelectable(value as Bool) as Repeater

  // Whether the user may pick a row.
  isRowsSelectable() as Bool

  // Follows a signal with whether the user may pick a row.
  bindRowsSelectable(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Repeater

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves.
  selectedIndex() as Repeater

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves.
  selectedIndex(index as Num) as Repeater

  // The index of the picked row, or null.
  getSelectedIndex() as Num or Null

  // Follows a signal with the picked row's index.
  bindSelectedIndex(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Repeater

  // Links selectedIndex both ways to a cell (a Signal): the cell drives it,
  // and its SelectionChange writes the cell.
  linkSelectedIndex(cell as Signal(of Num)) as Repeater

  // The user picked a row (a click, or a navigation key), or the picked row
  // left: its index, or null.
  onSelectionChange(fn as Fn(RepeaterSelectionChangeEvent))

  // The user activated a row: Enter on the picked row, or a double-click.
  onItemActivate(fn as Fn(RepeaterItemActivateEvent))
}

// A long list that builds only the rows in view. Give it the rows' keys, in
// order (`keys`); as a row scrolls into view it asks for its widget through
// `onRowNeeded`, and `setRow(key, widget)` answers (at once from TypeScript,
// a moment later from Wren — the row is empty until then). A row keeps its
// widget while its key stays in the list and it stays near the view.
class VirtualList is Widget {
  // Makes an empty list.
  construct new()

  // Makes an empty list.
  construct new(opts as VirtualListOptions)

  // The note shown while it has no rows ("" shows none).
  empty as String

  // The note shown while it has no rows ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets the rows: one key per row, in order. Rows whose key stays keep their
  // widget.
  keys as List(of String)

  // Sets the rows: one key per row, in order. Rows whose key stays keep their
  // widget.
  keys=(value as List(of String) or Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String)))

  // The note shown while it has no rows ("" shows none).
  empty(text as String) as VirtualList

  // The note shown while it has no rows.
  getEmpty() as String

  // Follows a signal of the note shown while it has no rows (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as VirtualList

  // Sets the rows: one key per row, in order. Rows whose key stays keep their
  // widget.
  keys(keys as List(of String)) as VirtualList

  // The rows' keys, in order.
  getKeys() as List(of String)

  // `keys()` that follows a signal.
  bindKeys(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as VirtualList

  // Shows `widget` as the row `key` (replacing and disposing what it showed).
  // A row out of view ignores it.
  setRow(key as String, widget as WidgetNode) as VirtualList

  // Puts row `index` at the top, seeding measured heights (in row order) so
  // wrapped rows keep their place.
  restoreTop(index as Num, heights as List(of Num))

  // Scrolls row `index` to the top; whether the view moved.
  scrollToIndex(index as Num) as Bool

  // The rows built now (in view plus the overscan): `start` up to, not
  // including, `end`.
  visibleRange() as IndexRange

  // Runs when a row comes into view with no widget: answer with `setRow`.
  onRowNeeded(fn as Fn(VirtualListRowRequest))

  // Reports the measured/estimated extent after a collection layout change.
  onContentHeightChange(fn as Fn(VirtualListContentHeightChangeEvent))
}

// A navigation rail of grouped rows (Mail's folders, Beacon's feeds). Its
// `value` is the picked row's id; a pick — even of the row already picked —
// reports it through `onChange`.
class Sidebar is Box {
  // Makes the rail with its groups of rows, none picked.
  construct new()

  // Makes the rail with its groups of rows, none picked.
  construct new(groups as List(of SidebarGroup))

  // Replaces the rows with one per label, in one group (its id is the label).
  itemLabels as List(of String)

  // Replaces the rows with one per label, in one group (its id is the label).
  itemLabels=(value as List(of String))

  // The note shown while it has no rows ("" shows none).
  empty as String

  // The note shown while it has no rows ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Picks the row whose id is `value` (null: none).
  value as String or Null

  // Picks the row whose id is `value` (null: none).
  value=(value as String or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Replaces the rows with one per label, in one group (its id is the label).
  itemLabels(labels as List(of String)) as Sidebar

  // The rows' labels, in order (rows that show a widget are left out).
  getItemLabels() as List(of String)

  // The note shown while it has no rows ("" shows none).
  empty(text as String) as Sidebar

  // The note shown while it has no rows.
  getEmpty() as String

  // Follows a signal of the note shown while it has no rows (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Sidebar

  // Picks the row whose id is `value` (null: none).
  value() as Sidebar

  // Picks the row whose id is `value` (null: none).
  value(value as String) as Sidebar

  // The picked row's id, or null.
  getValue() as String or Null

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Sidebar

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as Sidebar

  // Runs when the user picks a row — the one already picked included — with
  // its id.
  onChange(fn as Fn(SidebarChangeEvent))

  // Runs when a row is right-clicked, with its id and where.
  onItemContextMenu(fn as Fn(SidebarItemContext))
}

// A row was clicked (or reached by the keys): which, and with what modifiers.
class DataTableRowClick(of T as DataTable) {
  // The row's id.
  id as String

  // Shift was held (extend a range).
  shift as Bool

  // Ctrl or Cmd was held (toggle the row).
  ctrlOrMeta as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A row was right-clicked: which, and where.
class DataTableRowContext(of T as DataTable) {
  // The row's id.
  id as String

  // The pointer's x on the page.
  x as Num

  // The pointer's y on the page.
  y as Num

  // The modifier keys held.
  modifiers as EventModifiers

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The table's empty area was right-clicked: where.
class DataTableBackgroundContextMenuInfo(of T as DataTable) {
  // The pointer's x on the page.
  x as Num

  // The pointer's y on the page.
  y as Num

  // The modifier keys held.
  modifiers as EventModifiers

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A right-click on a tile, and where.
class IconGridTileContext(of T as IconGrid) {
  // The tile's id.
  id as String

  // The pointer's x on the page.
  x as Num

  // The pointer's y on the page.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A place on the page.
class IconGridPoint(of T as IconGrid) {
  // Its x.
  x as Num

  // Its y.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A multi-select tree's proposed selection (`multiSelect()`). `values` keeps
// the order the rows were picked in: rows already selected stay where they
// were and new ones are appended (a range runs from the anchor toward the
// focus). `focus` is the row the gesture acted on; `anchor` is where the next
// Shift range starts. The tree shows what `values()` says, so an app that
// refuses or rewrites a proposal simply writes back something else.
class TreeSelection(of T as Tree) {
  // The selected rows, in the order they were picked.
  values as List(of String)

  // The row the gesture acted on.
  focus as String

  // Where the next Shift range starts.
  anchor as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A right-click on a row (or on the tree's empty area: "root"), and where.
class TreeContext(of T as Tree) {
  // What was clicked: a branch, a leaf, or the empty area.
  kind as "branch" or "leaf" or "root"

  // The row's id ("" for the empty area).
  id as String

  // The pointer's x on the page.
  x as Num

  // The pointer's y on the page.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A key pressed while the tree has focus, before its own navigation.
class TreeKey(of T as Tree) {
  // The key ("Delete", "F2", "a"…).
  key as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Takes the key: the tree does not act on it.
  preventDefault()
}

// Where a sibling reorder drop lands: under `parent` (null = the top level)
// at `index` among that parent's children once every moving row is taken out.
// `id` is the row the drag started on; `ids` is the block that moves with it,
// in tree order — just `[id]` unless a multi-select tree dragged a selected
// row, when it is the selected siblings of that row.
class TreeReorder(of T as Tree) {
  // The row the drag started on.
  id as String

  // Every row that moves, in tree order.
  ids as List(of String)

  // The new parent's id; null for the top level.
  parent as String or Null

  // The place among that parent's children, once the moving rows are out.
  index as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A row scrolled into view that has no widget yet: its place and its key.
class VirtualListRowRequest(of T as VirtualList) {
  // The row's position in the list.
  index as Num

  // The row's key.
  key as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A range of rows: start up to (not including) end.
class IndexRange {
  // The first row's index.
  start as Num

  // The index after the last row.
  end as Num
}

// Where a sidebar row was right-clicked: its id and the pointer's position.
class SidebarItemContext(of T as Sidebar) {
  // The row's id.
  id as String

  // The pointer's x on the page.
  clientX as Num

  // The pointer's y on the page.
  clientY as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DataTable's RowDblClick event carries.
class DataTableRowDblClickEvent(of T as DataTable) {
  // Runs when a row is double-clicked, or Enter is pressed on it.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DataTable's RowBuilt event carries.
class DataTableRowBuiltEvent(of T as DataTable) {
  // A row's widget was built (the table rebuilds its rows when the data,
  // columns or sorting change): style it, or make it a drag source, through
  // `rowWidget(id)`.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ComboBox's Change event carries.
class ComboBoxChangeEvent(of T as ComboBox) {
  // The user picked an option: its index (null when the pick cleared it).
  selectedIndex as Num or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FileList's Change event carries.
class FileListChangeEvent(of T as FileList) {
  // The user picked a file: its name (null when the pick cleared it).
  value as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FileList's ItemDoubleClick event carries.
class FileListItemDoubleClickEvent(of T as FileList) {
  // The user double-clicked a file: its name.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FileList's Load event carries.
class FileListLoadEvent(of T as FileList) {
  // The folder was read: the names of the files now listed.
  files as List(of String)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FolderList's Change event carries.
class FolderListChangeEvent(of T as FolderList) {
  // The user opened a folder (double-clicked its row): the open folder now.
  folder as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ListBox's ItemDoubleClick event carries.
class ListBoxItemDoubleClickEvent(of T as ListBox) {
  // The user double-clicked an option: its index.
  index as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ListBox's Change event carries.
class ListBoxChangeEvent(of T as ListBox) {
  // The user picked an option: its index (null when the pick cleared it).
  selectedIndex as Num or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a IconGrid's SelectionChange event carries.
class IconGridSelectionChangeEvent(of T as IconGrid) {
  // The user changed the selection (click, marquee or keys): the selected
  // ids.
  ids as List(of String)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a IconGrid's Open event carries.
class IconGridOpenEvent(of T as IconGrid) {
  // A tile was opened: double-clicked, or tapped on a touch screen.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a SelectList's Change event carries.
class SelectListChangeEvent(of T as SelectList) {
  // The user picked a row (a click, or a navigation key): its id.
  id as String or Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a SelectList's ItemDoubleClick event carries.
class SelectListItemDoubleClickEvent(of T as SelectList) {
  // The user double-clicked a row: its id (reported from the same click as
  // `onChange`, so a refresh the change causes cannot lose it).
  id as String or Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Select's Change event carries.
class SelectChangeEvent(of T as Select) {
  // The user picked an option: its value.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Tree's Select event carries.
class TreeSelectEvent(of T as Tree) {
  // A row was selected (single-select): its id, and whether it is a branch.
  id as String

  // A row was selected (single-select): its id, and whether it is a branch.
  kind as "branch" or "leaf"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Tree's Toggle event carries.
class TreeToggleEvent(of T as Tree) {
  // A branch was opened or closed.
  id as String

  // A branch was opened or closed.
  expanded as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Tree's Move event carries.
class TreeMoveEvent(of T as Tree) {
  // A `dnd()` drop INTO a branch (`targetId`; null = the tree's top level).
  // `sourceId` is the row the drag started on; `ids` is everything that
  // moves, in tree order — `[sourceId]`, unless a `multiSelect()` tree
  // dragged a selected row, when it is every selected row except those inside
  // another selected row (they travel with their parent). One drop is one
  // call.
  sourceId as String

  // A `dnd()` drop INTO a branch (`targetId`; null = the tree's top level).
  // `sourceId` is the row the drag started on; `ids` is everything that
  // moves, in tree order — `[sourceId]`, unless a `multiSelect()` tree
  // dragged a selected row, when it is every selected row except those inside
  // another selected row (they travel with their parent). One drop is one
  // call.
  targetId as String or Null

  // A `dnd()` drop INTO a branch (`targetId`; null = the tree's top level).
  // `sourceId` is the row the drag started on; `ids` is everything that
  // moves, in tree order — `[sourceId]`, unless a `multiSelect()` tree
  // dragged a selected row, when it is every selected row except those inside
  // another selected row (they travel with their parent). One drop is one
  // call.
  ids as List(of String)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Tree's Activate event carries.
class TreeActivateEvent(of T as Tree) {
  // A row was opened: a double-click, or Enter on the selected row (after the
  // click Enter already stands for). Registering this takes the double-click
  // from inline rename, which F2 and `beginRename` still start — a tree whose
  // rows open something (a project explorer) wants the double-click for that.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Tree's Rename event carries.
class TreeRenameEvent(of T as Tree) {
  // Enable inline rename: F2 on the selected row or a double-click swaps its
  // label for a text field. Enter or leaving the field reports the trimmed
  // name (only when it changed); Escape cancels. The report is a REQUEST —
  // the row shows the node's label until `nodes()` says otherwise, so a
  // rejected name simply stays the old one.
  id as String

  // Enable inline rename: F2 on the selected row or a double-click swaps its
  // label for a text field. Enter or leaving the field reports the trimmed
  // name (only when it changed); Escape cancels. The report is a REQUEST —
  // the row shows the node's label until `nodes()` says otherwise, so a
  // rejected name simply stays the old one.
  name as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Tree's RowToggle event carries.
class TreeRowToggleEvent(of T as Tree) {
  // A row toggle was pressed: `on` is the state it asks for.
  id as String

  // A row toggle was pressed: `on` is the state it asks for.
  toggle as String

  // A row toggle was pressed: `on` is the state it asks for.
  on as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Repeater's SelectionChange event carries.
class RepeaterSelectionChangeEvent(of T as Repeater) {
  // The user picked a row (a click, or a navigation key), or the picked row
  // left: its index, or null.
  selectedIndex as Num or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Repeater's ItemActivate event carries.
class RepeaterItemActivateEvent(of T as Repeater) {
  // The user activated a row: Enter on the picked row, or a double-click.
  index as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a VirtualList's ContentHeightChange event carries.
class VirtualListContentHeightChangeEvent(of T as VirtualList) {
  // Reports the measured/estimated extent after a collection layout change.
  height as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Sidebar's Change event carries.
class SidebarChangeEvent(of T as Sidebar) {
  // Runs when the user picks a row — the one already picked included — with
  // its id.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
