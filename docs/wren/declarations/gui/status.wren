// import "gui/status" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record EmptyStateOptions {
  overlay as Bool or Null
  variant as "inline" or "overlay" or "padded-overlay" or Null
}

record ShareStatusInfo {
  role as "host" or "peer" or Null
  state as String or Null
  memberCount as Num or Null
  hostName as String or Null
}

// A small activity glyph that says something is loading while it is busy.
class Throbber is Widget {
  // Makes a throbber showing the glyph `icon`.
  construct new()

  // Makes a throbber showing the glyph `icon`.
  construct new(icon as String)

  // Marks it busy (loading) or idle.
  loading as Bool

  // Marks it busy (loading) or idle.
  loading=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Marks it busy (loading) or idle.
  loading() as Throbber

  // Marks it busy (loading) or idle.
  loading(on as Bool) as Throbber

  // Whether it is marked busy.
  isLoading() as Bool

  // `loading()` that follows a signal.
  bindLoading(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Throbber
}

// A small figure with its caption above it — a status panel's "RX bytes / 1.2
// MB". Its `value` is the figure's text.
class StatTile is Widget {
  // Makes a tile with its caption and figure.
  construct new()

  // Makes a tile with its caption and figure.
  construct new(label as String)

  // Makes a tile with its caption and figure.
  construct new(label as String, value as String)

  // The figure's label, for styling it.
  valueWidget as Text // read-only

  // Shows `text` as the figure.
  value as String

  // Shows `text` as the figure.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Shows `text` as the figure.
  value(text as String) as StatTile

  // The figure's text.
  getValue() as String

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as StatTile
}

// An inline banner with a tinted left rule: an info note, or an error.
class Notice is Widget {
  // Makes a banner in the "info" (accent) or "error" (danger) tone.
  construct new()

  // Makes a banner in the "info" (accent) or "error" (danger) tone.
  construct new(tone as "info" or "error")
}

// A small rounded pill for a count or a status ("3", "new"), or — with
// `dot(size)` — a round status light with no text (online, busy, off).
class Badge is Widget {
  // Makes a badge, with its text if one is given.
  construct new()

  // Makes a badge, with its text if one is given.
  construct new(text as String)

  // Fills the badge with a colour (a dot's light).
  light as Color or Null

  // Fills the badge with a colour (a dot's light).
  light=(value as Color or Null or Signal(of Color or Null) or Computed(of Color or Null) or (Fn() as Color or Null))

  // Draws a 1px ring inside the badge's edge.
  ring as Color or Null

  // Draws a 1px ring inside the badge's edge.
  ring=(value as Color or Null or Signal(of Color or Null) or Computed(of Color or Null) or (Fn() as Color or Null))

  // Makes the badge a round light `size` pixels across, with no text and no
  // colour until it is lit (`light`).
  dot() as Badge

  // Makes the badge a round light `size` pixels across, with no text and no
  // colour until it is lit (`light`).
  dot(size as Num) as Badge

  // Fills the badge with a colour (a dot's light).
  light() as Badge

  // Fills the badge with a colour (a dot's light).
  light(color as Color) as Badge

  // The colour `light` filled the badge with, or null where it is not lit
  // (its own look).
  getLight() as Color or Null

  // `light()` that follows a signal.
  bindLight(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Badge

  // Draws a 1px ring inside the badge's edge.
  ring() as Badge

  // Draws a 1px ring inside the badge's edge.
  ring(color as Color) as Badge

  // The colour of the ring `ring` drew inside the badge's edge, or null where
  // there is none.
  getRing() as Color or Null

  // `ring()` that follows a signal.
  bindRing(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Badge

  // Makes the badge glow: a soft halo in `blurColor` and a 2px ring.
  glow(blurColor as Color) as Badge

  // Makes the badge glow: a soft halo in `blurColor` and a 2px ring.
  glow(blurColor as Color, ringColor as Color) as Badge
}

// The YoreLink chip: while a document is shared, who hosts it and how many
// are here.
class ShareStatus is Widget {
  // A YoreLink chip, hidden until something is shared.
  construct new()

  // Follows `document`'s sharing: shown while it is shared, hidden when it is
  // not, and a click opens its share sheet.
  document(document as Document) as ShareStatus

  // Shows the chip for a session as `info` describes it.
  show(info as ShareStatusInfo) as ShareStatus

  // Hides the chip (nothing is shared).
  clear() as ShareStatus
}

// The dim, italic note an empty list or pane shows ("No tasks yet").
class EmptyState is Text {
  // Makes a note with its text; with no text it centres itself over its
  // parent.
  construct new()

  // Makes a note with its text; with no text it centres itself over its
  // parent.
  construct new(text as String)

  // Makes a note with its text; with no text it centres itself over its
  // parent.
  construct new(text as String, opts as EmptyStateOptions)
}
