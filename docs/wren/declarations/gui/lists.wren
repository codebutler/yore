// import "gui/lists" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record DataTableDesign {
  source as "static" or "items"
  persistKey as String or Null
  columns as List(of DataTableDesignColumn)
  rows as List(of DataTableDesignRow)
}

record DataTableDesignColumn {
  id as String
  header as String
  cell as String or Null
  sort as String or Null
  width as Num
  align as "left" or "right" or "center"
  sortable as Bool
  valueType as "text" or "number" or Null
  template as Bool or Null
}

record DataTableDesignRow {
  id as String
  cells as Map(of String, String or Num)
}

record GlyphComposite {
  img as String or Null
  avatarImg as String or Null
  fileImg as String or Null
  base as String or Null
  inside as String or Null
  overlay as String or Null
}

record IconGridFileTileOptions {
  title as String
  id as String
  selected as Bool or Null
  selectable as Bool or Null
  dimmed as Bool or Null
  isAlias as Bool or Null
  isShared as Bool or Null
  syncing as "up" or "down" or Null
}

record IconGridIconTileOptions {
  icon as String
  label as String
  id as String
  selected as Bool or Null
  selectable as Bool or Null
  dimmed as Bool or Null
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

record ListVirtualOptions {
  estimateSize as Num
  overscan as Num or Null
  measureRows as Bool or Null
}

record RepeaterKeySample {
  key as String
  shift as Bool
  alt as Bool
  ctrl as Bool
  meta as Bool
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
  check as "on" or "off" or "mixed" or Null
  checkDisabled as Bool or Null
  detail as String or Null
  tooltip as String or Null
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

// Lists, pickers and trees: `ListView`, `Select`, `Sidebar`, `FileList`… —
// the Toolbox's Lists group.
class Lists {
  // Above this many rows a list windows itself: only the rows near the view
  // are built (below it every row is, laid out in flow).
  static AUTO_VIRTUAL_ROWS = 400

  // The ids of every node with children, at any depth (for a tree opened all
  // the way).
  static treeBranchIds(nodes as List(of TreeNode)) as List(of String)

  // The state a branch shows over `children`: "on" when every row with a
  // checkbox that can be changed (at any depth, leaves only) is on, "off"
  // when none is, else "mixed". A branch with no such rows is "off".
  static treeCheckState(children as List(of TreeNode)) as "on" or "off" or "mixed"

  // What checking the row `id` (at any depth in `nodes`) sets: the row itself
  // when it is a leaf, else the rows under it with a checkbox that can be
  // changed (leaves only); none when there is no such row. A program whose
  // branches stand for their rows applies `onCheck` to these.
  static treeCheckTargets(nodes as List(of TreeNode), id as String) as List(of String)
}

// Miller columns: a row of lists, each the contents of the branch picked in
// the list before it. The program sets the stack with `columns`, marks what
// is chosen with `selectedItems`, and hears presses (`onItemPress`). The
// branches on the way to the last column stay highlighted.
class ColumnBrowser is Widget {
  // An empty browser.
  construct new()

  // The width of every column (200 by default).
  columnWidth as Num

  // The width of every column (200 by default).
  columnWidth=(value as Num)

  // Sets the stack of columns, left to right (null: none). A column whose id
  // stays where it was keeps its rows and scroll; it is filled again only
  // when its items or error change (new icons alone are drawn in place). A
  // new last column scrolls into view.
  columns as List(of ColumnBrowserColumn)

  // Sets the stack of columns, left to right (null: none). A column whose id
  // stays where it was keeps its rows and scroll; it is filled again only
  // when its items or error change (new icons alone are drawn in place). A
  // new last column scrolls into view.
  columns=(value as List(of ColumnBrowserColumn) or Null or Signal(of List(of ColumnBrowserColumn) or Null) or Computed(of List(of ColumnBrowserColumn) or Null) or (Fn() as List(of ColumnBrowserColumn) or Null))

  // Marks the chosen entries (highlighted, like the open branches).
  selectedItems as List(of String)

  // Marks the chosen entries (highlighted, like the open branches).
  selectedItems=(value as List(of String) or Null or Signal(of List(of String) or Null) or Computed(of List(of String) or Null) or (Fn() as List(of String) or Null))

  // The entry the arrow keys move from (null: none yet).
  focusedItem as String or Null

  // The entry the arrow keys move from (null: none yet).
  focusedItem=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Lets the browser work its own keys while it has the focus: the arrows,
  // Home, End, Page Up, Page Down and typing a name move from the focused
  // entry (`onFocusRequest`), and Enter opens it, as a double-click does
  // (`onItemPress` with a `clickCount` of 2). The browser is then one stop of
  // the Tab key. Off by default, for a program that passes the keys on itself
  // (`handleKey`).
  arrowKeys as Bool

  // Lets the browser work its own keys while it has the focus: the arrows,
  // Home, End, Page Up, Page Down and typing a name move from the focused
  // entry (`onFocusRequest`), and Enter opens it, as a double-click does
  // (`onItemPress` with a `clickCount` of 2). The browser is then one stop of
  // the Tab key. Off by default, for a program that passes the keys on itself
  // (`handleKey`).
  arrowKeys=(value as Bool)

  // The width of every column (200 by default).
  columnWidth(px as Num) as ColumnBrowser

  // The width of every column, in pixels.
  getColumnWidth() as Num

  // Sets the stack of columns, left to right (null: none). A column whose id
  // stays where it was keeps its rows and scroll; it is filled again only
  // when its items or error change (new icons alone are drawn in place). A
  // new last column scrolls into view.
  columns() as ColumnBrowser

  // Sets the stack of columns, left to right (null: none). A column whose id
  // stays where it was keeps its rows and scroll; it is filled again only
  // when its items or error change (new icons alone are drawn in place). A
  // new last column scrolls into view.
  columns(value as List(of ColumnBrowserColumn)) as ColumnBrowser

  // Follows a signal of the stack of columns (see `columns`).
  bindColumns(signal as Signal(of List(of ColumnBrowserColumn)) or Computed(of List(of ColumnBrowserColumn)) or (Fn() as List(of ColumnBrowserColumn))) as ColumnBrowser

  // The stack of columns.
  getColumns() as List(of ColumnBrowserColumn)

  // Marks the chosen entries (highlighted, like the open branches).
  selectedItems() as ColumnBrowser

  // Marks the chosen entries (highlighted, like the open branches).
  selectedItems(ids as List(of String)) as ColumnBrowser

