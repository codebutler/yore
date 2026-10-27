// import "gui/toolbar-item" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A widget an app offers for its window's toolbar beside its commands: a
// search field, a zoom picker, anything that is not one button.
class ToolbarItem {
  // Makes an item with an id and the label that says what it is.
  construct new(id as String, label as String)

  // The id the toolbar's arrangement names it by.
  id as String // read-only

  // Sets the label that says what the item is.
  label as String

  // Sets the label that says what the item is.
  label=(value as String)

  // Sets the glyph that stands for the item where it is offered ("" or null
  // for none).
  icon as String or Null

  // Sets the glyph that stands for the item where it is offered ("" or null
  // for none).
  icon=(value as String or Null)

  // Sets the widget the item shows on the toolbar. The item owns it: the
  // toolbar moves it rather than making it again when the arrangement
  // changes, and it is disposed when another content replaces it or the item
  // leaves its window.
  content as Widget or Null

  // Sets the widget the item shows on the toolbar. The item owns it: the
  // toolbar moves it rather than making it again when the arrangement
  // changes, and it is disposed when another content replaces it or the item
  // leaves its window.
  content=(value as Widget or Null)

  // Sets the label that says what the item is.
  label(value as String) as ToolbarItem

  // The label that says what the item is.
  getLabel() as String

  // Sets the glyph that stands for the item where it is offered ("" or null
  // for none).
  icon() as ToolbarItem

  // Sets the glyph that stands for the item where it is offered ("" or null
  // for none).
  icon(name as String) as ToolbarItem

  // The glyph that stands for the item, or null.
  getIcon() as String or Null

  // Sets the widget the item shows on the toolbar. The item owns it: the
  // toolbar moves it rather than making it again when the arrangement
  // changes, and it is disposed when another content replaces it or the item
  // leaves its window.
  content() as ToolbarItem

  // Sets the widget the item shows on the toolbar. The item owns it: the
  // toolbar moves it rather than making it again when the arrangement
  // changes, and it is disposed when another content replaces it or the item
  // leaves its window.
  content(widget as Widget) as ToolbarItem

  // The widget the item shows on the toolbar, or null.
  getContent() as Widget or Null
}
