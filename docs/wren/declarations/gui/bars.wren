// import "gui/bars" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record SegmentedOption {
  value as String
  label as String
  icon as String or Null
  iconOnly as Bool or Null
  end as Bool or Null
  trailing as WidgetNode or Null
}

record SegmentedOptions {
  variant as "tabs" or "pill" or "pill-xs" or "strip" or "subtle" or "icons" or Null
  compact as Bool or Null
}

record StatusToggleLook {
  icon as String
  offIcon as String or Null
  tipOn as String
  tipOff as String
}

// A small icon toggle for a status bar — show or hide a sidebar, mute. A
// click flips it and reports the new state through `onToggle`; `pressed` (or
// `bindPressed`) sets it from the app's own state.
class StatusToggle is Button {
  // Makes a toggle, off, with its glyphs and tooltips (a sidebar's, when none
  // are given).
  construct new()

  // Makes a toggle, off, with its glyphs and tooltips (a sidebar's, when none
  // are given).
  construct new(look as StatusToggleLook)

  // Runs when a click flips the toggle, with its new state.
  onToggle(fn as Fn(StatusToggleToggleEvent))
}

// A thin vertical rule between groups of toolbar buttons. In an overflowed
// toolbar it becomes a menu separator.
class ToolbarSeparator is Widget {
  // Makes a separator.
  construct new()
}

// A control that picks one of a few values: filter buttons (All / Active /
// Completed), a tab strip over a body the caller owns, or the icon buttons
// that switch a list between views. Its `value` is the selected segment's; a
// click (or, on a tab strip, an arrow key) changes it and reports the new one
// through `onChange`. A strip over panes that should read as one framed
// control is a `TabbedPane`.
class Segmented is Widget {
  // Makes the control over `options` (for "icons", List and Icons when none
  // are given), the first selected.
  construct new()

  // Makes the control over `options` (for "icons", List and Icons when none
  // are given), the first selected.
  construct new(options as List(of SegmentedOption))

  // Makes the control over `options` (for "icons", List and Icons when none
  // are given), the first selected.
  construct new(options as List(of SegmentedOption), opts as SegmentedOptions)

  // Sets how the control is drawn (see `SegmentedVariant`). Its segments and
  // value stay; an "icons" control with no segments gets List and Icons.
  variant as "tabs" or "pill" or "pill-xs" or "strip" or "subtle" or "icons"

  // Sets how the control is drawn (see `SegmentedVariant`). Its segments and
  // value stay; an "icons" control with no segments gets List and Icons.
  variant=(value as "tabs" or "pill" or "pill-xs" or "strip" or "subtle" or "icons")

  // Draws a tab strip's tabs narrower, for a strip in a small window ("strip"
  // or "subtle").
  compact as Bool

  // Draws a tab strip's tabs narrower, for a strip in a small window ("strip"
  // or "subtle").
  compact=(value as Bool)

  // Replaces the segments with one per label (its value is the label). The
  // selected segment stays when a label still carries its value, else the
  // first is selected.
  segmentLabels as List(of String)

  // Replaces the segments with one per label (its value is the label). The
  // selected segment stays when a label still carries its value, else the
  // first is selected.
  segmentLabels=(value as List(of String))

  // The segments' glyphs, a `px-` icon name each, in their order: what an
  // "icons" control shows for each (its label is then the tooltip), and a
  // strip tab's glyph before its label. A segment with a glyph of its own
  // keeps it.
  segmentIcons as List(of String)

  // The segments' glyphs, a `px-` icon name each, in their order: what an
  // "icons" control shows for each (its label is then the tooltip), and a
  // strip tab's glyph before its label. A segment with a glyph of its own
  // keeps it.
  segmentIcons=(value as List(of String))

  // What the badge after each segment's label says, in their order ("" shows
  // none): how many things are new behind a tab. For a tab strip ("strip" or
  // "subtle").
  segmentBadges as List(of String)

