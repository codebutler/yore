// import "gui/sizing" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// How one axis of a widget is sized: fixed (a size), hug (its content's size)
// or fill (its container's space, at least its content minimum), with
// optional min and max.
class AxisSizing {
  // "fixed", "hug" or "fill".
  mode as String

  // A fixed size, in pixels.
  size as Num or Null

  // The smallest size, in pixels. Overrides Fill's content minimum; zero lets
  // a scrolling viewport shrink below its content.
  min as Num or Null

  // The largest size, in pixels.
  max as Num or Null

  // A Fill child's share of the free space (2 takes twice what 1 takes).
  share as Num or Null
}
