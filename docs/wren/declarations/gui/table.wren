// import "gui/table" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Tables of rows and cells: `Table` and the parts it makes (`TableHead`,
// `TableBody`, `TableRow`, `TableCell`, `TableHeaderCell`).
class Table is Widget {
  // Makes an empty table.
  construct new()

  // The table's header section (made, at the top, the first time it is asked
  // for; made again if it was taken out or disposed).
  head() as TableHead

  // The table's body section (made, after the header, the first time it is
  // asked for; made again if it was taken out or disposed).
  body() as TableBody

  // Sizes columns by the first row alone (fast, predictable widths).
  fixedLayout() as Table
}

// The body rows of a table: made by its table (`Table.body()`).
class TableBody is Widget {
  // Adds a row at the end and gives it back.
  row() as TableRow
}

// One cell of a table row: made by its row (`cell()`).
class TableCell is Widget {
  // Spans `value` columns.
  columnSpan as Num or Null

  // Spans `value` columns.
  columnSpan=(value as Num or Null)

  // Spans `value` columns.
  columnSpan() as TableCell

  // Spans `value` columns.
  columnSpan(value as Num) as TableCell

  // How many columns the cell spans, or null where it was never given a span
  // (one).
  getColumnSpan() as Num or Null
}

// The header rows of a table: made by its table (`Table.head()`).
class TableHead is Widget {
  // Adds a row at the end and gives it back.
  row() as TableRow
}

// A header cell, the caption of a column (or row): made by its row
// (`headerCell()`).
class TableHeaderCell is Widget {
  // Draws it as a data grid's column header (with the sort affordance when
  // `sortable`).
  dataHeader() as TableHeaderCell

  // Draws it as a data grid's column header (with the sort affordance when
  // `sortable`).
  dataHeader(sortable as Bool) as TableHeaderCell
}

// One row of a table: made by its head or body (`row()`).
class TableRow is Widget {
  // Adds a cell at the end (with its text, if given) and gives it back.
  cell() as TableCell

  // Adds a cell at the end (with its text, if given) and gives it back.
  cell(text as String) as TableCell

  // Adds a header cell at the end (with its text, if given) and gives it
  // back.
  headerCell() as TableHeaderCell

  // Adds a header cell at the end (with its text, if given) and gives it
  // back.
  headerCell(text as String) as TableHeaderCell
}
