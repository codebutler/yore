// import "gui/values" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ColorPickerPanelOptions {
  fixed as Bool or Null
  value as Color or Null
  transaction as "once" or "repeat" or Null
}

// A progress bar: how much of a task is done, or an animated bar when that is
// unknown.
class Progress is Widget {
  // Makes a progress bar at a value out of max (null: unknown, animated).
  construct new()

  // Makes a progress bar at a value out of max (null: unknown, animated).
  construct new(value as Num)

  // Makes a progress bar at a value out of max (null: unknown, animated).
  construct new(value as Num, max as Num)

  // Sets how much is done, between min and max (null: unknown, animated).
  value as Num or Null

  // Sets how much is done, between min and max (null: unknown, animated).
  value=(value as Num or Null or Signal(of Num or Null) or Computed(of Num or Null) or (Fn() as Num or Null))

  // Sets the value that means none done (0 by default).
  min as Num

  // Sets the value that means none done (0 by default).
  min=(value as Num)

  // Sets the value that means all done.
  max as Num

  // Sets the value that means all done.
  max=(value as Num)

  // Sets how much is done, between min and max (null: unknown, animated).
  value() as Progress

  // Sets how much is done, between min and max (null: unknown, animated).
  value(value as Num) as Progress

  // Sets the value that means none done (0 by default).
  min(value as Num) as Progress

  // The value that means none done.
  getMin() as Num

  // Sets the value that means all done.
  max(value as Num) as Progress

  // The value that means all done.
  getMax() as Num

  // Follows a signal with how much is done.
  bindValue(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Progress

  // Draws the bar as chunky blocks.
  chunky() as Progress

  // Sets how much is done as a fraction, from 0 to 1.
  fraction(value as Num) as Progress

  // Whether how much is done is unknown.
  isIndeterminate() as Bool

  // How much is done, between min and max (min while unknown).
  getValue() as Num
}

// A slider: the user drags its thumb (or uses the arrow keys) to pick a
// number in a range.
class Slider is Widget {
  // Makes a slider at a value, between min and max, moving in steps of step.
  construct new()

  // Makes a slider at a value, between min and max, moving in steps of step.
  construct new(valueOrOpts as Num or NumericRange)

  // Makes a slider at a value, between min and max, moving in steps of step.
  construct new(valueOrOpts as Num or NumericRange, min as Num)

  // Makes a slider at a value, between min and max, moving in steps of step.
  construct new(valueOrOpts as Num or NumericRange, min as Num, max as Num)

  // Makes a slider at a value, between min and max, moving in steps of step.
  construct new(valueOrOpts as Num or NumericRange, min as Num, max as Num, step as Num)

  // How far PageUp/PageDown move the value (a scroll bar's LargeChange).
  // Omitted, a page is a tenth of the range.
  pageStep as Num

  // How far PageUp/PageDown move the value (a scroll bar's LargeChange).
  // Omitted, a page is a tenth of the range.
  pageStep=(value as Num)

  // Sets which way the track runs: "horizontal" or "vertical" (min at the
  // bottom).
  orientation as "horizontal" or "vertical"

  // Sets which way the track runs: "horizontal" or "vertical" (min at the
  // bottom).
  orientation=(value as "horizontal" or "vertical")

  // Sets the smallest value.
  min as Num

  // Sets the smallest value.
  min=(value as Num)

  // Sets the largest value.
  max as Num

  // Sets the largest value.
  max=(value as Num)

  // Sets how far one arrow key moves the value.
  step as Num

  // Sets how far one arrow key moves the value.
  step=(value as Num)

  // Moves the thumb to a value.
  value as Num

  // Moves the thumb to a value.
  value=(value as Num or Signal(of Num) or Computed(of Num) or (Fn() as Num))

  // Draws marks on the track at given values, each optionally labelled under
  // it.
  marks as List(of SliderMark)

  // Draws marks on the track at given values, each optionally labelled under
  // it.
  marks=(value as List(of SliderMark) or Signal(of List(of SliderMark)) or Computed(of List(of SliderMark)) or (Fn() as List(of SliderMark)))

  // Maps values to the track piecewise: each segment's values take its share
  // of the track.
  valueScale as List(of SliderSegment)