  // Follows a signal of the chosen entries (see `selectedItems`).
  bindSelectedItems(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as ColumnBrowser

  // The chosen entries (`selectedItems`).
  getSelectedItems() as List(of String)

  // The entry the arrow keys move from (null: none yet).
  focusedItem() as ColumnBrowser

  // The entry the arrow keys move from (null: none yet).
  focusedItem(id as String) as ColumnBrowser

  // Follows a signal of the entry the arrow keys move from (see
  // `focusedItem`).
  bindFocusedItem(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as ColumnBrowser

  // The entry the arrow keys move from.
  getFocusedItem() as String or Null

  // Lets the browser work its own keys while it has the focus: the arrows,
  // Home, End, Page Up, Page Down and typing a name move from the focused
  // entry (`onFocusRequest`), and Enter opens it, as a double-click does
  // (`onItemPress` with a `clickCount` of 2). The browser is then one stop of
  // the Tab key. Off by default, for a program that passes the keys on itself
  // (`handleKey`).
  arrowKeys() as ColumnBrowser

  // Lets the browser work its own keys while it has the focus: the arrows,
  // Home, End, Page Up, Page Down and typing a name move from the focused
  // entry (`onFocusRequest`), and Enter opens it, as a double-click does
  // (`onItemPress` with a `clickCount` of 2). The browser is then one stop of
  // the Tab key. Off by default, for a program that passes the keys on itself
  // (`handleKey`).
  arrowKeys(on as Bool) as ColumnBrowser

  // Whether the browser works its own keys (`arrowKeys`).
  isArrowKeys() as Bool

  // Moves with an arrow key from the focused entry: Up and Down within its
  // column, Right into the column it opened, Left back to its branch. True
  // when the key was one the browser uses.
  handleKey(input as IconGridKeyInput) as Bool

  // Scrolls an entry's row into view.
  revealItem(id as String) as ColumnBrowser

  // The row showing an entry, once built (a program wires file drags on it).
  itemWidget(id as String) as Widget or Null

  // The column showing a branch (a program makes it a drop target).
  columnWidget(id as String) as Widget or Null

  // Fills each row as the program's own: the browser hands it the row
  // (`e.row`) and the entry it shows. The browser draws the chevron, the
  // highlight and the muted dimming; without a handler a row shows its label.
  onRowNeeded(fn as Fn(ColumnBrowserRowRequest))

  // The user pressed an entry (`e.clickCount` 2 for a double-click).
  onItemPress(fn as Fn(ColumnBrowserItemPress))

  // The user pressed a column's empty space: the id of its branch.
  onColumnPress(fn as Fn(ColumnBrowserColumnPressEvent))

  // The user right-clicked an entry, a column or past the last column.
  onContextMenu(fn as Fn(ColumnBrowserContext))

  // An arrow key moved to an entry (`handleKey`); the program focuses it.
  onFocusRequest(fn as Fn(ColumnBrowserFocusRequestEvent))
}

// A table of rows under sortable, resizable, reorderable column headers —
// Filer's list view, Mail's message list. Rows are values (`data`): an id and
// cells. The app keeps the selection (a row's `selected`), or the table keeps
// one pick by row id (`selectedKey`, `onSelectionChange`); `items` fills it
// from a list, one row value per item. Clicks and the arrow keys report a row
// through `onRowClick`, Enter and a double-click through `onRowDblClick`.
// `persist(key)` remembers the columns' order, widths and sorting. Past 400
// rows only the rows near the view exist (`rowWidget` and `onRowBuilt` cover
// those), so a printed long table shows only them.
class DataTable is Widget {
  // Makes an empty table (no columns, no rows).
  construct new()

  // The item whose row is picked (null: none), of the rows `items` keeps;
  // setting it picks the row holding that item.
  selectedItem as Any

  // The item whose row is picked (null: none), of the rows `items` keeps;
  // setting it picks the row holding that item.
  selectedItem=(value as Any or Signal(of Any) or Computed(of Any) or (Fn() as Any))

  // The note shown while it has no rows ("" shows none).
  empty as String

  // The note shown while it has no rows ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets the columns.
  columns as List(of DataTableColumn)

  // Sets the columns.
  columns=(value as List(of DataTableColumn))

  // Sets the rows. Widgets in cells of rows that are gone are disposed.
  data as List(of DataTableRow)

  // Sets the rows. Widgets in cells of rows that are gone are disposed.
  data=(value as List(of DataTableRow) or Signal(of List(of DataTableRow)) or Computed(of List(of DataTableRow)) or (Fn() as List(of DataTableRow)))

  // Picks the row with this id (null: none), as a click would, and keeps the
  // pick: the row shows selected whatever its own `selected` says, the pick
  // follows its id through new data (new data without it drops it, reported
  // as null), and a click or the arrow keys pick (reported through
  // `onSelectionChange`). A pick made here is not reported.
  selectedKey as String or Null

  // Picks the row with this id (null: none), as a click would, and keeps the
  // pick: the row shows selected whatever its own `selected` says, the pick
  // follows its id through new data (new data without it drops it, reported
  // as null), and a click or the arrow keys pick (reported through
  // `onSelectionChange`). A pick made here is not reported.
  selectedKey=(value as String or Null)

  // The app shows a selection through its rows' `selected`: the arrow keys
  // move it (reporting each row through `onRowClick`). Without this they move
  // a cursor ring and Enter opens the row.
  rowSelection as Bool

  // The app shows a selection through its rows' `selected`: the arrow keys
  // move it (reporting each row through `onRowClick`). Without this they move
  // a cursor ring and Enter opens the row.
  rowSelection=(value as Bool)

  // The note shown while it has no rows ("" shows none).
  empty(text as String) as DataTable

  // The note shown while it has no rows.
  getEmpty() as String

  // Follows a signal of the note shown while it has no rows (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as DataTable

  // Sets the columns.
  columns(columns as List(of DataTableColumn)) as DataTable

  // The columns (`columns`).
  getColumns() as List(of DataTableColumn)

  // Sets the rows. Widgets in cells of rows that are gone are disposed.
  data(rows as List(of DataTableRow)) as DataTable

  // The rows (`data`).
  getData() as List(of DataTableRow)

  // `data()` that follows a signal.
  bindData(signal as Signal(of List(of DataTableRow)) or Computed(of List(of DataTableRow)) or (Fn() as List(of DataTableRow))) as DataTable

  // Lays the table out as a designer stores it: its columns, the key they are
  // kept under and, for a static table, its rows (a column whose `valueType`
  // is "number" gives numbers). An items table keeps its rows: a program
  // fills them in.
  design(spec as DataTableDesign) as DataTable

  // Picks the row with this id (null: none), as a click would, and keeps the
  // pick: the row shows selected whatever its own `selected` says, the pick
  // follows its id through new data (new data without it drops it, reported
  // as null), and a click or the arrow keys pick (reported through
  // `onSelectionChange`). A pick made here is not reported.
  selectedKey() as DataTable

  // Picks the row with this id (null: none), as a click would, and keeps the
  // pick: the row shows selected whatever its own `selected` says, the pick
  // follows its id through new data (new data without it drops it, reported
  // as null), and a click or the arrow keys pick (reported through
  // `onSelectionChange`). A pick made here is not reported.
  selectedKey(key as String) as DataTable

  // The id of the picked row (see `selectedKey`), or null.
  getSelectedKey() as String or Null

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

  // Whether the app shows the selection through its rows (`rowSelection`).
  isRowSelection() as Bool

  // The app's selection takes Shift: Shift+Up/Down/Home/End/PageUp/PageDown
  // report the row with `shift` set, as a Shift-click does, so the app can
  // extend its range from its own anchor. Single-select tables leave Shift
  // chords to the window.
  multiSelect() as DataTable

  // The widget of the row with this id, while it is shown.
  rowWidget(id as String) as Widget or Null

  // The rows' ids in the order shown (sorted).
  visibleRowIds() as List(of String)

  // The row widgets that exist now, in the order shown (sorted): every row,
  // or past 400 rows the ones near the view (`visibleRange`).
  getRowWidgets() as List(of Widget)

  // Where the rows that exist now are, in the order shown: rows `start` up to
  // (not including) `end`.
  visibleRange() as DataTableRowRange

  // Keeps one row per item of a List (or a Signal, Computed or Fn holding
  // one): render gives an item's row as a value (a Map of the row's fields),
  // and every row goes to data with the item's key as its id, kept as long as
  // the item is (by identity) wherever it moves.
  items(of T)(source as List(of T) or Signal(of List(of T)) or Computed(of List(of T)) or (Fn() as List(of T)), render as Fn(T, Num)) as DataTable

  // Links selectedItem both ways to a cell (a Signal): the cell picks the row
  // holding its item, a pick (the user's, or one made in code with
  // selectedKey) writes the row's item, and an item that leaves the list
  // clears the cell.
  linkSelectedItem(cell as Signal(of Any)) as DataTable

  // Follows a Signal, Computed or Fn with the picked item: the row holding it
  // is picked (none when the list does not hold it).
  bindSelectedItem(source as Signal(of Any) or Computed(of Any) or (Fn() as Any)) as DataTable

  // Fills a column's cells (a column whose cells are requested): render makes
  // the widget the cell of an item's row shows, built when the table shows
  // the row and kept, by the item's identity, until the row leaves.
  cells(of T)(column as String, render as Fn(T, Num)) as DataTable

  // The user picked a row (a click, or the arrow keys): its id. The table
  // keeps the pick from then on (see `selectedKey`).
  onSelectionChange(fn as Fn(DataTableSelectionChangeEvent))

  // Runs when a row is clicked, or reached by the arrow keys.
  onRowClick(fn as Fn(DataTableRowClick))

  // Runs when a row is double-clicked, or Enter is pressed on it.
  onRowDblClick(fn as Fn(DataTableRowDblClickEvent))

  // Runs when a row is right-clicked.
  onRowContextMenu(fn as Fn(DataTableRowContext))

  // Runs when the table's empty area is right-clicked.
  onEmptyContextMenu(fn as Fn(DataTableBackgroundContextMenuInfo))

  // A row's widget is ready after a data, column or sorting update. Rows with
  // the same id retain their widget; access it through `rowWidget(id)`.
  onRowBuilt(fn as Fn(DataTableRowBuiltEvent))

  // A cell of a `requested` column is coming into view (its row was made, or
  // scrolled near the view): put its content in `e.cell`. A cell stays while
  // its row is shown, whatever new data or sorting comes.
  onCellNeeded(fn as Fn(DataTableCellRequest))

  // A requested cell left the view (its row left the data or the view, or its
  // column went or stopped being requested): `e.cell` is the program's again,
  // to dispose with whatever it built in it.
  onCellReleased(fn as Fn(DataTableCellRequest))
}

// A file in an icon view: its glyph over its name, with the alias, shared and
// syncing badges. `IconGrid.fileTile` makes one in a tile.
class FileTile is Text {
  // The file's name, under its glyph.
  title as String

  // The file's name, under its glyph.
  title=(value as String)

  // The size of the file's picture, in pixels (24 by default): its glyph or
  // thumbnail, and the room its name has under it.
  iconSize as Num

  // The size of the file's picture, in pixels (24 by default): its glyph or
  // thumbnail, and the room its name has under it.
  iconSize=(value as Num)

  // The syncing badge, and the tooltip naming its direction.
  syncing as "up" or "down" or Null

  // The syncing badge, and the tooltip naming its direction.
  syncing=(value as "up" or "down" or Null)

  // The file's name, under its glyph.
  title(text as String) as FileTile

  // The file's name.
  getTitle() as String

  // A better glyph, once the file's content type is known.
  spec() as FileTile

  // A better glyph, once the file's content type is known.
  spec(value as String or GlyphComposite) as FileTile

  // The size of the file's picture, in pixels (24 by default): its glyph or
  // thumbnail, and the room its name has under it.
  iconSize(px as Num) as FileTile

  // The size of the file's picture, in pixels.
  getIconSize() as Num

  // The syncing badge, and the tooltip naming its direction.
  syncing() as FileTile

  // The syncing badge, and the tooltip naming its direction.
  syncing(value as "up" or "down") as FileTile

  // The direction the file is syncing in, or null where it is not.
  getSyncing() as "up" or "down" or Null

  // Edits the name in place: the new name, or null when the edit was
  // cancelled or changed nothing.
  beginRename() as String or Null
}

// The files in a folder that match a pattern (`*.txt;*.md`; empty or `*.*`
// lists them all), sorted by name, for the user to pick from. `value` is the
// picked file's name.
class FileList is Widget {
  // Makes a list of the files in a folder (a path, or a named folder such as
  // "documents", the default) that match a pattern.
  construct new()

  // Makes a list of the files in a folder (a path, or a named folder such as
  // "documents", the default) that match a pattern.
  construct new(folder as String)

  // Makes a list of the files in a folder (a path, or a named folder such as
  // "documents", the default) that match a pattern.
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
  value=(value as String or Null)

  // Lists the files in that folder.
  folder(path as String) as FileList

  // The folder whose files are listed: its path, or a named folder's name
  // while the list is on no host that knows where it is.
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

  // Reads the folder again (files added or removed since show up). A list not
  // on a host yet reads it when it joins one; a host with no files lists
  // nothing.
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
  // Makes a list that opens that folder (a path, or a named folder such as
  // "home", the default).
  construct new()

  // Makes a list that opens that folder (a path, or a named folder such as
  // "home", the default).
  construct new(folder as String)

  // Opens that folder: its ancestors and the folders inside it are listed.
  folder as String

  // Opens that folder: its ancestors and the folders inside it are listed.
  folder=(value as String)

  // Opens that folder: its ancestors and the folders inside it are listed.
  folder(path as String) as FolderList

  // The open folder: its path, or a named folder's name while the list is on
  // no host that knows where it is.
  getFolder() as String

  // Reads the open folder again (folders added or removed since show up).
  reload() as FolderList

  // The user opened a folder (double-clicked its row): the open folder now.
  onChange(fn as Fn(FolderListChangeEvent))
}

// A grid of icon tiles: selection (click, marquee, arrow keys), open and
// right-click. A tile shows a file (`fileTile`), an icon over its name
// (`iconTile`), or any widget of the caller's (`tile`).
class IconGrid is Widget {
  // An empty grid.
  construct new()

  // The width of every tile and of the grid's columns (80 by default).
  tileWidth as Num

  // The width of every tile and of the grid's columns (80 by default).
  tileWidth=(value as Num)

  // Shows these files (null: none), one tile each (`fileTile`), in place of
  // every tile the grid had: a whole list, for a program whose files are a
  // value.
  fileTiles as List(of IconGridFile)

  // Shows these files (null: none), one tile each (`fileTile`), in place of
  // every tile the grid had: a whole list, for a program whose files are a
  // value.
  fileTiles=(value as List(of IconGridFile) or Null or Signal(of List(of IconGridFile) or Null) or Computed(of List(of IconGridFile) or Null) or (Fn() as List(of IconGridFile) or Null))

  // Selects these tiles (and no others); ids that are not selectable tiles
  // are left out.
  value as List(of String)

  // Selects these tiles (and no others); ids that are not selectable tiles
  // are left out.
  value=(value as List(of String) or Null or Signal(of List(of String) or Null) or Computed(of List(of String) or Null) or (Fn() as List(of String) or Null))

  // Lets the grid work its own keys while it has the focus: the arrows, Home,
  // End, Page Up, Page Down and typing a name move the selection, and Enter
  // opens it (`onOpen`). Off by default, for a program that passes the keys
  // on itself (`handleKey`).
  arrowKeys as Bool

  // Lets the grid work its own keys while it has the focus: the arrows, Home,
  // End, Page Up, Page Down and typing a name move the selection, and Enter
  // opens it (`onOpen`). Off by default, for a program that passes the keys
  // on itself (`handleKey`).
  arrowKeys=(value as Bool)

  // The note shown while it has no tiles ("" shows none).
  empty as String

  // The note shown while it has no tiles ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The width of every tile and of the grid's columns (80 by default).
  tileWidth(px as Num) as IconGrid

  // The width of every tile, in pixels (`tileWidth`).
  getTileWidth() as Num

  // Starts a labelled group. Tiles added after this call belong to it.
  group(label as String) as IconGrid

  // Adds a tile showing `content`.
  tile(content as Widget, opts as IconGridTileOptions) as IconGrid

  // Adds a tile of an icon over its name.
  iconTile(opts as IconGridIconTileOptions) as IconGrid

  // Adds a file's tile — its `glyph` (a plain file's when null) over its
  // name, with the alias, shared and syncing badges — and returns it (to
  // update its badges, give it a better glyph, or rename it).
  fileTile(opts as IconGridFileTileOptions) as FileTile

  // Adds a file's tile — its `glyph` (a plain file's when null) over its
  // name, with the alias, shared and syncing badges — and returns it (to
  // update its badges, give it a better glyph, or rename it).
  fileTile(opts as IconGridFileTileOptions, glyph as String or GlyphComposite) as FileTile

  // Shows these files (null: none), one tile each (`fileTile`), in place of
  // every tile the grid had: a whole list, for a program whose files are a
  // value.
  fileTiles() as IconGrid

  // Shows these files (null: none), one tile each (`fileTile`), in place of
  // every tile the grid had: a whole list, for a program whose files are a
  // value.
  fileTiles(list as List(of IconGridFile)) as IconGrid

  // The files shown (`fileTiles`); empty when the tiles were added one by
  // one.
  getFileTiles() as List(of IconGridFile)

  // Follows a signal of the files shown (see `fileTiles`).
  bindFileTiles(signal as Signal(of List(of IconGridFile)) or Computed(of List(of IconGridFile)) or (Fn() as List(of IconGridFile))) as IconGrid

  // The tile (the box around its content) with this id, if there is one.
  tileWidget(id as String) as Widget or Null

  // Brings an item into view before acting on its content (for example,
  // inline rename).
  revealTile(id as String) as Bool

  // Selects these tiles (and no others); ids that are not selectable tiles
  // are left out.
  value() as IconGrid

  // Selects these tiles (and no others); ids that are not selectable tiles
  // are left out.
  value(list as List(of String)) as IconGrid

  // The selected tiles' ids, in the order they were added (`value`; the same
  // as `selectedIds`).
  getValue() as List(of String)

  // Follows a signal of the selected tiles' ids (see `value`).
  bindValue(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as IconGrid

  // The selected tiles' ids, in the order they were added.
  selectedIds() as List(of String)

  // Lets the grid work its own keys while it has the focus: the arrows, Home,
  // End, Page Up, Page Down and typing a name move the selection, and Enter
  // opens it (`onOpen`). Off by default, for a program that passes the keys
  // on itself (`handleKey`).
  arrowKeys() as IconGrid

  // Lets the grid work its own keys while it has the focus: the arrows, Home,
  // End, Page Up, Page Down and typing a name move the selection, and Enter
  // opens it (`onOpen`). Off by default, for a program that passes the keys
  // on itself (`handleKey`).
  arrowKeys(on as Bool) as IconGrid

  // Whether the grid works its own keys (`arrowKeys`).
  isArrowKeys() as Bool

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

  // Runs whenever a tile wrapper is created, including after a virtual row
  // returns.
  onTileNeeded(fn as Fn(IconGridTileNeededEvent))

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

// A list of rows, one per item: a `ListViewItem` (an id, a label and, when
// given, a glyph, a dim detail, a key hint and marked characters) that the
// default row draws, or a row the program fills itself (`onRowNeeded`). In
// Wren a list is filled from any items with `items(source)`: each row shows
// the item's text, or is the row a block makes. One row is the `value` (its
// key), moved by click or the arrow keys and reported by `onChange`;
// `onItemDoubleClick` reports a double-click or Enter. It is a Repeater with
// the ListViewItem row: rows are kept by key, and a long list windows its
// rows (`virtual`, or by itself past `AUTO_VIRTUAL_ROWS` rows) and keeps
// `scrollToIndex`, `visibleRange` and `restoreTop` for a transcript that
// follows its tail.
class ListView is Repeater {
  // Makes a list of those items.
  construct new()

  // Makes a list of those items.
  construct new(items as List(of ListViewItem))

  // The widget kind of a list view.
  kind as String // read-only

  // Replaces the rows: items the default row draws.
  rows as List(of ListViewItem)

  // Replaces the rows: items the default row draws.
  rows=(value as List(of ListViewItem) or Signal(of List(of ListViewItem)) or Computed(of List(of ListViewItem)) or (Fn() as List(of ListViewItem)))

  // Selects the row with key `id` (null for none).
  value as String or Num or Null

  // Selects the row with key `id` (null for none).
  value=(value as String or Num or Null or Signal(of String or Num or Null) or Computed(of String or Num or Null) or (Fn() as String or Num or Null))

  // Whether a click or the arrow keys pick a row (on by default). A list of
  // rows that are not choices — a settings list of checkbox rows — turns it
  // off and keeps the hover wash.
  picking as Bool

  // Whether a click or the arrow keys pick a row (on by default). A list of
  // rows that are not choices — a settings list of checkbox rows — turns it
  // off and keeps the hover wash.
  picking=(value as Bool)

  // Picks a row when the button goes down on it, as desktop list boxes do.
  // Draggable lists also pick on press so DragStart can read the row.
  selectOnPress as Bool

  // Picks a row when the button goes down on it, as desktop list boxes do.
  // Draggable lists also pick on press so DragStart can read the row.
  selectOnPress=(value as Bool)

  // Draws a hairline under every row (a row's own `rule` wins): rows that are
  // several lines tall read as separate items.
  ruled as Bool

  // Draws a hairline under every row (a row's own `rule` wins): rows that are
  // several lines tall read as separate items.
  ruled=(value as Bool)

  // Shows the list's border (the default). Turn it off inside an already
  // framed pane or when using the list to lay out a transcript.
  bordered as Bool

  // Shows the list's border (the default). Turn it off inside an already
  // framed pane or when using the list to lay out a transcript.
  bordered=(value as Bool)

  // Replaces the rows: items the default row draws.
  rows(value as List(of ListViewItem)) as ListView

  // Replaces the list by string keys for a program that fills visible rows
  // with `onRowNeeded`. A parallel version string changes when the program's
  // data for a row changes, so that row is requested again. The two string
  // lists cross a scripting bridge in one call instead of one item map per
  // row.
  keys(values as List(of String)) as ListView

  // Replaces the list by string keys for a program that fills visible rows
  // with `onRowNeeded`. A parallel version string changes when the program's
  // data for a row changes, so that row is requested again. The two string
  // lists cross a scripting bridge in one call instead of one item map per
  // row.
  keys(values as List(of String), versions as List(of String)) as ListView

  // The rows' items.
  getRows() as List(of ListViewItem)

  // `rows()` that follows a signal.
  bindRows(signal as Signal(of List(of ListViewItem)) or Computed(of List(of ListViewItem)) or (Fn() as List(of ListViewItem))) as ListView

  // The row a list shows for an item when it is given no row of its own: the
  // item's text, as the default row draws a label.
  defaultRow(label as String) as Widget

  // The key of the item at `index`.
  keyAt(index as Num) as String or Num or Null

  // The index of the item with key `id`, or -1.
  indexOfKey(id as String or Num) as Num

  // Selects the row with key `id` (null for none).
  value() as ListView

  // Selects the row with key `id` (null for none).
  value(id as String or Num) as ListView

  // The selected row's key, or null.
  getValue() as String or Num or Null

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String or Num) or Computed(of String or Num) or (Fn() as String or Num)) as ListView

  // Whether a click or the arrow keys pick a row (on by default). A list of
  // rows that are not choices — a settings list of checkbox rows — turns it
  // off and keeps the hover wash.
  picking(on as Bool) as ListView

  // Whether a click or the arrow keys pick a row.
  isPicking() as Bool

  // Picks a row when the button goes down on it, as desktop list boxes do.
  // Draggable lists also pick on press so DragStart can read the row.
  selectOnPress() as ListView

  // Picks a row when the button goes down on it, as desktop list boxes do.
  // Draggable lists also pick on press so DragStart can read the row.
  selectOnPress(value as Bool) as ListView

  // Whether a row is picked when the button goes down on it
  // (`selectOnPress`).
  isSelectOnPress() as Bool

  // Draws a hairline under every row (a row's own `rule` wins): rows that are
  // several lines tall read as separate items.
  ruled() as ListView

  // Draws a hairline under every row (a row's own `rule` wins): rows that are
  // several lines tall read as separate items.
  ruled(value as Bool) as ListView

  // Whether every row draws a hairline under it (`ruled`).
  isRuled() as Bool

  // Shows the list's border (the default). Turn it off inside an already
  // framed pane or when using the list to lay out a transcript.
  bordered(value as Bool) as ListView

  // Whether the list draws its border.
  isBordered() as Bool

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String or Num)) as ListView

