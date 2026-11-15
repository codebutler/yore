// import "gui/design-surface-geom" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A size, in pixels.
class DesignSize {
  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num
}

// One item on a design surface: where it is and how it may be edited.
class DesignItem(of T as DesignSurface) {
  // The item's id: what the surface's events report.
  id as String

  // What the item's widget was built from, when that can change: a new key (a
  // different object in the slot) asks for a new widget; the same key keeps
  // the widget while the item moves and resizes.
  contentKey as String or Null

  // The narrowest a resize may make it.
  minWidth as Num or Null

  // The shortest a resize may make it.
  minHeight as Num or Null

  // Whether it shows resize handles. Default true.
  resizable as Bool or Null

  // Whether a click or a marquee selects it. Default true.
  selectable as Bool or Null

  // Selectable but never moved or resized.
  locked as Bool or Null

  // Not drawn, not hit and never edited on the surface, yet it may stay in
  // the selection: another view (an outline) can still select it.
  hidden as Bool or Null

  // The container item this one sits in. Its x/y are then relative to that
  // item's top-left, it is drawn inside it (clipped to it), and it moves and
  // hides with it. A missing, unknown or cyclic parent means the surface.
  parent as String or Null

  // Which of its container's named child containers it sits in (`itemSlot`: a
  // split's pane); x/y are then in that slot's frame. A slot the container
  // has not registered means its first.
  slot as String or Null

  // Items can be drawn into this one and dropped onto it (a frame).
  container as Bool or Null

  // A container whose children FLOW (a row or column box) instead of sitting
  // at their x/y. Needs `container`.
  flow as DesignFlow or Null

  // How each axis is sized (sdk/gui/sizing.ts): Fixed uses width/height; Hug
  // is the content's size, measured; Fill takes its flow container's space (a
  // share along the flow, stretched across it). A positioned item that Fills
  // has its stretched rectangle as width/height already — its host keeps the
  // margins. Absent = Fixed on both axes.
  sizing as DesignSizing or Null

  // How many columns it spans in a grid flow container (whole, at least 1;
  // anything else is one). Ignored outside a grid.
  span as Num or Null

  // The left edge.
  x as Num

  // The top edge.
  y as Num

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a press on a design surface does.
class DesignTool {
  // `pointer`: select and move; `create`: draw a new item; `interact`: the
  // pointer goes to one item's widget.
  kind as String

  // What to create, reported in the `create` change.
  token as String or Null

  // The item whose widget takes the pointer.
  id as String or Null
}

// Geometry is in the frame of the item's parent (the surface when it has
// none). A `create` or `move` that carries `parent` lands in that container
// (`null` = the surface): a create's rect and a move's dx/dy are then in the
// NEW parent's frame (new x = old x + dx). Without `parent`, nothing changes
// container — the shape a flat surface (Slide) always receives.
class DesignChange(of T as DesignSurface) {
  // What the gesture proposes: `create` a new item (its rect), `move` items
  // (by dx/dy), or `resize` one (its new rect).
  type as String

  // The create tool's token (what to make).
  token as String or Null

  // Drawn by a drag (false: a click, the default size).
  dragged as Bool or Null

  // The container it lands in (null: the surface); absent when it stays where
  // it is.
  parent as String or Null

  // The container's slot it lands in, when the container has slots.
  slot as String or Null

  // Its place among a flow container's children.
  index as Num or Null

  // The left edge.
  x as Num or Null

  // The top edge.
  y as Num or Null

  // The width, in pixels.
  width as Num or Null

  // The height, in pixels.
  height as Num or Null

  // The items moved.
  ids as List(of String) or Null

  // How far right they move.
  dx as Num or Null

  // How far down they move.
  dy as Num or Null

  // Where each item lands, when it leaves a flow container.
  positions as List(of DesignPosition) or Null

  // The item resized.
  id as String or Null

  // The handle dragged: which axes the user sized (e/w width, n/s height, a
  // corner both).
  handle as "nw" or "n" or "ne" or "e" or "se" or "s" or "sw" or "w" or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A rectangle, in pixels, in its parent's frame.
class DesignRect {
  // The left edge.
  x as Num

  // The top edge.
  y as Num

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num
}

// A flow container's layout — the toolkit's row/column box, closed.
class DesignFlow {
  // Children side by side (`row`), stacked (`column`) or in `columns` equal
  // columns (`grid`).
  direction as "row" or "column" or "grid"

  // A grid's column count.
  columns as Num or Null

  // A grid's Row Sizes: whitespace-separated shares ("1 1 2" is three rows,
  // the last twice as tall); absent for rows sized by content.
  rowSizes as String or Null

  // The space between children, in pixels.
  gap as Num

  // The space inside the container's edge, in pixels.
  padding as Num

  // Where the children sit along the flow.
  justify as "start" or "center" or "end" or "between" or "around"

  // Where the children sit across the flow.
  align as "start" or "center" or "end" or "stretch" or "baseline"
}

// How each axis of an item is sized.
class DesignSizing {
  // The width's mode.
  width as "fixed" or "hug" or "fill"

  // The height's mode.
  height as "fixed" or "hug" or "fill"
}

// Where one item lands when a move carries it out of a flow.
class DesignPosition {
  // The item.
  id as String

  // Its left, in its new parent's frame.
  x as Num

  // Its top, in its new parent's frame.
  y as Num
}