  // What the badge after each segment's label says, in their order ("" shows
  // none): how many things are new behind a tab. For a tab strip ("strip" or
  // "subtle").
  segmentBadges=(value as List(of String) or Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String)))

  // How many segments, counted from the last, sit at a tab strip's far end as
  // their glyphs alone (each one's label is its tooltip), such as Find. For a
  // tab strip ("strip" or "subtle").
  endIcons as Num

  // How many segments, counted from the last, sit at a tab strip's far end as
  // their glyphs alone (each one's label is its tooltip), such as Find. For a
  // tab strip ("strip" or "subtle").
  endIcons=(value as Num)

  // The note shown while it has no segments ("" shows none).
  empty as String

  // The note shown while it has no segments ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Selects the segment whose value is `value`.
  value as String

  // Selects the segment whose value is `value`.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets how the control is drawn (see `SegmentedVariant`). Its segments and
  // value stay; an "icons" control with no segments gets List and Icons.
  variant(value as "tabs" or "pill" or "pill-xs" or "strip" or "subtle" or "icons") as Segmented

  // Draws a tab strip's tabs narrower, for a strip in a small window ("strip"
  // or "subtle").
  compact() as Segmented

  // Draws a tab strip's tabs narrower, for a strip in a small window ("strip"
  // or "subtle").
  compact(on as Bool) as Segmented

  // Whether a tab strip's tabs are drawn narrower.
  isCompact() as Bool

  // The look (`variant`).
  getVariant() as "tabs" or "pill" or "pill-xs" or "strip" or "subtle" or "icons"

  // Replaces the segments with one per label (its value is the label). The
  // selected segment stays when a label still carries its value, else the
  // first is selected.
  segmentLabels(labels as List(of String)) as Segmented

  // The segments' labels, in order.
  getSegmentLabels() as List(of String)

  // The segments' glyphs, a `px-` icon name each, in their order: what an
  // "icons" control shows for each (its label is then the tooltip), and a
  // strip tab's glyph before its label. A segment with a glyph of its own
  // keeps it.
  segmentIcons(names as List(of String)) as Segmented

  // The glyphs given with `segmentIcons`.
  getSegmentIcons() as List(of String)

  // What the badge after each segment's label says, in their order ("" shows
  // none): how many things are new behind a tab. For a tab strip ("strip" or
  // "subtle").
  segmentBadges(texts as List(of String)) as Segmented

  // What the segments' badges say.
  getSegmentBadges() as List(of String)

  // `segmentBadges()` that follows a signal.
  bindSegmentBadges(signal as Signal(of List(of String)) or Computed(of List(of String)) or (Fn() as List(of String))) as Segmented

  // How many segments, counted from the last, sit at a tab strip's far end as
  // their glyphs alone (each one's label is its tooltip), such as Find. For a
  // tab strip ("strip" or "subtle").
  endIcons(count as Num) as Segmented

  // How many segments sit at the strip's far end as glyphs.
  getEndIcons() as Num

  // The note shown while it has no segments ("" shows none).
  empty(text as String) as Segmented

  // The note shown while it has no segments.
  getEmpty() as String

  // Follows a signal of the note shown while it has no segments (see
  // `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Segmented

  // Selects the segment whose value is `value`.
  value(value as String) as Segmented

  // The selected segment's value.
  getValue() as String

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Segmented

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as Segmented

  // Runs when the user selects another segment, with its value.
  onChange(fn as Fn(SegmentedChangeEvent))
}

// A row of tool buttons along the top of a window. When the window is too
// narrow, the trailing buttons move into a » menu at its end and come back
// when there is room.
class Toolbar is Widget {
  // Makes an empty toolbar.
  construct new()
}

// The strip along the bottom of a window: status text, counts, small toggles.
// Every window footer is one.
class StatusBar is Widget {
  // Makes an empty status bar.
  construct new()
}

// What a StatusToggle's Toggle event carries.
class StatusToggleToggleEvent(of T as StatusToggle) {
  // Runs when a click flips the toggle, with its new state.
  on as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Segmented's Change event carries.
class SegmentedChangeEvent(of T as Segmented) {
  // Runs when the user selects another segment, with its value.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