  // Keeps one row per item of a List (or a Signal, Computed or Fn holding
  // one), each the row defaultRow makes from the item's text: items with a
  // block gives the rows of your own.
  items(source as List(of Any) or Signal(of List(of Any)) or Computed(of List(of Any)) or (Fn() as List(of Any))) as ListView

  // The user picked a row: its key.
  onChange(fn as Fn(ListViewChangeEvent))

  // The user double-clicked a row, or pressed Enter on the picked one: its
  // key.
  onItemDoubleClick(fn as Fn(ListViewItemDoubleClickEvent))
}

// A ListView's row around a program's content: `leading`/`trailing` widgets,
// a `rule` under it, the hover and selected wash. It is a Repeater's row of
// ListView's own kind.
class ListViewRow is RepeaterRow {
  // Draws a hairline under the row.
  rule as Bool or Null

  // Draws a hairline under the row.
  rule=(value as Bool)

  // A widget at the row's start (a glyph, a checkbox).
  leading() as ListViewRow

  // A widget at the row's start (a glyph, a checkbox).
  leading(widget as WidgetNode) as ListViewRow

  // A widget kept at the row's end, after anything added later.
  trailing() as ListViewRow

  // A widget kept at the row's end, after anything added later.
  trailing(widget as WidgetNode) as ListViewRow

