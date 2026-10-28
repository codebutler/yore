// import "gui/palette" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A search the Command Palette offers besides its commands: a query that
// starts with its prefix searches its items (Wrench's symbols, a file list),
// and a pick reports the item's id. Give it to `Window.addPaletteSearch`. A
// search whose prefix is empty takes every plain query; the commands are then
// typed after `>`.
class PaletteSearch {
  // A search a query starting with `prefix` ("@") reaches; `placeholder` is
  // the field's hint while it is in use.
  construct new(prefix as String, placeholder as String)

  // Sets the rows the search offers; an open palette follows.
  items as List(of QuickOpenItem)

  // Sets the rows the search offers; an open palette follows.
  items=(value as List(of QuickOpenItem))

  // Sets what the list says when nothing matches; null for the default.
  empty as String or Null

  // Sets what the list says when nothing matches; null for the default.
  empty=(value as String or Null)

  // What a query starts with to reach the search.
  getPrefix() as String

  // The field's hint while the search is in use.
  getPlaceholder() as String

  // Sets the rows the search offers; an open palette follows.
  items(rows as List(of QuickOpenItem)) as PaletteSearch

  // The rows the search offers.
  getItems() as List(of QuickOpenItem)

  // Sets what the list says when nothing matches; null for the default.
  empty() as PaletteSearch

  // Sets what the list says when nothing matches; null for the default.
  empty(text as String) as PaletteSearch

  // What the list says when nothing matches, or null for the default.
  getEmpty() as String or Null

  // The palette began using the search: set its items now if they change.
  onItemsNeeded(fn as Fn(PaletteSearchItemsNeededEvent))

  // A row was picked: its id. The palette has closed.
  onPick(fn as Fn(QuickOpenPick))
}

// A quick-open palette: a query field over a list that narrows as it is typed
// (fuzzy, best first), hung from the top of a box. Picking a row closes it
// and reports `onPick`; Escape or a press outside closes it too (`onDismiss`,
// after a pick as well). Open one with `openQuickOpen`.
class QuickOpen is Popover {
  // A row was picked (Enter, or a click): its id. The palette has closed.
  onPick(fn as Fn(QuickOpenPick))
}

// One row of a quick-open palette.
class QuickOpenItem {
  // The row's id: `onPick` reports it.
  id as String

  // What the query matches, and the row's text.
  label as String

  // Dim text after it (a symbol's class and file).
  detail as String or Null

  // More text the query matches, never shown or marked (a preset's folder
  // path). A match here ranks below a like match in the label.
  keywords as String or Null

  // A glyph before it (the symbol's kind).
  icon as String or Null

  // The key that runs it too, at the row's end (a command's "F5").
  shortcut as String or Null

  // A checkmark at the row's end: a toggle that is on.
  checked as Bool or Null

  // How `checked` shows: a check mark ("check", the default) or a radio dot
  // ("radio", the chosen one of a set).
  indicator as "check" or "radio" or Null

  // Dims the row: it is listed but cannot be picked.
  disabled as Bool or Null

  // A chevron at the row's end: picking it opens a list.
  opens as Bool or Null
}

// A row of a quick-open palette was picked.
class QuickOpenPick {
  // The row's id.
  id as String
}

// What a PaletteSearch's ItemsNeeded event carries.
class PaletteSearchItemsNeededEvent(of T as PaletteSearch) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