  // Maps values to the track piecewise: each segment's values take its share
  // of the track.
  valueScale=(value as List(of SliderSegment))

  // Stand the slider up: the track runs bottom (min) to top (max). The
  // declared axis is shared state — renderers realize genuinely vertical
  // geometry, hit testing and focus from it — and it is announced as
  // `aria-orientation`. Keys mean the same in both axes (Up/Right increase,
  // Down/Left decrease, PageUp/PageDown, Home/End).
  vertical() as Slider

  // Stand the slider up: the track runs bottom (min) to top (max). The
  // declared axis is shared state — renderers realize genuinely vertical
  // geometry, hit testing and focus from it — and it is announced as
  // `aria-orientation`. Keys mean the same in both axes (Up/Right increase,
  // Down/Left decrease, PageUp/PageDown, Home/End).
  vertical(on as Bool) as Slider

  // How far PageUp/PageDown move the value (a scroll bar's LargeChange).
  // Omitted, a page is a tenth of the range.
  pageStep(step as Num) as Slider

  // Sets which way the track runs: "horizontal" or "vertical" (min at the
  // bottom).
  orientation(orientation as "horizontal" or "vertical") as Slider

  // Which way the track runs.
  getOrientation() as "horizontal" or "vertical"

  // Sets the smallest value.
  min(value as Num) as Slider

  // The smallest value.
  getMin() as Num

  // Sets the largest value.
  max(value as Num) as Slider

  // The largest value.
  getMax() as Num

  // Sets how far one arrow key moves the value.
  step(value as Num) as Slider

  // How far one arrow key moves the value.
  getStep() as Num

  // How far PageUp/PageDown move the value (a tenth of the range where none
  // was set).
  getPageStep() as Num

  // Moves the thumb to a value.
  value(value as Num) as Slider

  // The value the slider shows.
  getValue() as Num

  // Draws marks on the track at given values, each optionally labelled under
  // it.
  marks(marks as List(of SliderMark)) as Slider

  // Follows a signal with the slider's marks.
  bindMarks(signal as Signal(of List(of SliderMark)) or Computed(of List(of SliderMark)) or (Fn() as List(of SliderMark))) as Slider

  // The marks drawn on the track (empty when there are none).
  getMarks() as List(of SliderMark)

  // Maps values to the track piecewise: each segment's values take its share
  // of the track.
  valueScale(segments as List(of SliderSegment)) as Slider

  // The piecewise scale from values to the track (empty when linear).
  getValueScale() as List(of SliderSegment)

  // Follows a signal with the slider's value.
  bindValue(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Slider

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Input writes the cell.
  linkValue(cell as Signal(of Num)) as Slider

  // The user moved the thumb: the new value, and what moved it ("pointer" for
  // a drag or a track click, "key" for a key or an assistive step).
  onInput(fn as Fn(SliderInputEvent))

  // The user settled the thumb: the value, once they let go of it, press a
  // key, or release a held key (its repeats move the value live, through
  // `onInput`, and settle once), and what settled it ("pointer" or "key").
  onChange(fn as Fn(SliderChangeEvent))
}

// The trigger: a swatch button that opens a `ColorPickerPanel` beneath
// itself.
class ColorPicker is Button {
  // A swatch showing `value` (black by default).
  construct new()

  // A swatch showing `value` (black by default).
  construct new(value as Color)

  // Set the colour the swatch shows. Reports nothing.
  value as Color

  // Set the colour the swatch shows. Reports nothing.
  value=(value as Color or Signal(of Color) or Computed(of Color) or (Fn() as Color))

  // Set the colour the swatch shows. Reports nothing.
  value(color as Color) as ColorPicker