  // Makes the row its content alone: no padding, gap, hover or selected wash
  // and the default cursor — for content that is a row by itself (a
  // transcript's line).
  plain() as ListViewRow

  // Draws a hairline under the row.
  rule() as ListViewRow

  // Draws a hairline under the row.
  rule(on as Bool) as ListViewRow

  // Whether `rule` drew a hairline under the row, or null where it was never
  // set.
  isRule() as Bool or Null
}

// A drop-down list: the user picks one of its items. In Wren it is filled
// from any items with `items(source)`, as a ListView is: each row shows the
// item's text (or is the row a block makes), the picked item is
// `selectedItem`, and the closed list shows the picked item's row. A
// TypeScript caller may give it entries instead (`entries`: values with
// labels, and headers), whose pick is `value`.
class Select is Widget {
  // Makes a drop-down list of entries.
  construct new()

  // Makes a drop-down list of entries.
  construct new(entries as List(of SelectEntry))

  // The item whose row is picked (null: none), of the rows `items` keeps;
  // setting it picks the row holding that item.
  selectedItem as Any

  // The item whose row is picked (null: none), of the rows `items` keeps;
  // setting it picks the row holding that item.
  selectedItem=(value as Any or Signal(of Any) or Computed(of Any) or (Fn() as Any))

  // Shows the disclosure chevron (true, the default) or hides it. A dense
  // inspector (PropertyGrid) shows it on the row the user is on and nowhere
  // else.
  caretVisible as Bool

  // Shows the disclosure chevron (true, the default) or hides it. A dense
  // inspector (PropertyGrid) shows it on the row the user is on and nowhere
  // else.
  caretVisible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Preserve controls whose historical dropdown used the context-menu
  // presentation.
  popupStyle as "select" or "context"

  // Preserve controls whose historical dropdown used the context-menu
  // presentation.
  popupStyle=(value as "select" or "context")

  // Sets the entries the list offers: options (a value and its label) and
  // headers.
  entries as List(of SelectEntry)

  // Sets the entries the list offers: options (a value and its label) and
  // headers.
  entries=(value as List(of SelectEntry) or Signal(of List(of SelectEntry)) or Computed(of List(of SelectEntry)) or (Fn() as List(of SelectEntry)))

  // Picks the entry with this value.
  value as String

  // Picks the entry with this value.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Fills the list with one row per key, as a ListView's rows on request: the
  // program fills each row it is asked for (`onRowNeeded`), the closed list
  // shows the picked key's row, and the pick follows its key and clears when
  // the key leaves. Each key appears once. A list bound to Items
  // (`items(source)`) owns its keys: keys given here (or entries) replace
  // them until the items next change, when the list sends its own again.
  rowKeys as List(of String or Num)

  // Fills the list with one row per key, as a ListView's rows on request: the
  // program fills each row it is asked for (`onRowNeeded`), the closed list
  // shows the picked key's row, and the pick follows its key and clears when
  // the key leaves. Each key appears once. A list bound to Items
  // (`items(source)`) owns its keys: keys given here (or entries) replace
  // them until the items next change, when the list sends its own again.
  rowKeys=(value as List(of String or Num))

  // Picks the row with that key (null: none). A key no row has yet waits for
  // it, and a change of keys without it clears it silently. A pick made in
  // code is not reported.
  selectedKey as String or Num or Null

  // Picks the row with that key (null: none). A key no row has yet waits for
  // it, and a change of keys without it clears it silently. A pick made in
  // code is not reported.
  selectedKey=(value as String or Num or Null)

  // Picks the row at that index (null: none). A pick made in code is not
  // reported. A place the list does not have (past its rows, or any place
  // before it has rows) is refused with an error; a pick made before its row
  // arrives is `selectedKey`'s.
  selectedIndex as Num or Null

  // Picks the row at that index (null: none). A pick made in code is not
  // reported. A place the list does not have (past its rows, or any place
  // before it has rows) is refused with an error; a pick made before its row
  // arrives is `selectedKey`'s.
  selectedIndex=(value as Num or Null)

