// import "gui/drag-reorder" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// An item dropped at another place in its own strip: move `item` before
// `target` (after it when `after`).
class ItemReorder(of T as Widget) {
  // The id of the item that moved.
  item as String

  // The id of the item it was dropped on.
  target as String

  // Whether it goes after the target (it landed on the target's trailing
  // half).
  after as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// An item from ANOTHER strip of the same kind dropped here: before `target`
// (after it when `after`; null: at the end).
class ItemAdopt(of T as Widget) {
  // The id of the item, in the strip it came from.
  item as String

  // The id of the item it was dropped on, or null when it landed past the
  // last one.
  target as String or Null

  // Whether it goes after the target.
  after as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