  // Follows a signal with the colour the swatch shows (`value`).
  bindValue(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as ColorPicker

  // The colour the swatch shows.
  getValue() as Color

  // Whether its panel is open.
  isOpen() as Bool

  // Closes its panel (as a cancel, when one is open).
  close()

  // Opens its panel, or closes it when open (under `anchor`, or the swatch).
  toggle()

  // Opens its panel, or closes it when open (under `anchor`, or the swatch).
  toggle(anchor as ScreenBounds)

  // Opens its panel under `anchor` (the swatch by default).
  open()

  // Opens its panel under `anchor` (the swatch by default).
  open(anchor as ScreenBounds)

  // A colour was previewed, committed or cancelled in the open panel.
  onChange(fn as Fn(ColorChange))

  // Fires as the popover opens, before any colour is reported. A caller that
  // must capture host state the popover is about to disturb — Page saves its
  // editor selection, which focus moving into the panel would otherwise
  // collapse — hangs it here.
  onOpen(fn as Fn(ColorPickerOpenEvent))
}

// The picker body: palette grid, theme row, recents, a hex field and the
// "Different in dark mode" split.
class ColorPickerPanel is Widget {
  // A panel open on `options.value`.
  construct new()

  // A panel open on `options.value`.
  construct new(options as ColorPickerPanelOptions)

  // The value the panel opened with — what `cancel` restores.
  initialValue as Color // read-only

  // True once this panel has reported a `commit` or a `cancel`; the popover
  // host reads it so a dismissal after a commit is not also a cancel.
  settled as Bool // read-only

  // The live provisional value.
  currentValue() as Color

  // Whether the colour is split into light and dark halves.
  isSplit() as Bool

  // The half the hex field and the palette edit while split.
  activeHalf() as "light" or "dark"

  // Set a colour's opacity from the graphical 0–100% control.
  setOpacity(percent as Num)

  // Split the colour into light and dark halves (both starting at the hex it
  // paints now), or join it back into the active half's hex. Previews.
  setSplit(on as Bool)

  // Choose which half the hex field and the palette edit while split.
  editHalf(half as "light" or "dark")

  // Move the roving grid cursor and preview what it lands on. Value-only: no
  // widget crosses the boundary, the cursor is an index into the model.
  moveFocus(direction as "left" or "right" or "up" or "down")

  // Commit whatever the cursor — or the hex field — currently holds.
  activateFocus()

  // Abandon the gesture: report the opening value once, and only once.
  cancel()

  // A colour was previewed, committed or cancelled.
  onChange(fn as Fn(ColorChange))
}

// A mark on a slider's track at one value, optionally labelled under it.
class SliderMark {
  // The value the mark stands at.
  value as Num

  // How it is drawn: "solid" (the default), "hollow", "hatched" or "none".
  tone as "solid" or "hollow" or "hatched" or "none" or Null

  // Text drawn under the track, centred on the mark.
  label as String or Null

  // Whether PageUp/PageDown stop at it (true when left out).
  pageStop as Bool or Null
}

// One piece of a slider's piecewise scale: the values from `from` to `to`
// take `share` of the track (shares are relative to their sum).
class SliderSegment {
  // The value the piece starts at.
  from as Num

  // The value the piece ends at.
  to as Num

  // How much of the track it takes, relative to the other pieces.
  share as Num
}

// One immutable colour report.
class ColorChange(of T as Widget) {
  // The colour.
  value as Color

  // `preview` while choosing, `commit` when chosen, `cancel` (with the
  // opening colour) when dismissed.
  phase as "preview" or "commit" or "cancel"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Slider's Input event carries.
class SliderInputEvent(of T as Slider) {
  // The user moved the thumb: the new value, and what moved it ("pointer" for
  // a drag or a track click, "key" for a key or an assistive step).
  value as Num

  // The user moved the thumb: the new value, and what moved it ("pointer" for
  // a drag or a track click, "key" for a key or an assistive step).
  cause as "pointer" or "key" or "program"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Slider's Change event carries.
class SliderChangeEvent(of T as Slider) {
  // The user settled the thumb: the value, once they let go of it, press a
  // key, or release a held key (its repeats move the value live, through
  // `onInput`, and settle once), and what settled it ("pointer" or "key").
  value as Num

  // The user settled the thumb: the value, once they let go of it, press a
  // key, or release a held key (its repeats move the value live, through
  // `onInput`, and settle once), and what settled it ("pointer" or "key").
  cause as "pointer" or "key" or "program"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ColorPicker's Open event carries.
class ColorPickerOpenEvent(of T as ColorPicker) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