  // The height of a row of the open list not yet shown, in pixels: a long
  // list shows only the rows near the view, and measures those. 24 by
  // default.
  estimatedRowSize as Num

  // The height of a row of the open list not yet shown, in pixels: a long
  // list shows only the rows near the view, and measures those. 24 by
  // default.
  estimatedRowSize=(value as Num)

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

  // Which presentation the open list uses ("select" where none was set).
  getPopupStyle() as "select" or "context"

  // Sets the entries the list offers: options (a value and its label) and
  // headers.
  entries(entries as List(of SelectEntry)) as Select

  // The entries the list offers.
  getEntries() as List(of SelectEntry)

  // Follows a signal with the entries the list offers.
  bindEntries(signal as Signal(of List(of SelectEntry)) or Computed(of List(of SelectEntry)) or (Fn() as List(of SelectEntry))) as Select

  // Picks the entry with this value.
  value(value as String) as Select

  // Follows a signal with the picked entry.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Select

  // The picked entry's value.
  getValue() as String

  // Fills the list with one row per key, as a ListView's rows on request: the
  // program fills each row it is asked for (`onRowNeeded`), the closed list
  // shows the picked key's row, and the pick follows its key and clears when
  // the key leaves. Each key appears once. A list bound to Items
  // (`items(source)`) owns its keys: keys given here (or entries) replace
  // them until the items next change, when the list sends its own again.
  rowKeys(keys as List(of String or Num)) as Select

  // Changes the keys in one place: the `removed` keys from `at` go and `keys`
  // take their place, as `rowKeys` with the whole list would. The list must
  // have keys already (`rowKeys`), and `expected` is how many the caller last
  // gave it: a list whose keys someone else changed since (another `rowKeys`,
  // or entries) refuses the splice rather than splicing keys it does not
  // hold. A list bound to Items (`items(source)`) owns its keys and splices
  // them itself.
  spliceRowKeys(at as Num, removed as Num, keys as List(of String or Num), expected as Num) as Select

  // The key of each row, in order (none while it is filled by entries).
  getRowKeys() as List(of String or Num)

  // How many rows it has.
  getRowCount() as Num

  // Picks the row with that key (null: none). A key no row has yet waits for
  // it, and a change of keys without it clears it silently. A pick made in
  // code is not reported.
  selectedKey() as Select

  // Picks the row with that key (null: none). A key no row has yet waits for
  // it, and a change of keys without it clears it silently. A pick made in
  // code is not reported.
  selectedKey(key as String or Num) as Select

  // The key of the picked row (or of a pick waiting for its row), or null.
  getSelectedKey() as String or Num or Null

  // Picks the row at that index (null: none). A pick made in code is not
  // reported. A place the list does not have (past its rows, or any place
  // before it has rows) is refused with an error; a pick made before its row
  // arrives is `selectedKey`'s.
  selectedIndex() as Select

  // Picks the row at that index (null: none). A pick made in code is not
  // reported. A place the list does not have (past its rows, or any place
  // before it has rows) is refused with an error; a pick made before its row
  // arrives is `selectedKey`'s.
  selectedIndex(index as Num) as Select

  // The index of the picked row, or null.
  getSelectedIndex() as Num or Null

  // The height of a row of the open list not yet shown, in pixels: a long
  // list shows only the rows near the view, and measures those. 24 by
  // default.
  estimatedRowSize(size as Num) as Select

  // The height of a row of the open list not yet shown.
  getEstimatedRowSize() as Num

  // The rows the open list shows now (none while it is closed).
  getRowWidgets() as List(of WidgetNode)

  // The row a list shows for an item when it is given no row of its own: the
  // item's text, as a ListView's default row draws a label.
  defaultRow(label as String) as Widget

  // Keeps one row per item of a List (or a Signal, Computed or Fn holding
  // one): render makes an item's row, built only while the list shows it, and
  // an item kept by identity keeps its row wherever it moves. With no block
  // each row is the one defaultRow makes from the item's text.
  items(of T)(source as List(of T) or Signal(of List(of T)) or Computed(of List(of T)) or (Fn() as List(of T))) as Select

  // Keeps one row per item of a List (or a Signal, Computed or Fn holding
  // one): render makes an item's row, built only while the list shows it, and
  // an item kept by identity keeps its row wherever it moves. With no block
  // each row is the one defaultRow makes from the item's text.
  items(of T)(source as List(of T) or Signal(of List(of T)) or Computed(of List(of T)) or (Fn() as List(of T)), render as Fn(T, Num)) as Select

  // Links selectedItem both ways to a cell (a Signal): the cell picks the row
  // holding its item, a pick (the user's, or one made in code with
  // selectedIndex or selectedKey) writes the row's item, and an item that
  // leaves the list clears the cell.
  linkSelectedItem(cell as Signal(of Any)) as Select

  // Follows a Signal, Computed or Fn with the picked item: the row holding it
  // is picked (none when the list does not hold it).
  bindSelectedItem(source as Signal(of Any) or Computed(of Any) or (Fn() as Any)) as Select

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as Select

  // The user picked an item: an entry's value, or (rows by key) the picked
  // key's text.
  onChange(fn as Fn(SelectChangeEvent))

  // The user chose an item from the open list, even the one already shown
  // (after `onChange` when it changed): for a choice that means "do it"
  // again, such as installing what the list names.
  onPick(fn as Fn(SelectPickEvent))

  // A row is needed: the closed list's face for the picked key, or a row of
  // the open list. Put its content in `e.row`; the row is the program's until
  // `onRowReleased` gives it back.
  onRowNeeded(fn as Fn(RepeaterRowRequest))

  // A row the program filled is no longer shown: the program disposes it.
  onRowReleased(fn as Fn(RepeaterRowRequest))

  // The user picked a row (or the picked row's key left): its index, or null.
  onSelectionChange(fn as Fn(SelectSelectionChangeEvent))
}

// A tree of rows: branches open and close, one row (or, with `multiSelect`,
// several) is selected, and the keyboard walks the visible rows. Rows are
// `TreeNode` values; the selection and what is open are the program's, shown
// with `value`/`values` and `expanded`. Past 400 rows shown, only the rows
// near the view exist, so a printed long tree shows only them.
class Tree is Widget {
  // An empty tree.
  construct new()

  // The note shown while it has no items ("" shows none).
  empty as String

  // The note shown while it has no items ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The branches that are open (and no others).
  expanded as List(of String)

  // The branches that are open (and no others).
  expanded=(value as List(of String))

  // The selected row. A value that differs from the selection last
  // established (by the app or a click/key) is REVEALED: its collapsed
  // ancestors open — each reported through `onToggle`, like a twisty — and
  // the row scrolls into view if it is not already, now or once the tree is
  // laid out and the node exists. Re-pushing the same value (a refresh, or
  // the app echoing a click) reveals nothing, so it never re-opens a branch
  // the user closed. Never takes focus.
  value as String or Null

  // The selected row. A value that differs from the selection last
  // established (by the app or a click/key) is REVEALED: its collapsed
  // ancestors open — each reported through `onToggle`, like a twisty — and
  // the row scrolls into view if it is not already, now or once the tree is
  // laid out and the node exists. Re-pushing the same value (a refresh, or
  // the app echoing a click) reveals nothing, so it never re-opens a branch
  // the user closed. Never takes focus.
  value=(value as String or Null)

  // The multi-selection to show (ids that are not in the tree are ignored).
  // When it changes from outside the tree — the app selected something itself
  // — and no longer holds the focus row, the focus and anchor move to its
  // last id so the next key continues from there, and that row is revealed as
  // `value()` reveals one. The app answering a proposal (a click, a key)
  // reveals nothing.
  values as List(of String)

  // The multi-selection to show (ids that are not in the tree are ignored).
  // When it changes from outside the tree — the app selected something itself
  // — and no longer holds the focus row, the focus and anchor move to its
  // last id so the next key continues from there, and that row is revealed as
  // `value()` reveals one. The app answering a proposal (a click, a key)
  // reveals nothing.
  values=(value as List(of String) or Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String)))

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

  // The ids of the open branches (`expanded`).
  getExpanded() as List(of String)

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

  // The selected row's id (the focus row in a multi-select tree), or null.
  getValue() as String or Null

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

  // The multi-selection shown, in picking order (`values`).
  getValues() as List(of String)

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

  // A row's checkbox was pressed, or Space on the selected row: `on` is the
  // state it asks for (a partly checked row asks for on). The tree does not
  // change the box; give it the new `check` through `nodes`.
  onCheck(fn as Fn(TreeCheckEvent))

  // A row toggle was pressed: `on` is the state it asks for.
  onRowToggle(fn as Fn(TreeRowToggleEvent))

  // A `sortable` drag landed: the rows, their new parent and place.
  onReorder(fn as Fn(TreeReorder))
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

  // The item whose row is picked (null: none), of the rows `items` keeps;
  // setting it picks the row holding that item.
  selectedItem as Any

  // The item whose row is picked (null: none), of the rows `items` keeps;
  // setting it picks the row holding that item.
  selectedItem=(value as Any or Signal(of Any) or Computed(of Any) or (Fn() as Any))

