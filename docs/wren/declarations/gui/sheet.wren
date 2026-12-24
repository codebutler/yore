// import "gui/sheet" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A spreadsheet grid: `Sheet`, which shows a document of cells, column
// widths, row heights and images, and reports edits, selection, fills and
// image actions for the program to apply.
class Sheet is Widget {
  // A sheet showing a document (an empty one if none is given).
  construct new()

  // A sheet showing a document (an empty one if none is given).
  construct new(document as SheetDocument)

  // Shows a document: its cells, column widths, row heights and images.
  document as SheetDocument

  // Shows a document: its cells, column widths, row heights and images.
  document=(value as SheetDocument)

  // Moves the active cell.
  activeCell as SheetPosition

  // Moves the active cell.
  activeCell=(value as SheetPosition)

  // Selects a block of cells (null: just the active cell).
  selection as SheetSelection or Null

  // Selects a block of cells (null: just the active cell).
  selection=(value as SheetSelection)

  // Selects an image by id (null: none).
  selectedImage as String or Null

  // Selects an image by id (null: none).
  selectedImage=(value as String or Null)

  // Lets the user edit cells and move images (a read-only sheet only
  // selects). A dropped Sheet is editable.
  editable as Bool

  // Lets the user edit cells and move images (a read-only sheet only
  // selects). A dropped Sheet is editable.
  editable=(value as Bool)

  // Shows a document: its cells, column widths, row heights and images.
  document(document as SheetDocument) as Sheet

  // The document showing.
  getDocument() as SheetDocument

  // Moves the active cell.
  activeCell(position as SheetPosition) as Sheet

  // The active cell.
  getActiveCell() as SheetPosition

  // Selects a block of cells (null: just the active cell).
  selection(selection as SheetSelection) as Sheet

  // The selected block, or null.
  getSelection() as SheetSelection or Null

  // Selects an image by id (null: none).
  selectedImage() as Sheet

  // Selects an image by id (null: none).
  selectedImage(imageId as String) as Sheet

  // The selected image's id, or null.
  getSelectedImage() as String or Null

  // Lets the user edit cells and move images (a read-only sheet only
  // selects). A dropped Sheet is editable.
  editable(editable as Bool) as Sheet

  // Whether the user can edit the sheet.
  isEditable() as Bool

  // Whether the user is typing in a cell: what is typed is not in the
  // document yet (`commitEdit`).
  isEditing() as Bool

  // Ends an open cell edit and keeps what was typed (`onCellCommit`), as
  // Enter does without moving.
  commitEdit() as Sheet

  // The active cell or the selection moved (the sheet keeps it already).
  onSelectionChange(fn as Fn(SheetSelectionChange))

  // A cell was edited: its position and the text typed. Parse it, compute
  // what depends on it, and show the new document.
  onCellCommit(fn as Fn(SheetCellCommit))

  // A column or row was dragged to a new size.
  onCellResize(fn as Fn(SheetResize))

  // An image was selected, moved, resized, deleted, or double-clicked to
  // edit.
  onImageAction(fn as Fn(SheetImageAction))

  // The selected cells were cleared (Delete).
  onClear(fn as Fn(SheetClear))

  // The fill handle was dragged across cells.
  onFill(fn as Fn(SheetFill))

  // Undo or redo was pressed in the grid (a cell being edited keeps its own
  // undo); `preventDefault()` when the program did it.
  onHistory(fn as Fn(SheetHistoryRequest))
}

// A spreadsheet: its cells by address, its column widths and row heights, and
// its images.
class SheetDocument {
  // The document format's version (1).
  version as Num

  // The cells that have something in them, by address ("A1").
  cells as Map(of String, SheetCell)

  // Column widths in pixels, by column letter ("A"); others are the default.
  cols as Map(of String, Num)

  // Row heights in pixels, by row number; others are the default.
  rows as Map(of String, Num)

  // Images floating over the cells.
  images as List(of SheetImage)
}

// A cell coordinate, optionally with a pixel offset for an anchored image.
class SheetPosition {
  // The column, from 1 (A).
  col as Num

  // The row, from 1.
  row as Num

  // An image's offset into the cell, across, in pixels.
  dx as Num or Null

  // An image's offset into the cell, down, in pixels.
  dy as Num or Null
}

// A block of cells, from one corner to the opposite one.
class SheetSelection {
  // Where the selection started (the anchor).
  start as SheetPosition

  // Where it ends (the active cell's corner).
  end as SheetPosition
}

// The active cell or the selection moved.
class SheetSelectionChange(of T as Sheet) {
  // The active cell.
  active as SheetPosition

  // The selected block, or null for just the active cell.
  selection as SheetSelection or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A cell was edited.
class SheetCellCommit(of T as Sheet) {
  // The cell.
  position as SheetPosition

  // Raw editor text; formula parsing and value coercion belong to the app.
  text as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A column or row was dragged to a new size.
class SheetResize(of T as Sheet) {
  // "column" or "row".
  axis as "column" or "row"

  // Its number, from 1.
  index as Num

  // Its new size, in pixels.
  size as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The user did something to an image: selected, moved, resized, deleted, or
// asked to edit it.
class SheetImageAction(of T as Sheet) {
  // "select", "move", "resize", "delete" or "edit-request".
  type as String

  // The image (null: a select that selected none).
  imageId as String or Null

  // A move's or resize's new anchor.
  anchor as SheetPosition or Null

  // A resize's new width.
  w as Num or Null

  // A resize's new height.
  h as Num or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The selected cells were cleared (Delete).
class SheetClear(of T as Sheet) {
  // The cells to clear.
  selection as SheetSelection

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The fill handle was dragged: copy the source cell across the selection.
class SheetFill(of T as Sheet) {
  // The cell to copy (and continue a series from).
  origin as SheetPosition

  // The cells to fill.
  selection as SheetSelection

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Undo or redo was asked for with its key in the sheet.
class SheetHistoryRequest(of T as Sheet) {
  // "undo" or "redo".
  action as "undo" or "redo"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // The program did it.
  preventDefault()
}

// One cell: its formula or value and its look.
class SheetCell {
  // The cell's formula as typed (`=A1+B1`), if it has one.
  f as String or Null

  // The value the cell shows (a formula's result, or what was typed).
  v as String or Num or Bool or Null

  // The cell's text is bold.
  bold as Bool or Null

  // The cell's text is italic.
  italic as Bool or Null

  // How the cell's text is aligned: "left", "center" or "right".
  align as "left" or "right" or "center" or Null

  // How a number shows: "number", "currency" or "percent".
  fmt as "number" or "currency" or "percent" or Null
}

// An image floating over the cells: a picture by address, or a drawing's SVG
// markup.
class SheetImage {
  // The image's id (its actions name it).
  id as String

  // "image" (a picture by address) or "markup" (drawn from SVG markup).
  kind as String

  // The cell its top-left corner is pinned to, and the offset into it.
  anchor as SheetPosition

  // The image's width, in pixels.
  w as Num

  // The image's height, in pixels.
  h as Num

  // A picture's address.
  src as String or Null

  // A picture's description, for screen readers.
  alt as String or Null

  // A drawing's SVG markup.
  markup as String or Null
}