  // Builds its rows as they come into view: the list has `count` rows, and
  // for each one it shows it hands the program an empty row to fill
  // (`onRowNeeded`), which it gives back when the row leaves the view
  // (`onRowReleased`). A long list costs only the rows on screen. A new count
  // keeps the rows already shown below it; the program refills a row whose
  // item changed. Picking, the keys and the empty note work as for any rows.
  rowCount as Num

  // Builds its rows as they come into view: the list has `count` rows, and
  // for each one it shows it hands the program an empty row to fill
  // (`onRowNeeded`), which it gives back when the row leaves the view
  // (`onRowReleased`). A long list costs only the rows on screen. A new count
  // keeps the rows already shown below it; the program refills a row whose
  // item changed. Picking, the keys and the empty note work as for any rows.
  rowCount=(value as Num)

  // Builds its rows as they come into view, one for each key (`rowCount` with
  // a key per row): the program keys its items, and a row stands for its key,
  // not its place. When the keys change, a row whose key is still there moves
  // with it and is not asked for again; a row whose key left goes back to the
  // program (`onRowReleased`). The pick follows its key, and clears when the
  // key leaves. Each key appears once. A list bound to Items
  // (`items(source)`) owns its keys: keys given here replace them until the
  // items next change, when the list sends its own again.
  rowKeys as List(of String or Num)

  // Builds its rows as they come into view, one for each key (`rowCount` with
  // a key per row): the program keys its items, and a row stands for its key,
  // not its place. When the keys change, a row whose key is still there moves
  // with it and is not asked for again; a row whose key left goes back to the
  // program (`onRowReleased`). The pick follows its key, and clears when the
  // key leaves. Each key appears once. A list bound to Items
  // (`items(source)`) owns its keys: keys given here replace them until the
  // items next change, when the list sends its own again.
  rowKeys=(value as List(of String or Num))

  // The size of a row not yet shown, in pixels (a column's row height, a
  // row's row width): rows shown are measured. 24 by default.
  estimatedRowSize as Num

  // The size of a row not yet shown, in pixels (a column's row height, a
  // row's row width): rows shown are measured. 24 by default.
  estimatedRowSize=(value as Num)

  // Which way the rows stack: top to bottom ("column") or left to right
  // ("row").
  direction as "column" or "row"

  // Which way the rows stack: top to bottom ("column") or left to right
  // ("row").
  direction=(value as "column" or "row" or Signal(of "column" or "row") or Computed(of "column" or "row") or (Fn() as "column" or "row"))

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

  // Whether the rows share the list's height equally (its width when they run
  // across) instead of each taking its own size. Every row is built and laid
  // out in flow, so keep it for short lists: a month's six weeks fill the
  // month however tall the window is.
  rowsFill as Bool

  // Whether the rows share the list's height equally (its width when they run
  // across) instead of each taking its own size. Every row is built and laid
  // out in flow, so keep it for short lists: a month's six weeks fill the
  // month however tall the window is.
  rowsFill=(value as Bool)

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves. With keyed rows
  // (`rowKeys`) the pick is the key at that index and follows it; with only a
  // count (`rowCount`) the pick is a place: it clears only past a new count,
  // and a program whose items move sets it again. A place the list does not
  // have (past its rows, or any place before it has rows) is refused with an
  // error; a pick made before its row arrives is `selectedKey`'s.
  selectedIndex as Num or Null

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves. With keyed rows
  // (`rowKeys`) the pick is the key at that index and follows it; with only a
  // count (`rowCount`) the pick is a place: it clears only past a new count,
  // and a program whose items move sets it again. A place the list does not
  // have (past its rows, or any place before it has rows) is refused with an
  // error; a pick made before its row arrives is `selectedKey`'s.
  selectedIndex=(value as Num or Null or Signal(of Num or Null) or Computed(of Num or Null) or (Fn() as Num or Null))

  // Picks the row with that key (`rowKeys`; null: none). The pick stays on
  // the key when the rows move, and clears when the key leaves. A key no row
  // has yet waits for it: the index is null until a row with that key
  // arrives, and a change of keys without it clears it silently. A list with
  // only a count, or rows of its own, keys each row by its index.
  selectedKey as String or Num or Null

  // Picks the row with that key (`rowKeys`; null: none). The pick stays on
  // the key when the rows move, and clears when the key leaves. A key no row
  // has yet waits for it: the index is null until a row with that key
  // arrives, and a change of keys without it clears it silently. A list with
  // only a count, or rows of its own, keys each row by its index.
  selectedKey=(value as String or Num or Null)

  // Moves the pick as the list's own keys would — Up/Down/Home/End/PageUp/
  // PageDown (a page is the rows in view), or characters typed (the next row
  // whose text starts with them) — and scrolls the row into view, as a pick
  // made in code: it is not reported. For a list another control drives (a
  // drop-down's open list follows the keys its button holds). A chord is not
  // the list's. True when the key is the list's.
  moveByKey(sample as RepeaterKeySample) as Bool

  // Builds its rows as they come into view: the list has `count` rows, and
  // for each one it shows it hands the program an empty row to fill
  // (`onRowNeeded`), which it gives back when the row leaves the view
  // (`onRowReleased`). A long list costs only the rows on screen. A new count
  // keeps the rows already shown below it; the program refills a row whose
  // item changed. Picking, the keys and the empty note work as for any rows.
  rowCount(count as Num) as Repeater

  // Builds its rows as they come into view, one for each key (`rowCount` with
  // a key per row): the program keys its items, and a row stands for its key,
  // not its place. When the keys change, a row whose key is still there moves
  // with it and is not asked for again; a row whose key left goes back to the
  // program (`onRowReleased`). The pick follows its key, and clears when the
  // key leaves. Each key appears once. A list bound to Items
  // (`items(source)`) owns its keys: keys given here replace them until the
  // items next change, when the list sends its own again.
  rowKeys(keys as List(of String or Num)) as Repeater

  // The key of each row, in order (a list with only a count: its indexes).
  getRowKeys() as List(of String or Num)

  // Changes the keys of the rows on request in one place: the `removed` keys
  // from `at` go and `keys` take their place, as `rowKeys` with the whole
  // list would. A program whose items changed in one place (an append, a
  // removal, an insert) sends only the keys that came or went, not every key.
  // The rows must have keys already (`rowKeys`), and `expected` is how many
  // the caller last gave them: a list whose keys someone else changed since
  // (another `rowKeys` or `rowCount`) refuses the splice rather than splicing
  // keys it does not hold. A list bound to Items (`items(source)`) owns its
  // keys and splices them itself.
  spliceRowKeys(at as Num, removed as Num, keys as List(of String or Num), expected as Num) as Repeater

  // How many rows it has (built or not).
  getRowCount() as Num

  // The size of a row not yet shown, in pixels (a column's row height, a
  // row's row width): rows shown are measured. 24 by default.
  estimatedRowSize(size as Num) as Repeater

  // The size of a row not yet shown.
  getEstimatedRowSize() as Num

  // Windows the rows: only the ones near the view exist. `estimateSize` is a
  // row's size until it is shown; with `measureRows` each row shown is
  // measured (rows of varying size), else every row is that size. `overscan`
  // rows are kept ready beyond each edge of the view (8 by default).
  virtual(options as ListVirtualOptions) as Repeater

  // Scrolls so the row at `index` is at the top (as far as the rows go); true
  // when the list moved.
  scrollToIndex(index as Num) as Bool

  // Scrolls the row at `index` into view by the nearest edge (no scroll when
  // it is in view already), whether or not it is built now: a program's
  // keyboard choice (a palette's arrow keys) follows it.
  revealIndex(index as Num)

  // Puts the row at `index` under the top edge again, with the sizes the rows
  // had (`sizes`, by index), after the list was built anew: a transcript that
  // keeps its place. The row stays there while rows above it are measured,
  // until the reader scrolls.
  restoreTop(index as Num, sizes as List(of Num))

  // The rows that exist now (a windowed list; every row otherwise).
  visibleRange() as IndexRange

  // Which way the rows stack: top to bottom ("column") or left to right
  // ("row").
  direction(value as "column" or "row") as Repeater

  // Which way the rows stack.
  getDirection() as "column" or "row"

  // Follows a signal with the direction.
  bindDirection(signal as Signal(of "column" or "row") or Computed(of "column" or "row") or (Fn() as "column" or "row")) as Repeater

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

  // Whether the rows share the list's height equally (its width when they run
  // across) instead of each taking its own size. Every row is built and laid
  // out in flow, so keep it for short lists: a month's six weeks fill the
  // month however tall the window is.
  rowsFill() as Repeater

  // Whether the rows share the list's height equally (its width when they run
  // across) instead of each taking its own size. Every row is built and laid
  // out in flow, so keep it for short lists: a month's six weeks fill the
  // month however tall the window is.
  rowsFill(value as Bool) as Repeater

  // Whether the rows share the list's length.
  isRowsFill() as Bool

  // Whether the user may pick a row.
  isRowsSelectable() as Bool

  // Follows a signal with whether the user may pick a row.
  bindRowsSelectable(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Repeater

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves. With keyed rows
  // (`rowKeys`) the pick is the key at that index and follows it; with only a
  // count (`rowCount`) the pick is a place: it clears only past a new count,
  // and a program whose items move sets it again. A place the list does not
  // have (past its rows, or any place before it has rows) is refused with an
  // error; a pick made before its row arrives is `selectedKey`'s.
  selectedIndex() as Repeater

  // Picks the row at that index (null: none). The pick stays on the row when
  // the rows reorder, and clears when the row leaves. With keyed rows
  // (`rowKeys`) the pick is the key at that index and follows it; with only a
  // count (`rowCount`) the pick is a place: it clears only past a new count,
  // and a program whose items move sets it again. A place the list does not
  // have (past its rows, or any place before it has rows) is refused with an
  // error; a pick made before its row arrives is `selectedKey`'s.
  selectedIndex(index as Num) as Repeater

  // Its row widgets, in order: every one it holds, whether or not it is drawn
  // now (a long list draws only the rows near the view). Rows on request
  // (`rowCount`) are only the ones built now, near the view.
  getRowWidgets() as List(of WidgetNode)

  // The index of the picked row, or null.
  getSelectedIndex() as Num or Null

  // Picks the row with that key (`rowKeys`; null: none). The pick stays on
  // the key when the rows move, and clears when the key leaves. A key no row
  // has yet waits for it: the index is null until a row with that key
  // arrives, and a change of keys without it clears it silently. A list with
  // only a count, or rows of its own, keys each row by its index.
  selectedKey() as Repeater

  // Picks the row with that key (`rowKeys`; null: none). The pick stays on
  // the key when the rows move, and clears when the key leaves. A key no row
  // has yet waits for it: the index is null until a row with that key
  // arrives, and a change of keys without it clears it silently. A list with
  // only a count, or rows of its own, keys each row by its index.
  selectedKey(key as String or Num) as Repeater

  // The key of the picked row (or of a pick waiting for its row), or null.
  getSelectedKey() as String or Num or Null

  // Follows a signal with the picked row's index.
  bindSelectedIndex(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Repeater

  // Keeps one row per item of a List (or a Signal, Computed or Fn holding
  // one): render makes an item's row, built only while the list shows it, and
  // an item kept by identity keeps its row wherever it moves.
  items(of T)(source as List(of T) or Signal(of List(of T)) or Computed(of List(of T)) or (Fn() as List(of T)), render as Fn(T, Num)) as Repeater

  // Links selectedItem both ways to a cell (a Signal): the cell picks the row
  // holding its item, a pick (the user's, or one made in code with
  // selectedIndex or selectedKey) writes the row's item, and an item that
  // leaves the list clears the cell.
  linkSelectedItem(cell as Signal(of Any)) as Repeater

  // Follows a Signal, Computed or Fn with the picked item: the row holding it
  // is picked (none when the list does not hold it).
  bindSelectedItem(source as Signal(of Any) or Computed(of Any) or (Fn() as Any)) as Repeater

  // Links selectedIndex both ways to a cell (a Signal): the cell drives it,
  // and its SelectionChange writes the cell.
  linkSelectedIndex(cell as Signal(of Num)) as Repeater

  // A row is coming into view (`rowCount`): put its content in `e.row`.
  onRowNeeded(fn as Fn(RepeaterRowRequest))

  // A row left the view (or the list): `e.row` is the program's again, to
  // dispose with whatever it built for it.
  onRowReleased(fn as Fn(RepeaterRowRequest))

  // The rows' total size changed (a windowed list): its height in a column,
  // its width in a row.
  onContentHeightChange(fn as Fn(RepeaterContentHeightChangeEvent))

  // The user picked a row (a click, or a navigation key), or the picked row
  // left: its index, or null.
  onSelectionChange(fn as Fn(RepeaterSelectionChangeEvent))

  // The user activated a row: Enter on the picked row, or a double-click.
  onItemActivate(fn as Fn(RepeaterItemActivateEvent))
}

// One row of a Repeater whose rows are built as they come into view
// (`rowCount` with `onRowNeeded`): an empty box the program fills. While the
// list's rows may be picked it wears the desktop's hover and selected washes,
// as a ListView's rows do (a ListView's rows are RepeaterRows of their own
// kind, `ListViewRow`).
class RepeaterRow is Widget {
}

// A scrolling layout of fixed-size tiles, realized only near the viewport.
// Content owns its appearance, focus and selection. Keep item state in the
// model: content is disposed outside the window and built again on return
// unless `onTileRecycle` is set to rebind leaving tiles in place.
class TileGrid is Widget {
  // An empty grid with 32 px square tiles.
  construct new()

  // The space between tiles, in pixels (4 by default).
  tileGap as Num

  // The space between tiles, in pixels (4 by default).
  tileGap=(value as Num)

  // Space around the whole grid, in pixels (8 by default).
  tileInset as Num

  // Space around the whole grid, in pixels (8 by default).
  tileInset=(value as Num)

  // Pixels of content to keep beyond each viewport edge (200 by default).
  overscan as Num

  // Pixels of content to keep beyond each viewport edge (200 by default).
  overscan=(value as Num)

  // Replaces the model with unique keys. Only nearby tiles ask for content.
  keys as List(of String)

  // Replaces the model with unique keys. Only nearby tiles ask for content.
  keys=(value as List(of String))

  // Sets the uniform tile width and height, in pixels (32 × 32 by default).
  tileSize(width as Num, height as Num) as TileGrid

  // The space between tiles, in pixels (4 by default).
  tileGap(value as Num) as TileGrid

  // The space between tiles, in pixels (`tileGap`).
  getTileGap() as Num

  // Space around the whole grid, in pixels (8 by default).
  tileInset(value as Num) as TileGrid

  // The space around the whole grid, in pixels (`tileInset`).
  getTileInset() as Num

  // Pixels of content to keep beyond each viewport edge (200 by default).
  overscan(value as Num) as TileGrid

  // The pixels of content kept beyond each viewport edge (`overscan`).
  getOverscan() as Num

  // Column count from the last observed viewport size.
  columnCount() as Num

  // Replaces the model with unique keys. Only nearby tiles ask for content.
  keys(ids as List(of String)) as TileGrid

  // The tiles' ids, in order (`keys`).
  getKeys() as List(of String)

  // Brings a model index into view, realizing it before returning.
  revealIndex(index as Num) as Bool

  // Brings the item with this id into view.
  reveal(id as String) as Bool

  // Fills each realized tile. Content is disposed when it leaves the window
  // unless `onTileRecycle` rebinds it; keep selection and other item state in
  // the model. Set this before `keys`.
  onTileNeeded(fn as Fn(TileGridTileNeededEvent))
}

// A navigation rail of grouped rows (Mail's folders, Beacon's feeds). Its
// `value` is the picked row's id; a pick — even of the row already picked —
// reports it through `onChange`.
class Sidebar is Widget {
  // Makes the rail with its groups of rows, none picked.
  construct new()

  // Makes the rail with its groups of rows, none picked.
  construct new(groups as List(of SidebarGroup))

  // Replaces the groups of rows (their counts and badges included; null:
  // none); the picked row stays picked when its id is still there.
  groups as List(of SidebarGroup)

  // Replaces the groups of rows (their counts and badges included; null:
  // none); the picked row stays picked when its id is still there.
  groups=(value as List(of SidebarGroup) or Null or Signal(of List(of SidebarGroup) or Null) or Computed(of List(of SidebarGroup) or Null) or (Fn() as List(of SidebarGroup) or Null))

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
  value=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Replaces the groups of rows (their counts and badges included; null:
  // none); the picked row stays picked when its id is still there.
  groups() as Sidebar

  // Replaces the groups of rows (their counts and badges included; null:
  // none); the picked row stays picked when its id is still there.
  groups(groups as List(of SidebarGroup)) as Sidebar

  // The groups of rows, as last given.
  getGroups() as List(of SidebarGroup)

  // `groups()` that follows a signal (counts that change, a list of feeds).
  bindGroups(signal as Signal(of List(of SidebarGroup)) or Computed(of List(of SidebarGroup)) or (Fn() as List(of SidebarGroup))) as Sidebar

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

// One column: the contents of a branch.
class ColumnBrowserColumn {
  // The branch it shows: the id of an item in the column before it (the first
  // column's is the root's).
  id as String

  // What it is called, for accessibility.
  label as String

  // Its entries, in order. Passing the same list again keeps its rows.
  items as List(of ColumnBrowserItem)

  // Shown instead of the items when the column could not be listed.
  error as String or Null
}

// A row the browser asks its program to fill (`onRowNeeded`).
class ColumnBrowserRowRequest(of T as ColumnBrowser) {
  // The column it is in.
  column as String

  // The entry it shows.
  item as ColumnBrowserItem

  // Where it is in its column.
  index as Num

  // The row to fill: content with `child`, a glyph with `leading`.
  row as ListViewRow

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A press on an entry.
class ColumnBrowserItemPress(of T as ColumnBrowser) {
  // The column it is in.
  column as String

  // The entry's id.
  id as String

  // 1 for a click, 2 for a double-click.
  clickCount as Num

  // Shift was held.
  shift as Bool

  // Control was held.
  ctrl as Bool

  // Command (macOS) or Windows key was held.
  meta as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A right-click on an entry, a column, or the strip past the last column.
class ColumnBrowserContext(of T as ColumnBrowser) {
  // The column (null past the last one).
  column as String or Null

  // The entry (null on a column's empty space).
  id as String or Null

  // Its x.
  x as Num

  // Its y.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One column of a data table: its id, header, width and how it sorts and
// aligns.
class DataTableColumn {
  // The column's id (what persisted order, widths and sorting remember).
  id as String

  // The header's text.
  header as String

  // Clicking the header sorts by the column.
  sortable as Bool or Null

  // Its header has a drag handle to widen it (true by default).
  resizable as Bool or Null

  // The column's width in pixels.
  width as Num or Null

  // The least width a drag leaves it.
  minWidth as Num or Null

  // The greatest width a drag gives it.
  maxWidth as Num or Null

  // How its cells' content aligns ("left" by default).
  align as "left" or "right" or "center" or Null

  // The program fills the column's cells on request: the table asks for the
  // cell of each row it shows through `onCellNeeded` and gives it back
  // through `onCellReleased` (a row's own `cells` entry for the column is not
  // shown, though it still sorts by its `sortKeys`).
  requested as Bool or Null
}

// One row of a data table: its id and its cells, in column order. A widget in
// a cell belongs to the table from then on (it is disposed when its row
// leaves the data). `sortKeys` (in column order) sort by something other than
// the cell's text — a size in bytes behind "12 KB".
class DataTableRow {
  // The row's id: what row events report.
  id as String

  // The row's cells, in the order of the columns.
  cells as List(of String or Num or Widget)

  // What each column sorts this row by, when not its cell's text.
  sortKeys as List(of String or Num) or Null

  // The row shows as selected (the keys then move the selection).
  selected as Bool or Null

  // The row is dimmed.
  muted as Bool or Null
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

// Where the rows a table has made are, in the order shown (`visibleRange`).
class DataTableRowRange {
  // The first one's place.
  start as Num

  // One past the last one's place.
  end as Num
}

// A cell a table asks its program to fill (`onCellNeeded`), or gives back
// (`onCellReleased`): a cell of a column whose cells are `requested`.
class DataTableCellRequest(of T as DataTable) {
  // The id of the row the cell is in.
  key as String

  // The id of the cell's column.
  column as String

  // The cell: an empty box the program puts the cell's content in (`child`).
  cell as Box

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One file of `IconGrid.fileTiles`: its tile, with its glyph.
class IconGridFile {
  // Its icon's name (a plain file's when left out).
  icon as String or Null

  // The address of a picture of its own, shown instead of the icon.
  picture as String or Null

  // The file's name.
  title as String

  // The tile's id (what selection and events report).
  id as String

  // Selected when it is added.
  selected as Bool or Null

  // Whether it can be selected (true by default).
  selectable as Bool or Null

  // Drawn faded; by default, a tile that cannot be selected is.
  dimmed as Bool or Null

  // An alias (shortcut) arrow.
  isAlias as Bool or Null

  // A shared-folder mark.
  isShared as Bool or Null

  // Mid-transfer in a synced folder: which way, or null when idle.
  syncing as "up" or "down" or Null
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

// An item: a row's key, and what the default row draws — a label, with a
// glyph before it, a dim detail and a key hint after it, matched characters
// marked.
class ListViewItem {
  // What tells the row apart: its key.
  id as String or Num

  // The row's text.
  label as String

  // A widget before the label (a glyph).
  leading as WidgetNode or Null

  // Dims the row.
  muted as Bool or Null

  // Dim text at the row's right.
  detail as String or Null

  // A key hint after the detail.
  shortcut as String or Null

  // The label's matched characters, bolded (a filter's hits).
  marks as List(of Num) or Null
}

// A row a Repeater asks its program to fill (`onRowNeeded`), or gives back
// (`onRowReleased`).
class RepeaterRowRequest(of T as Widget) {
  // Where the row is in the list.
  index as Num

  // The key of the item the row stands for (its index when the list has only
  // a count).
  key as String or Num

  // The row: an empty box the program puts the row's content in (`child`).
  row as RepeaterRow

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

// The rows that exist now: from `start` up to (not including) `end`.
class IndexRange {
  // The first row's index.
  start as Num

  // One past the last row's index.
  end as Num
}

// A titled group of sidebar rows, with a widget after them if one is given.
class SidebarGroup {
  // The group's small caption.
  header as String or Null

  // The group's rows.
  items as List(of SidebarItemSpec)

  // A widget after the rows, such as an empty-state hint.
  extra as Widget or Null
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

// One entry in a column.
class ColumnBrowserItem {
  // What tells it apart; unique across the browser (a path).
  id as String

  // The row's text.
  label as String

  // It opens a column of its own (a folder): its row ends in a chevron.
  branch as Bool or Null

  // The arrow keys may land on it (true unless false).
  landable as Bool or Null

  // Dims the row (an entry that cannot be chosen).
  muted as Bool or Null

  // The name of the icon before its text. A program that fills its own rows
  // (`onRowNeeded`) draws its own.
  icon as String or Null

  // The address of a picture of its own, shown instead of the icon.
  picture as String or Null
}

// One row of a sidebar: the value it selects, its label, and what sits beside
// it.
class SidebarItemSpec {
  // What picking the row makes the sidebar's value.
  id as String

  // The row's text, or a widget to show instead.
  label as String or Widget

  // A dim count at the row's end.
  count as Num or Null

  // An accent count badge, built when its row is realized.
  badgeCount as Num or Null

  // An online/status dot before the label, built when its row is realized.
  leadingDot as Bool or Null

  // The leading dot's tooltip, if any.
  leadingDotTooltip as String or Null

  // An icon after the label, built when its row is realized.
  trailingIcon as String or Null

  // A widget at the row's end, such as a badge.
  trailing as Widget or Null

  // A placeholder row that cannot be picked.
  disabled as Bool or Null

  // Stack the label and what follows it top to bottom (name over host).
  stacked as Bool or Null
}

// What a ColumnBrowser's ColumnPress event carries.
class ColumnBrowserColumnPressEvent(of T as ColumnBrowser) {
  // The user pressed a column's empty space: the id of its branch.
  column as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ColumnBrowser's FocusRequest event carries.
class ColumnBrowserFocusRequestEvent(of T as ColumnBrowser) {
  // An arrow key moved to an entry (`handleKey`); the program focuses it.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a DataTable's SelectionChange event carries.
class DataTableSelectionChangeEvent(of T as DataTable) {
  // The user picked a row (a click, or the arrow keys): its id. The table
  // keeps the pick from then on (see `selectedKey`).
  key as String or Null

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
  // A row's widget is ready after a data, column or sorting update. Rows with
  // the same id retain their widget; access it through `rowWidget(id)`.
  id as String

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

// What a IconGrid's TileNeeded event carries.
class IconGridTileNeededEvent(of T as IconGrid) {
  // Runs whenever a tile wrapper is created, including after a virtual row
  // returns.
  id as String

  // Runs whenever a tile wrapper is created, including after a virtual row
  // returns.
  tile as Widget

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

// What a ListView's Change event carries.
class ListViewChangeEvent(of T as ListView) {
  // The user picked a row: its key.
  value as String or Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ListView's ItemDoubleClick event carries.
class ListViewItemDoubleClickEvent(of T as ListView) {
  // The user double-clicked a row, or pressed Enter on the picked one: its
  // key.
  value as String or Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Select's Change event carries.
class SelectChangeEvent(of T as Select) {
  // The user picked an item: an entry's value, or (rows by key) the picked
  // key's text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Select's Pick event carries.
class SelectPickEvent(of T as Select) {
  // The user chose an item from the open list, even the one already shown
  // (after `onChange` when it changed): for a choice that means "do it"
  // again, such as installing what the list names.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Select's SelectionChange event carries.
class SelectSelectionChangeEvent(of T as Select) {
  // The user picked a row (or the picked row's key left): its index, or null.
  selectedIndex as Num or Null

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

// What a Tree's Check event carries.
class TreeCheckEvent(of T as Tree) {
  // A row's checkbox was pressed, or Space on the selected row: `on` is the
  // state it asks for (a partly checked row asks for on). The tree does not
  // change the box; give it the new `check` through `nodes`.
  id as String

  // A row's checkbox was pressed, or Space on the selected row: `on` is the
  // state it asks for (a partly checked row asks for on). The tree does not
  // change the box; give it the new `check` through `nodes`.
  on as Bool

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

// What a Repeater's ContentHeightChange event carries.
class RepeaterContentHeightChangeEvent(of T as Repeater) {
  // The rows' total size changed (a windowed list): its height in a column,
  // its width in a row.
  height as Num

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

// What a TileGrid's TileNeeded event carries.
class TileGridTileNeededEvent(of T as TileGrid) {
  // Fills each realized tile. Content is disposed when it leaves the window
  // unless `onTileRecycle` rebinds it; keep selection and other item state in
  // the model. Set this before `keys`.
  id as String

  // Fills each realized tile. Content is disposed when it leaves the window
  // unless `onTileRecycle` rebinds it; keep selection and other item state in
  // the model. Set this before `keys`.
  tile as Widget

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
