// import "gui/toolkit" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record AxisSizing {
  mode as "fixed" or "hug" or "fill"
  size as Num or Null
  min as Num or Null
  max as Num or Null
  share as Num or Null
}

record ColorPickerPanelOptions {
  value as Color or Null
  transaction as "once" or "repeat" or Null
}

record DialogButtonOptions {
  primary as Bool or Null
  mobile as Bool or Null
}

record FormRowOptions {
  labelWidth as "auto" or Num or Null
  gap as Num or Null
  align as "center" or "start" or Null
  justify as "between" or Null
  labelAlign as "left" or "right" or Null
}

record GlyphMetrics {
  box as Num
  icon as Num
  overlay as Num or Null
  overlayOffset as Num or Null
  inside as Num or Null
  badge as Num or Null
  accent as Num or Null
}

record GlyphOptions {
  isAlias as Bool or Null
  isShared as Bool or Null
  isSyncing as Bool or Null
  box as Num
  icon as Num
  overlay as Num or Null
  overlayOffset as Num or Null
  inside as Num or Null
  badge as Num or Null
  accent as Num or Null
}

record InputOptions {
  bare as Bool or Null
}

record LinkOptions {
  accented as Bool or Null
}

record ListboxOptions {
  anchor as Widget
  placement as "bottom-start" or "bottom-end" or "top-start" or "right-start" or "left-start" or "center" or Null
  gap as Num or Null
  matchWidth as Bool or Null
  maxHeight as Num or Null
  band as "desktop" or "sticky" or "windowBase" or "alwaysOnTop" or "dockGuide" or "modal" or "taskbar" or "dialog" or "menu" or Null
}

record ListDetailOptions {
  listHeader as Widget or Null
  detailHeader as Widget or Null
  detailBg as Color or Null
  mode as "px" or "ratio" or Null
  axis as "x" or "y" or Null
  persistKey as String or Null
  persistShown as Bool or Null
  min as Num or Null
  max as Num or Null
  defaultRatio as Num or Null
  defaultPx as Num or Null
  slotPx as Num or Null
  dividerPx as Num or Null
  dividerColor as Color or Null
  dividerHoverColor as Color or Null
  fixedPane as "a" or "b" or Null
}

record NumericBounds {
  min as Num or Null
  max as Num or Null
  step as Num or Null
}

record NumericRange {
  min as Num
  max as Num
  step as Num or Null
}

record OverlayOptions {
  dismissOnEscape as Bool or Null
  shadow as Bool or Null
  marker as "context-menu" or Null
}

record PopoverOptions {
  anchor as ScreenBounds
  content as Widget
  placement as "bottom-start" or "bottom-end" or "top-start" or "right-start" or "left-start" or "center" or Null
  matchWidth as Bool or Null
  band as "desktop" or "sticky" or "windowBase" or "alwaysOnTop" or "dockGuide" or "modal" or "taskbar" or "dialog" or "menu" or Null
  trigger as Widget or Null
}

record PrintOptions {
  title as String or Null
  orientation as "portrait" or "landscape" or Null
  margin as "normal" or "narrow" or "none" or Null
}

record QuickOpenItem {
  id as String
  label as String
  detail as String or Null
  icon as String or Null
  shortcut as String or Null
}

record QuickOpenMode {
  prefix as String
  items as List(of QuickOpenItem)
  empty as String or Null
}

record QuickOpenOptions {
  anchor as ScreenBounds
  items as List(of QuickOpenItem)
  placeholder as String
  empty as String or Null
  width as Num or Null
  modes as List(of QuickOpenMode) or Null
  query as String or Null
}

record SearchFieldOptions {
  placeholder as String or Null
}

record SplitViewOptions {
  mode as "px" or "ratio" or Null
  axis as "x" or "y" or Null
  persistKey as String or Null
  persistShown as Bool or Null
  min as Num or Null
  max as Num or Null
  defaultRatio as Num or Null
  defaultPx as Num or Null
  slotPx as Num or Null
  dividerPx as Num or Null
  dividerColor as Color or Null
  dividerHoverColor as Color or Null
  fixedPane as "a" or "b" or Null
}

record SurfaceOptions {
  shadow as Bool or Null
  marker as "context-menu" or Null
}

// The toolkit's widgets: build a window's content from the same fluent
// classes a TypeScript app uses.
class Toolkit {
  // Whether the user asked for less motion: animate nothing that only
  // decorates. (It reads the selected host's preference; GUI code never
  // selects a browser adapter.)
  static prefersReducedMotion() as Bool

  // The most recently committed custom colours, newest first. Theme colours
  // are never recents — the Theme row already offers every one.
  static recentColors() as List(of Color)

  // The hex a colour paints right now, in the environment's current accent
  // and mode. For formats that cannot carry a token or a pair — an exported
  // image, an HTML file for another program. Never store the result in place
  // of the `Color`: it is frozen, and stops following the theme. A hex has no
  // alpha, so the colour's opacity is dropped.
  static resolveColorHex(color as Color) as String

  // Opens a listbox on the desktop's floating layer, above its anchor by
  // default, at most 60% of the screen tall.
  static openListbox(options as ListboxOptions) as Listbox

  // Opens a quick-open palette on the desktop's floating layer.
  static openQuickOpen(options as QuickOpenOptions) as QuickOpen

  // Opens a popover on the desktop's floating layer.
  static openPopover(options as PopoverOptions) as Popover

  // The length the layout picks ("auto").
  static autoLength() as Length

  // As long as the content needs, wrapping allowed.
  static contentLength() as Length

  // A length in multiples of the text size.
  static em(value as Num) as Length

  // A grid track's share of the free space (`fr(1)`).
  static fr(value as Num) as Length

  // As long as the content is unwrapped.
  static maxContentLength() as Length

  // A length as a percentage of the container's.
  static percent(value as Num) as Length

  // A length in pixels.
  static px(value as Num) as Length

  // A length as a percentage of the screen's height.
  static viewportHeight(value as Num) as Length

  // A length as a percentage of the screen's width.
  static viewportWidth(value as Num) as Length

  // The user's accent colour, at an opacity from 0 to 1 (1 by default).
  static accentColor() as Color

  // The user's accent colour, at an opacity from 0 to 1 (1 by default).
  static accentColor(opacity as Num) as Color

  // The desktop's background colour, at an opacity.
  static backgroundColor() as Color

  // The desktop's background colour, at an opacity.
  static backgroundColor(opacity as Num) as Color

  // A button's face colour.
  static buttonColor() as Color

  // The danger colour (red), at an opacity.
  static dangerColor() as Color

  // The danger colour (red), at an opacity.
  static dangerColor(opacity as Num) as Color

  // The text colour, at an opacity (`foregroundColor(0.6)` for dim text).
  static foregroundColor() as Color

  // The text colour, at an opacity (`foregroundColor(0.6)` for dim text).
  static foregroundColor(opacity as Num) as Color

  // A fixed colour from `#rrggbb` (or `#rgb`), at an opacity.
  static hexColor(value as String) as Color

  // A fixed colour from `#rrggbb` (or `#rgb`), at an opacity.
  static hexColor(value as String, opacity as Num) as Color

  // A text field's background colour.
  static inputColor() as Color

  // A fixed colour from red, green and blue (0–255 each), at an opacity.
  static rgbColor(red as Num, green as Num, blue as Num) as Color

  // A fixed colour from red, green and blue (0–255 each), at an opacity.
  static rgbColor(red as Num, green as Num, blue as Num, opacity as Num) as Color

  // The sharing colour (a live YoreLink session's), at an opacity.
  static shareColor() as Color

  // The sharing colour (a live YoreLink session's), at an opacity.
  static shareColor(opacity as Num) as Color

  // A length in character widths (of the text's "0").
  static ch(value as Num) as Length

  // The success colour (green), at an opacity.
  static successColor() as Color

  // The success colour (green), at an opacity.
  static successColor(opacity as Num) as Color

  // No colour: black at opacity 0.
  static transparentColor() as Color

  // The warning colour (amber), at an opacity.
  static warningColor() as Color

  // The warning colour (amber), at an opacity.
  static warningColor(opacity as Num) as Color

  // A window's background colour.
  static windowColor() as Color
}

// The desktop assistant's animated character: a 64×64 sprite that plays
// gestures, dozes off, and moves its mouth to a speaking waveform (Butler).
class AssistantCharacter is Widget {
  // The character, awake and still.
  construct new()

  // Dozes off (true) or wakes up (false).
  asleep as Bool

  // Dozes off (true) or wakes up (false).
  asleep=(value as Bool)

  // Dozes off (true) or wakes up (false).
  asleep() as AssistantCharacter

  // Dozes off (true) or wakes up (false).
  asleep(value as Bool) as AssistantCharacter

  // Whether it is asleep.
  isAsleep() as Bool

  // Follows a signal of whether it is asleep (see `asleep`).
  bindAsleep(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as AssistantCharacter

  // Plays a gesture ("wave", "think", …; null: none). Re-applying the same
  // gesture restarts its animation.
  gesture() as AssistantCharacter

  // Plays a gesture ("wave", "think", …; null: none). Re-applying the same
  // gesture restarts its animation.
  gesture(value as String) as AssistantCharacter

  // The speech waveform its mouth follows, as levels (null: silent).
  waveform() as AssistantCharacter

  // The speech waveform its mouth follows, as levels (null: silent).
  waveform(value as List(of Num)) as AssistantCharacter
}

// Fields that submit together: Enter in one of them raises onSubmit.
class FieldGroup is Widget {
  // Makes an empty group.
  construct new()

  // The user submitted the group (Enter in one of its fields).
  onSubmit(fn as Fn(FieldGroupSubmitEvent))
}

// A grid of `columns` equal columns; its children fill it row by row.
class Grid is Widget {
  // Makes a grid of `columns` columns.
  construct new()

  // Makes a grid of `columns` columns.
  construct new(columns as Num)
}

// A heading, level 1 (largest) to 6. Its level sets its size and weight from
// the toolkit's type scale (28, 22, 18, 16, 14 and 13 pixels, bold); `size`
// or `weight` set afterwards win.
class Heading is Widget {
  // Makes a heading of a level (1 to 6), with its text.
  construct new()

  // Makes a heading of a level (1 to 6), with its text.
  construct new(level as 1 or 2 or 3 or 4 or 5 or 6)

  // Makes a heading of a level (1 to 6), with its text.
  construct new(level as 1 or 2 or 3 or 4 or 5 or 6, text as String)

  // Sets the heading's level, 1 (largest) to 6, and with it the type scale's
  // size and weight — unless `size` or `weight` has been set to something
  // else.
  level as 1 or 2 or 3 or 4 or 5 or 6

  // Sets the heading's level, 1 (largest) to 6, and with it the type scale's
  // size and weight — unless `size` or `weight` has been set to something
  // else.
  level=(value as 1 or 2 or 3 or 4 or 5 or 6)

  // Sets the heading's level, 1 (largest) to 6, and with it the type scale's
  // size and weight — unless `size` or `weight` has been set to something
  // else.
  level(value as 1 or 2 or 3 or 4 or 5 or 6) as Heading

  // The heading's level, 1 to 6.
  getLevel() as Int
}

// A bordered group of related controls, with a Legend as its caption.
class Fieldset is Widget {
  // Makes an empty group.
  construct new()
}

// The caption of a Fieldset.
class Legend is Widget {
  // Makes a caption.
  construct new()

  // Makes a caption.
  construct new(text as String)
}

// A self-contained piece of reading — a post, a help page — as one column of
// text blocks.
class Article is Widget {
  // Makes an empty article.
  construct new()
}

// One of a set of options, only one of which is on: the radios with the same
// group name are a set.
class Radio is CheckControl {
  // Makes a radio, on or off.
  construct new()

  // Makes a radio, on or off.
  construct new(checked as Bool)

  // Sets the name of the set this radio belongs to.
  group(value as String) as Radio
}

// A run of code inside text, in the monospace face; `chip()` gives it a
// tinted box.
class InlineCode is Widget {
  // Makes inline code from its text (or runs).
  construct new()

  // Makes inline code from its text (or runs).
  construct new(parts as String or Run or List(of String or Run))

  // Draws it in a small tinted, bordered box.
  chip() as InlineCode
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
  value=(value as Num)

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
  value=(value as Num)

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

  // Follows a signal with the slider's value.
  bindValue(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Slider

  // The user moved the thumb: the new value.
  onInput(fn as Fn(SliderInputEvent))
}

// The base of every widget: its text, children, layout, colours and input
// events.
class Widget is WidgetNode {
  // The widget's text: a string, or styled runs (`.text(["Saved ",
  // run("report.txt").bold()])`, sdk/gui/styled-text.ts). Paragraph settings
  // — alignment, line spacing, wrapping — stay on the widget.
  text as String or Run or List(of String or Run)

  // The widget's text: a string, or styled runs (`.text(["Saved ",
  // run("report.txt").bold()])`, sdk/gui/styled-text.ts). Paragraph settings
  // — alignment, line spacing, wrapping — stay on the widget.
  text=(value as String or Run or List(of String or Run))

  // Sets the text shown when the pointer rests on the widget.
  tooltip as String

  // Sets the text shown when the pointer rests on the widget.
  tooltip=(value as String)

  // Sets how the children line up across the row or column: "start",
  // "center", "end", "stretch" or "baseline".
  items as "start" or "center" or "end" or "stretch" or "baseline"

  // Sets how the children line up across the row or column: "start",
  // "center", "end", "stretch" or "baseline".
  items=(value as "start" or "center" or "end" or "stretch" or "baseline")

  // Sets how the children share the space along the row or column: "start",
  // "center", "end", "between" or "around".
  justify as "start" or "center" or "end" or "between" or "around"

  // Sets how the children share the space along the row or column: "start",
  // "center", "end", "between" or "around".
  justify=(value as "start" or "center" or "end" or "between" or "around")

  // Sets the top offset (which places a positioned widget): pixels, or a
  // Length.
  top as String or Num or Length

  // Sets the top offset (which places a positioned widget): pixels, or a
  // Length.
  top=(value as String or Num or Length)

  // Sets the left offset (which places a positioned widget): pixels, or a
  // Length.
  left as String or Num or Length

  // Sets the left offset (which places a positioned widget): pixels, or a
  // Length.
  left=(value as String or Num or Length)

  // Makes the width Fixed at this many pixels (keeping its min and max).
  width as Num

  // Makes the width Fixed at this many pixels (keeping its min and max).
  width=(value as Num)

  // Makes the height Fixed at this many pixels (keeping its min and max).
  height as Num

  // Makes the height Fixed at this many pixels (keeping its min and max).
  height=(value as Num)

  // Sets the space between the children, in pixels.
  gap as Num

  // Sets the space between the children, in pixels.
  gap=(value as Num)

  // Sets the padding on all four sides, in pixels (the same as p).
  padding as Num

  // Sets the padding on all four sides, in pixels (the same as p).
  padding=(value as Num)

  // Where this box's content — its text and inline pieces — sits between its
  // top and bottom edges; `textAlign` is the horizontal half. A row/column
  // box places its children with `items`/`justify` instead.
  verticalAlignment as "top" or "middle" or "bottom"

  // Where this box's content — its text and inline pieces — sits between its
  // top and bottom edges; `textAlign` is the horizontal half. A row/column
  // box places its children with `items`/`justify` instead.
  verticalAlignment=(value as "top" or "middle" or "bottom")

  // Sets the font: a `Font` value (face, size, bold, italic, underline), or a
  // CSS-style family name for the chrome faces.
  font as String or Font

  // Sets the font: a `Font` value (face, size, bold, italic, underline), or a
  // CSS-style family name for the chrome faces.
  font=(value as String or Font)

  // Sets how the text lines up: "left", "center", "right" or "justify".
  textAlign as "left" or "center" or "right" or "justify"

  // Sets how the text lines up: "left", "center", "right" or "justify".
  textAlign=(value as "left" or "center" or "right" or "justify")

  // Marks the widget selected (a list's picked row, a tab): it takes its
  // selectedStyle.
  selected as Bool

  // Marks the widget selected (a list's picked row, a tab): it takes its
  // selectedStyle.
  selected=(value as Bool)

  // Marks the widget pressed in (a toggle that is on): it takes its
  // selectedStyle.
  pressed as Bool

  // Marks the widget pressed in (a toggle that is on): it takes its
  // selectedStyle.
  pressed=(value as Bool)

  // Hides the widget (or shows it again, given false). A hidden widget takes
  // no space.
  hidden as Bool

  // Hides the widget (or shows it again, given false). A hidden widget takes
  // no space.
  hidden=(value as Bool)

  // Shows the widget (or, given false, hides it: a hidden widget takes no
  // space).
  visible as Bool

  // Shows the widget (or, given false, hides it: a hidden widget takes no
  // space).
  visible=(value as Bool)

  // Paints the widget's background a colour (null: its own default again). A
  // theme colour stays live: it follows dark mode and the accent.
  background as Color or Null

  // Paints the widget's background a colour (null: its own default again). A
  // theme colour stays live: it follows dark mode and the accent.
  background=(value as Color)

  // Paints the widget's text a colour (null: its own default again).
  foreground as Color or Null

  // Paints the widget's text a colour (null: its own default again).
  foreground=(value as Color)

  // Lets the user use the widget (or, given false, stops them): a disabled
  // control greys out, and a disabled widget and everything inside it take no
  // clicks, keys or focus.
  enabled as Bool

  // Lets the user use the widget (or, given false, stops them): a disabled
  // control greys out, and a disabled widget and everything inside it take no
  // clicks, keys or focus.
  enabled=(value as Bool)

  // Keeps a value of your own with the widget (the toolkit never reads it).
  tag as Any

  // Keeps a value of your own with the widget (the toolkit never reads it).
  tag=(value as Any)

  // Lets the user drag the widget: press it and move. DragStart says it has
  // begun, the widgets that allow drops hear DragOver and Drop, and DragEnd
  // says where it went.
  draggable as Bool

  // Lets the user drag the widget: press it and move. DragStart says it has
  // begun, the widgets that allow drops hear DragOver and Drop, and DragEnd
  // says where it went.
  draggable=(value as Bool)

  // Sets what a drag of the widget carries (any value; null: nothing but the
  // widget itself, which a drop sees as e.dragSource). Set it before the
  // drag, or in DragStart.
  dragData as Any

  // Sets what a drag of the widget carries (any value; null: nothing but the
  // widget itself, which a drop sees as e.dragSource). Set it before the
  // drag, or in DragStart.
  dragData=(value as Any)

  // Lets things be dropped on the widget: dragged widgets and files from
  // Filer, as its dropFilter says. It hears DragOver while a widget's drag is
  // over it, and Drop when one lands.
  allowDrop as Bool

  // Lets things be dropped on the widget: dragged widgets and files from
  // Filer, as its dropFilter says. It hears DragOver while a widget's drag is
  // over it, and Drop when one lands.
  allowDrop=(value as Bool)

  // Sets what the widget takes when it allows drops: "any", "widgets" (a
  // dragged widget) or "files" (from Filer or the desktop).
  dropFilter as "any" or "widgets" or "files"

  // Sets what the widget takes when it allows drops: "any", "widgets" (a
  // dragged widget) or "files" (from Filer or the desktop).
  dropFilter=(value as "any" or "widgets" or "files")

  // Where the widget is and how big, in pixels, as it was last laid out.
  rect() as Rect

  // Puts a widget inside this one, after its other children.
  child(child as WidgetNode) as Widget

  // Puts each widget of a list inside this one, after its other children.
  addChildren(children as List(of WidgetNode)) as Widget

  // Puts each widget of a list inside this one, in order.
  children(children as List(of WidgetNode)) as Widget

  // The widget's text: a string, or styled runs (`.text(["Saved ",
  // run("report.txt").bold()])`, sdk/gui/styled-text.ts). Paragraph settings
  // — alignment, line spacing, wrapping — stay on the widget.
  text(value as String or Run or List(of String or Run)) as Widget

  // The text the widget shows, without its styling ("" when it has none).
  getText() as String

  // `text()` that follows a signal: `bindText(computed(() => [run(n).bold(),
  // " left"]))`.
  bindText(signal as Signal(of String or Run or List(of String or Run)) or Computed(of String or Run or List(of String or Run)) or (Fn() as String or Run or List(of String or Run))) as Widget

  // Sets the text shown when the pointer rests on the widget.
  tooltip(value as String) as Widget

  // The tooltip text ("" for none).
  getTooltip() as String

  // Declare who executes an unmodified Tab / Shift+Tab press while this
  // control holds focus.
  tabKey(mode as "traverse" or "input") as Widget

  // Declare this widget a sequential focus stop: Tab / Shift+Tab reach it in
  // document order like any form control. For capability widgets (code and
  // rich-text editors, terminals) whose focusable native peer lives inside
  // the renderer — the renderer forwards the focus there and reports it back,
  // so the widget, not its internals, is the stop.
  focusStop() as Widget

  // Follows a signal with the widget's tooltip.
  bindTooltip(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Widget

  // Sets the name a screen reader says for the widget.
  ariaLabel(value as String) as Widget

  // Secondary explainer text under a dialog's primary message.
  dialogNote() as Widget

  // Lays the widget's children out left to right, centred vertically.
  flexRow() as Widget

  // Lays the widget's children out top to bottom.
  flexCol() as Widget

  // Sets how the children line up across the row or column: "start",
  // "center", "end", "stretch" or "baseline".
  items(value as "start" or "center" or "end" or "stretch" or "baseline") as Widget

  // How the children line up across the row or column ("stretch" where none
  // was set).
  getItems() as "start" or "center" or "end" or "stretch" or "baseline"

  // Sets how this widget lines up across its parent's row or column,
  // overriding the parent's `items`.
  alignSelf(value as "auto" or "start" or "center" or "end" or "stretch" or "baseline") as Widget

  // Sets how the children share the space along the row or column: "start",
  // "center", "end", "between" or "around".
  justify(value as "start" or "center" or "end" or "between" or "around") as Widget

  // How the children share the space along the row or column ("start" where
  // none was set).
  getJustify() as "start" or "center" or "end" or "between" or "around"

  // Makes the widget fill its parent's width and height.
  fill() as Widget

  // How wide this widget is, Figma-style: `Sizing.fixed(120)`, `"hug"` (its
  // content's width) or `"fill"` (its container's space — a share of the free
  // space along a row, stretched across a column, between its left/right
  // offsets when positioned). The value is resolved against the container
  // again whenever either changes (sdk/gui/sizing.ts).
  widthSizing(value as "fill" or "hug" or AxisSizing) as Widget

  // How tall this widget is — see `widthSizing`.
  heightSizing(value as "fill" or "hug" or AxisSizing) as Widget

  // Follows a signal with how the width is decided.
  bindWidthSizing(signal as Signal(of "fill" or "hug" or AxisSizing) or Computed(of "fill" or "hug" or AxisSizing) or (Fn() as "fill" or "hug" or AxisSizing)) as Widget

  // Follows a signal with how the height is decided.
  bindHeightSizing(signal as Signal(of "fill" or "hug" or AxisSizing) or Computed(of "fill" or "hug" or AxisSizing) or (Fn() as "fill" or "hug" or AxisSizing)) as Widget

  // Lets the widget grow to take a share of its row's or column's free space
  // (2 takes twice what 1 takes).
  grow() as Widget

  // Lets the widget grow to take a share of its row's or column's free space
  // (2 takes twice what 1 takes).
  grow(value as Num) as Widget

  // Lets the widget shrink when its row or column is too small (0: never).
  shrink() as Widget

  // Lets the widget shrink when its row or column is too small (0: never).
  shrink(value as Num) as Widget

  // Keeps the widget at its own size: it neither grows nor shrinks.
  flexNone() as Widget

  // CSS-compatible shorthand kept at the semantic API boundary for existing
  // fluent app code. The renderer still receives closed layout values.
  flex(value as String) as Widget

  // Sets the top offset (which places a positioned widget): pixels, or a
  // Length.
  top(value as String or Num or Length) as Widget

  // Sets the left offset (which places a positioned widget): pixels, or a
  // Length.
  left(value as String or Num or Length) as Widget

  // Sets the width: a number of pixels, or a Length.
  w(value as String or Num or Length) as Widget

  // Follows a signal with the width.
  bindWidth(signal as Signal(of String or Num or Length) or Computed(of String or Num or Length) or (Fn() as String or Num or Length)) as Widget

  // Sets the height: a number of pixels, or a Length.
  h(value as String or Num or Length) as Widget

  // Places the widget at x, y in its container — its left and top offsets,
  // which place a positioned (absolute) widget — and, given a width or
  // height, makes that axis Fixed at it.
  move(x as Num, y as Num) as Widget

  // Places the widget at x, y in its container — its left and top offsets,
  // which place a positioned (absolute) widget — and, given a width or
  // height, makes that axis Fixed at it.
  move(x as Num, y as Num, width as Num) as Widget

  // Places the widget at x, y in its container — its left and top offsets,
  // which place a positioned (absolute) widget — and, given a width or
  // height, makes that axis Fixed at it.
  move(x as Num, y as Num, width as Num, height as Num) as Widget

  // Makes the width Fixed at this many pixels (keeping its min and max).
  width(value as Num) as Widget

  // Makes the height Fixed at this many pixels (keeping its min and max).
  height(value as Num) as Widget

  // The left offset, in pixels (0 when it has none).
  getLeft() as Num

  // The top offset, in pixels (0 when it has none).
  getTop() as Num

  // The width, in pixels: a Fixed width, else as laid out on screen (0 until
  // it is).
  getWidth() as Num

  // The height, in pixels: a Fixed height, else as laid out on screen (0
  // until it is).
  getHeight() as Num

  // Paints the widget in front of every other widget in its container.
  bringToFront() as Widget

  // Paints the widget behind every other widget in its container. (Its
  // container should be a stacking context — `z(0)` — so the widget stays in
  // front of the container's own background.)
  sendToBack() as Widget

  // Sets the smallest width the widget may have.
  minW(value as String or Num or Length) as Widget

  // Sets the smallest height the widget may have.
  minH(value as String or Num or Length) as Widget

  // Sets the largest width the widget may have.
  maxW(value as String or Num or Length) as Widget

  // Sets the largest height the widget may have.
  maxH(value as String or Num or Length) as Widget

  // Sets the space between the children, in pixels.
  gap(value as Num) as Widget

  // The space between the children, in pixels.
  getGap() as Num

  // Sets the padding on all four sides, in pixels.
  p(value as Num) as Widget

  // Sets the padding on all four sides, in pixels (the same as p).
  padding(value as Num) as Widget

  // The padding, in pixels (the top side's, where the sides differ).
  getPadding() as Num

  // Sets the padding on the left and right, in pixels.
  padX(value as Num) as Widget

  // Sets the padding on the top and bottom, in pixels.
  padY(value as Num) as Widget

  // Sets the margin on all four sides, in pixels.
  m(value as Num) as Widget

  // Sets the margin on all four sides, in pixels (the same as m).
  margin(value as Num) as Widget

  // Sets the margin on the left and right, in pixels.
  marginX(value as Num) as Widget

  // Sets the margin on the top and bottom, in pixels.
  marginY(value as Num) as Widget

  // Lets a row's children wrap onto more lines when they do not fit.
  wrap() as Widget

  // Scrolls the widget's content sideways when it is wider than the widget.
  scrollX() as Widget

  // Scrolls the widget's content up and down when it is taller than the
  // widget.
  scrollY() as Widget

  // Scrolls the widget's content both ways when it does not fit.
  scroll() as Widget

  // When this widget is printed as part of a larger subtree, start it on a
  // new page. Fragmentation only — nothing changes on screen.
  pageBreakBefore() as Widget

  // When this widget is printed as part of a larger subtree, start it on a
  // new page. Fragmentation only — nothing changes on screen.
  pageBreakBefore(on as Bool) as Widget

  // Where this inline box sits on its line, or a table cell's content in its
  // row (an em number shifts a baseline-tuned glyph). To place a box's own
  // text between its top and bottom, use `verticalAlignment`.
  lineAlign(value as "top" or "middle" or "bottom" or Num) as Widget

  // Where this box's content — its text and inline pieces — sits between its
  // top and bottom edges; `textAlign` is the horizontal half. A row/column
  // box places its children with `items`/`justify` instead.
  verticalAlignment(value as "top" or "middle" or "bottom") as Widget

  // Where the content sits between the top and bottom edges ("top" where none
  // was set).
  getVerticalAlignment() as "top" or "middle" or "bottom"

  // Rounds the widget's corners, by a radius in pixels.
  rounded(value as Num) as Widget

  // Draws a border in a colour, `width` pixels wide (1 by default), "solid",
  // "dashed" or "dotted".
  border(color as Color) as Widget

  // Draws a border in a colour, `width` pixels wide (1 by default), "solid",
  // "dashed" or "dotted".
  border(color as Color, width as Num) as Widget

  // Draws a border in a colour, `width` pixels wide (1 by default), "solid",
  // "dashed" or "dotted".
  border(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Widget

  // Removes the widget's border.
  noBorder() as Widget

  // Sets how opaque the widget is, from 0 (invisible) to 1.
  opacity(value as Num) as Widget

  // Paint this subtree as the desktop would in light or dark mode — theme
  // colours and light/dark pairs resolve for that mode, in the user's current
  // accent — whatever mode the desktop is in; null follows the desktop. For
  // previews (Wrench's designer), not for app chrome.
  colorScheme() as Widget

  // Paint this subtree as the desktop would in light or dark mode — theme
  // colours and light/dark pairs resolve for that mode, in the user's current
  // accent — whatever mode the desktop is in; null follows the desktop. For
  // previews (Wrench's designer), not for app chrome.
  colorScheme(mode as "light" or "dark") as Widget

  // Follows a signal with how opaque the widget is.
  bindOpacity(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Widget

  // Follows a signal with the background colour.
  bindBackground(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Widget

  // Follows a signal with the text colour.
  bindForeground(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Widget

  // Sets the text size: pixels, a Length, or "inherit".
  size(value as "inherit" or Num or Length) as Widget

  // Sets the text weight: "normal", "medium", "bold" or a number (100 to
  // 900).
  weight(value as "normal" or "bold" or "medium" or Num) as Widget

  // Follows a signal with the text weight.
  bindWeight(signal as Signal(of "normal" or "bold" or "medium" or Num) or Computed(of "normal" or "bold" or "medium" or Num) or (Fn() as "normal" or "bold" or "medium" or Num)) as Widget

  // The system monospace face, untracked: the desktop's inherited
  // letter-spacing would break column alignment and makes the browser drop
  // the font's contextual alternates (Monaspace's texture healing). A
  // `.letterSpacing()` after this still applies.
  mono() as Widget

  // `mono()` for program text; the same face and tracking.
  codeFont() as Widget

  // Sets the font: a `Font` value (face, size, bold, italic, underline), or a
  // CSS-style family name for the chrome faces.
  font(value as String or Font) as Widget

  // The font, as a `Font` value (the default face at 14 pixels where none was
  // set).
  getFont() as Font

  // Sets how the text lines up: "left", "center", "right" or "justify".
  textAlign(value as "left" or "center" or "right" or "justify") as Widget

  // How the text lines up ("left" where none was set).
  getTextAlign() as "left" or "center" or "right" or "justify"

  // Sets how the text lines up (the same as textAlign).
  align(value as "left" or "center" or "right" or "justify") as Widget

  // Ends text that does not fit with an ellipsis (…) instead of wrapping it.
  ellipsis() as Widget

  // Sets how the widget looks while the pointer is over it (what `style`
  // sets; the rest stays).
  hover(style as Style) as Widget

  // Sets how the widget looks while the pointer is over its parent (a row's
  // buttons showing on the row's hover).
  parentHover(style as Style) as Widget

  // Sets how the widget looks while it is pressed (the button held down on
  // it).
  active(style as Style) as Widget

  // Sets how the widget looks while it is selected (`selected`) or pressed in
  // (`pressed`, a toggle).
  selectedStyle(style as Style) as Widget

  // Gives the widget a solid selected look: the accent filled, the text in
  // the window's colour (then what `style` sets).
  selectedSolid() as Widget

  // Gives the widget a solid selected look: the accent filled, the text in
  // the window's colour (then what `style` sets).
  selectedSolid(style as Style) as Widget

  // Marks the widget selected (a list's picked row, a tab): it takes its
  // selectedStyle.
  selected() as Widget

  // Marks the widget selected (a list's picked row, a tab): it takes its
  // selectedStyle.
  selected(on as Bool) as Widget

  // Whether the widget is marked selected.
  isSelected() as Bool

  // `selected()` that follows a signal.
  bindSelected(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Marks the widget pressed in (a toggle that is on): it takes its
  // selectedStyle.
  pressed() as Widget

  // Marks the widget pressed in (a toggle that is on): it takes its
  // selectedStyle.
  pressed(on as Bool) as Widget

  // Whether the widget is marked pressed in.
  isPressed() as Bool

  // `pressed()` that follows a signal.
  bindPressed(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Sets how the widget looks while it has the keyboard focus.
  focusStyle(style as Style) as Widget

  // Sets how the widget looks while it or anything inside it has the keyboard
  // focus.
  focusWithin(style as Style) as Widget

  // Keeps the widget's text on one line.
  nowrap() as Widget

  // Explicitly use ordinary whitespace, overriding an inherited pre mode.
  normalWhitespace() as Widget

  // Set text top to bottom — a sideways label on a vertical tab strip.
  verticalText() as Widget

  // Draws a line through the widget's text.
  strike() as Widget

  // Underlines the widget's text, in a colour if one is given.
  underline() as Widget

  // Underlines the widget's text, in a colour if one is given.
  underline(color as Color) as Widget

  // Makes the widget's text italic.
  italic() as Widget

  // Mark this widget as one stable item inside its nearest reorderable host.
  reorderItem(id as String) as Widget

  // Prevent a nested affordance (for example a tab close button) from
  // starting its ancestor reorder item's drag stream.
  noDrag() as Widget

  // Follows a signal with whether the widget shows (true) or is hidden.
  bindVisible(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Follows a signal with whether the widget is hidden.
  bindHidden(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Hides the widget (or shows it again, given false). A hidden widget takes
  // no space.
  hidden() as Widget

  // Hides the widget (or shows it again, given false). A hidden widget takes
  // no space.
  hidden(value as Bool) as Widget

  // Shows the widget (or, given false, hides it: a hidden widget takes no
  // space).
  visible() as Widget

  // Shows the widget (or, given false, hides it: a hidden widget takes no
  // space).
  visible(value as Bool) as Widget

  // Whether the widget is shown (its own setting).
  isVisible() as Bool

  // Paints the widget's background a colour (null: its own default again). A
  // theme colour stays live: it follows dark mode and the accent.
  background() as Widget

  // Paints the widget's background a colour (null: its own default again). A
  // theme colour stays live: it follows dark mode and the accent.
  background(value as Color) as Widget

  // The background colour set with `background`, or null for the default.
  getBackground() as Color or Null

  // Paints the widget's text a colour (null: its own default again).
  foreground() as Widget

  // Paints the widget's text a colour (null: its own default again).
  foreground(value as Color) as Widget

  // The text colour set with `foreground`, or null for the default.
  getForeground() as Color or Null

  // Hides the widget, or shows it again given false (the same as hidden).
  setHidden() as Widget

  // Hides the widget, or shows it again given false (the same as hidden).
  setHidden(value as Bool) as Widget

  // Whether the widget is hidden.
  isHidden() as Bool

  // Exclude this entire subtree from focus, interaction and accessibility,
  // without changing its appearance or descendants' own enabled state.
  inert() as Widget

  // Exclude this entire subtree from focus, interaction and accessibility,
  // without changing its appearance or descendants' own enabled state.
  inert(on as Bool) as Widget

  // Lets the user use the widget (or, given false, stops them): a disabled
  // control greys out, and a disabled widget and everything inside it take no
  // clicks, keys or focus.
  enabled() as Widget

  // Lets the user use the widget (or, given false, stops them): a disabled
  // control greys out, and a disabled widget and everything inside it take no
  // clicks, keys or focus.
  enabled(value as Bool) as Widget

  // Whether the widget is enabled (its own setting: a disabled container
  // around it stops it too).
  isEnabled() as Bool

  // Follows a signal with whether the widget is enabled.
  bindEnabled(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Keeps a value of your own with the widget (the toolkit never reads it).
  tag(value as Any) as Widget

  // The value kept with `tag`, or null.
  getTag() as Any

  // Lets the user drag the widget: press it and move. DragStart says it has
  // begun, the widgets that allow drops hear DragOver and Drop, and DragEnd
  // says where it went.
  draggable() as Widget

  // Lets the user drag the widget: press it and move. DragStart says it has
  // begun, the widgets that allow drops hear DragOver and Drop, and DragEnd
  // says where it went.
  draggable(on as Bool) as Widget

  // Whether the user can drag the widget.
  isDraggable() as Bool

  // Sets what a drag of the widget carries (any value; null: nothing but the
  // widget itself, which a drop sees as e.dragSource). Set it before the
  // drag, or in DragStart.
  dragData(value as Any) as Widget

  // What a drag of the widget carries.
  getDragData() as Any

  // Lets things be dropped on the widget: dragged widgets and files from
  // Filer, as its dropFilter says. It hears DragOver while a widget's drag is
  // over it, and Drop when one lands.
  allowDrop() as Widget

  // Lets things be dropped on the widget: dragged widgets and files from
  // Filer, as its dropFilter says. It hears DragOver while a widget's drag is
  // over it, and Drop when one lands.
  allowDrop(on as Bool) as Widget

  // Whether things can be dropped on the widget.
  isAllowDrop() as Bool

  // Sets what the widget takes when it allows drops: "any", "widgets" (a
  // dragged widget) or "files" (from Filer or the desktop).
  dropFilter(value as "any" or "widgets" or "files") as Widget

  // What the widget takes when it allows drops.
  getDropFilter() as "any" or "widgets" or "files"

  // Stops a drag of this widget, if one runs: its target hears it leave, and
  // DragEnd says it was not dropped.
  cancelDrag() as Widget

  // Sets the widget's place in the Tab order; -1 takes it out.
  tabIndex(value as Num) as Widget

  // Keeps one child per item of a Signal (or a Fn) holding a List: render
  // makes an item's widget, and an item kept by identity keeps it.
  each(of T)(items as Signal(of List(of T)) or Computed(of List(of T)) or (Fn() as List(of T)), render as Fn(T)) as Widget

  // The word under a double-click in this widget's text (or any text inside
  // it), with the pointer's position for a popover.
  onWordDoubleClick(fn as Fn(WordSample))

  // Handle a click on a link in this widget's content. Without a handler a
  // styled-text link opens through the desktop's URL handler.
  onLink(fn as Fn(WidgetLinkEvent))

  // A drag of the widget began (it was pressed and moved). Set its dragData
  // here; e.preventDefault() stops the drag.
  onDragStart(fn as Fn(DragStartSample))

  // A dragged widget is over this one (it allows drops): e.state is "enter",
  // "over" or "leave".
  onDragOver(fn as Fn(DragOverSample))

  // Something was dropped on the widget (it allows drops): e.data is what a
  // dragged widget carried (e.dragSource is the widget), or e.paths the files
  // from Filer; e.x and e.y say where.
  onDrop(fn as Fn(DropSample))

  // A drag of the widget ended: e.dropped says whether something took it,
  // e.target what.
  onDragEnd(fn as Fn(DragEndSample))

  // The user clicked the widget (or pressed Enter or Space on it).
  onClick(fn as Fn(PressSample))

  // The user double-clicked the widget.
  onDoubleClick(fn as Fn(PressSample))

  // The user right-clicked the widget (or pressed the menu key on it).
  onRightClick(fn as Fn(RightClickSample))

  // Key strokes on this widget or anything inside it (keys bubble from the
  // focused widget), as immutable values. Return a response to consume.
  onKeyStroke(fn as Fn(KeyStrokeSample))

  // A key went down on this widget or one inside it.
  onKeyDown(fn as Fn(KeySample))

  // A key came up on this widget or one inside it.
  onKeyUp(fn as Fn(KeySample))

  // A mouse button went down over this widget (or one inside it).
  onMouseDown(fn as Fn(MouseSample))

  // A mouse button came up over this widget (or one inside it).
  onMouseUp(fn as Fn(MouseSample))

  // The mouse moved over this widget (or one inside it).
  onMouseMove(fn as Fn(MouseSample))

  // The focus came to this widget (or one inside it).
  onFocus(fn as Fn(WidgetFocusEvent))

  // The focus left this widget (or one inside it).
  onBlur(fn as Fn(WidgetBlurEvent))

  // Focus entering (true) or leaving (false) this widget or a descendant.
  onFocusChange(fn as Fn(WidgetFocusChangeEvent))

  // Report entry and exit without exposing the renderer's native event.
  onHoverChange(fn as Fn(WidgetHoverChangeEvent))

  // The user turned the mouse wheel (or scrolled a trackpad) over the widget.
  onWheel(fn as Fn(WidgetWheelEvent))

  // The widget's laid-out size changed — or, since the event bubbles, the
  // size of a descendant that is watched too: the sample's `id` says whose.
  onResize(fn as Fn(WidgetResizeEvent))
}

// A layer over the desktop, above every window — a full-screen canvas, a
// floating panel. `open()` puts it up; position it with `fixed()` and the
// edge offsets. A closed surface cannot open again.
class Surface is Widget {
  // Makes a surface that is not up yet.
  construct new()

  // Makes a surface that is not up yet.
  construct new(options as SurfaceOptions)

  // Puts the surface up on the desktop.
  open() as Surface

  // Takes the surface down and disposes it.
  close()
}

// A full-screen layer over the whole desktop (Quick Look, a picture viewer):
// a dimming backdrop and whatever panel it holds. A press on the backdrop
// itself, or Escape when `dismissOnEscape` is set, reports `onDismiss`; the
// program decides whether to close it.
class Overlay is Surface {
  // Makes a hidden overlay; `open()` shows it.
  construct new()

  // Makes a hidden overlay; `open()` shows it.
  construct new(options as OverlayOptions)

  // Dims the desktop behind it: the backdrop's opacity in light and in dark
  // mode, each 0 to 1.
  backdrop(light as Num, dark as Num) as Overlay

  // Runs when the backdrop itself is pressed (a press inside the panel is not
  // one).
  onBackdropPress(fn as Fn(PressSample))

  // Runs when the overlay is dismissed: its backdrop pressed, or Escape with
  // `dismissOnEscape`.
  onDismiss(fn as Fn(OverlayDismissEvent))
}

// A plain container for other widgets.
class Box is Widget {
  // Makes an empty box.
  construct new()

  // Makes an empty box.
  construct new(recipe as "plain" or "link" or "window" or "toolbar" or "tool-button" or "button" or "tint-button" or "ghost-button" or "input" or "bare-input" or "select" or "listbox" or "list-row" or "scroll-region" or "data-table-header" or "data-table-header-sortable" or "segmented-bar" or "segmented-item" or "segmented-pill-bar" or "segmented-pill-item" or "tabs" or "tab" or "tabs-subtle" or "tab-subtle" or "tabs-connected" or "tab-connected" or "tab-panel" or "taskbar-start" or "status-bar" or "throbber" or "progress" or "progress-chunky" or "paper-window" or "ruled-note" or "empty-state" or "card-table-scene" or "card-table-felt" or "card-pile" or "card-pile-clear" or "icon-grid" or "icon-grid-tile" or "playing-card" or "playing-card-back" or "card-status" or "lcd-device-shell" or "lcd-bezel" or "lcd-glow" or "lcd-button" or "lcd-brand")
}

// A container that lays its children out top to bottom.
class Column is Widget {
  // Makes an empty column.
  construct new()

  // Draws a thin border around the column (or, given false, none).
  bordered as Bool

  // Draws a thin border around the column (or, given false, none).
  bordered=(value as Bool)

  // Draws a thin border around the column (or, given false, none).
  bordered() as Column

  // Draws a thin border around the column (or, given false, none).
  bordered(value as Bool) as Column

  // Whether the column has a border.
  isBordered() as Bool
}

// A container that lays its children out left to right.
class Row is Widget {
  // Makes an empty row.
  construct new()

  // Draws a thin border around the row (or, given false, none).
  bordered as Bool

  // Draws a thin border around the row (or, given false, none).
  bordered=(value as Bool)

  // Draws a thin border around the row (or, given false, none).
  bordered() as Row

  // Draws a thin border around the row (or, given false, none).
  bordered(value as Bool) as Row

  // Whether the row has a border.
  isBordered() as Bool
}

// A push button: the user clicks it (or presses Enter or Space on it) to act.
class Button is Widget {
  // Makes a button with a label.
  construct new()

  // Makes a button with a label.
  construct new(labelOrRecipe as String)

  // Sets what the button does in a form: "button" (nothing more), "submit" or
  // "reset".
  type(value as "button" or "submit" or "reset") as Button

  // Gives the button the tinted face of a secondary action.
  tint() as Button

  // Gives the button a dialog's button face; `primary` marks the one Enter
  // presses.
  dialog() as Button

  // Gives the button a dialog's button face; `primary` marks the one Enter
  // presses.
  dialog(opts as DialogButtonOptions) as Button

  // Puts an icon (and a label, if given) on the button.
  icon(name as String) as Button

  // Puts an icon (and a label, if given) on the button.
  icon(name as String, label as String) as Button
}

// A surface a program draws on, one frame at a time.
class Canvas is Widget {
  // Makes an empty canvas.
  construct new()

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate as Bool

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate=(value as Bool)

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate() as Canvas

  // Asks for a new frame every display frame — an Update, then a Paint — or,
  // given false, only when the picture needs drawing again.
  animate(on as Bool) as Canvas

  // Whether the canvas asks for a frame every display frame.
  getAnimate() as Bool

  // Asks for the picture again (a Paint, with no Update).
  refresh() as Canvas

  // Draws at a fixed `width`×`height` pixels, scaled to the canvas's laid-out
  // size (pixel art: pair it with `pixelated`). Without it the picture is as
  // big as the canvas, at the screen's resolution.
  backing(width as Num, height as Num) as Canvas

  // Promise that every pixel this canvas presents is fully opaque — a WebGL
  // context created with `alpha: false`, an emulator framebuffer. By default
  // a canvas is assumed to have transparent pixels, so a window containing
  // one never counts as covering the windows behind it. Only declare what is
  // true: a false claim freezes windows that are still visible.
  opaque() as Canvas

  // Promise that every pixel this canvas presents is fully opaque — a WebGL
  // context created with `alpha: false`, an emulator framebuffer. By default
  // a canvas is assumed to have transparent pixels, so a window containing
  // one never counts as covering the windows behind it. Only declare what is
  // true: a false claim freezes windows that are still visible.
  opaque(value as Bool) as Canvas

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused() as Canvas

  // Keeps the keyboard on the canvas when its window's frame is clicked (a
  // game's).
  keepFocused(value as Bool) as Canvas

  // Captures the pointer: it disappears and moves report how far it moved (a
  // game's mouselook). Escape gives it back.
  requestPointerLock() as Canvas

  // Gives a captured pointer back.
  exitPointerLock() as Canvas

  // Whether the canvas has captured the pointer.
  isPointerLocked() as Bool

  // The canvas needs its picture: draw all of it with `e.painter`.
  onPaint(fn as Fn(CanvasPaintEvent))

  // A new frame is starting while the canvas animates: move things on by
  // `e.elapsed` seconds (Paint follows).
  onUpdate(fn as Fn(CanvasUpdateEvent))

  // The canvas captured the pointer, or gave it back.
  onPointerLockChange(fn as Fn(CanvasPointerLockChangeEvent))
}

// A box the user ticks and unticks, with a caption.
class Checkbox is CheckControl {
  // Makes a checkbox with a caption, ticked or not.
  construct new()

  // Makes a checkbox with a caption, ticked or not.
  construct new(label as String)

  // Makes a checkbox with a caption, ticked or not.
  construct new(label as String, checked as Bool)
}

// The base of Checkbox and Radio: a box the user turns on and off, with a
// caption.
class CheckControl is Widget {
  // Turns it on (true) or off (false).
  checked as Bool

  // Turns it on (true) or off (false).
  checked=(value as Bool)

  // Turns it on (true) or off (false).
  checked(value as Bool) as CheckControl

  // Whether it is on.
  isChecked() as Bool

  // Follows a signal with whether it is on.
  bindChecked(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as CheckControl

  // The user turned it on or off.
  onChange(fn as Fn(CheckControlChangeEvent))
}

// The base of Input and TextArea: an editable text value, with its editing
// events.
class TextControl is Widget {
  // Sets the text in the field.
  value as String

  // Sets the text in the field.
  value=(value as String)

  // Sets the grey text shown while the field is empty.
  placeholder as String

  // Sets the grey text shown while the field is empty.
  placeholder=(value as String)

  // Sets the most characters the field takes (0: no limit).
  maxLen as Num

  // Sets the most characters the field takes (0: no limit).
  maxLen=(value as Num)

  // Makes the text read-only (or, given false, editable again).
  readOnly as Bool

  // Makes the text read-only (or, given false, editable again).
  readOnly=(value as Bool)

  // Sets the text in the field.
  value(value as String) as TextControl

  // Sets the text in the field (the same as value).
  setValue(value as String) as TextControl

  // The text in the field.
  getValue() as String

  // Sets the grey text shown while the field is empty.
  placeholder(value as String) as TextControl

  // The hint shown while the field is empty.
  getPlaceholder() as String

  // Sets the most characters the field takes (0: no limit).
  maxLen(value as Num) as TextControl

  // The most characters the field takes (0: no limit).
  getMaxLen() as Num

  // Sets whether the browser may offer earlier entries: "on" or "off".
  autocomplete(value as "on" or "off") as TextControl

  // Sets what an on-screen keyboard capitalizes: "none", "sentences", "words"
  // or "characters".
  autocapitalize(value as "none" or "sentences" or "words" or "characters") as TextControl

  // Sets whether misspelled words are underlined.
  spellcheck(value as Bool) as TextControl

  // Makes the text read-only (or, given false, editable again).
  readOnly() as TextControl

  // Makes the text read-only (or, given false, editable again).
  readOnly(value as Bool) as TextControl

  // Whether the text is read-only.
  isReadOnly() as Bool

  // Sets the on-screen keyboard to use ("numeric").
  inputMode(value as "numeric") as TextControl

  // Follows a signal with the text in the field.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as TextControl

  // Follows a signal with whether the text is read-only.
  bindReadOnly(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as TextControl

  // The selected characters, from and to (null when the field has no focus).
  getSelection() as TextRange or Null

  // Selects the characters from start up to end.
  setSelectionRange(start as Num, end as Num) as TextControl

  // Replaces the characters from start up to end with value, as an edit the
  // user can undo.
  editValue(value as String, start as Num) as TextControl

  // Replaces the characters from start up to end with value, as an edit the
  // user can undo.
  editValue(value as String, start as Num, end as Num) as TextControl

  // Empties the field.
  clearValue() as TextControl

  // Empties the field (the same as clearValue).
  clear() as TextControl

  // Gives the field the focus when it is shown.
  autofocus() as TextControl

  // Selects all of the text.
  selectAll() as TextControl

  // The text changed (as the user types): the new text.
  onValue(fn as Fn(TextControlValueEvent))

  // The user typed or deleted something: the new text.
  onInput(fn as Fn(TextControlInputEvent))

  // The user pressed Enter: the text.
  onEnter(fn as Fn(TextControlEnterEvent))

  // The user pressed Escape.
  onEscape(fn as Fn(TextControlEscapeEvent))

  // A key went down or up in the field: `preventDefault()` stops what it does
  // by default, `consume()` keeps it from the widgets around.
  onKeys(fn as Fn(TextControlKeySample))

  // Commit a native editing gesture (`change`), distinct from live input.
  onCommit(fn as Fn(TextControlCommitEvent))

  // The field lost the focus: its text.
  onBlurValue(fn as Fn(TextControlBlurValueEvent))
}

// A preformatted block of code or fixed-width text, in the monospace face.
class CodeBlock is Widget {
  // Makes a block, with its text if one is given.
  construct new()

  // Makes a block, with its text if one is given.
  construct new(text as String)
}

// An invisible place to build what is only for paper (a report, a listing):
// `printContent` puts content in it and prints it without ever showing it.
class PrintHost is Box {
  // Makes an empty, zero-size host.
  construct new()

  // Print `content` without ever showing it. It replaces — and disposes —
  // whatever the previous print left here. The host must be mounted.
  printContent(content as WidgetNode) as PrintHost

  // Print `content` without ever showing it. It replaces — and disposes —
  // whatever the previous print left here. The host must be mounted.
  printContent(content as WidgetNode, options as PrintOptions) as PrintHost

  // Drop the last printed content now (it is otherwise kept until the next
  // print, for the print-hold flag).
  clearContent() as PrintHost
}

// The caption of a form field.
class FieldLabel is Widget {
  // Makes a caption, with its text if one is given.
  construct new()

  // Makes a caption, with its text if one is given.
  construct new(text as String)
}

// A form row: a fixed-width, right-aligned label beside one or more controls.
class FormRow is Box {
  // Makes a row of `labelText` beside the control (or controls).
  construct new()

  // Makes a row of `labelText` beside the control (or controls).
  construct new(labelText as String)

  // Makes a row of `labelText` beside the control (or controls).
  construct new(labelText as String, control as WidgetNode or List(of WidgetNode))

  // Makes a row of `labelText` beside the control (or controls).
  construct new(labelText as String, control as WidgetNode or List(of WidgetNode), opts as FormRowOptions)

  // The row's label, for styling it.
  labelWidget as Label // read-only
}

// A file's or an app's picture, drawn by the host from a spec (an icon, an
// image, a composite) at explicit sizes, with its alias, shared and syncing
// badges. Filer's and the desktop's icons are Glyphs.
class Glyph is Widget {
  // A glyph of `spec` (null: none yet) at the sizes `options` gives (a 32px
  // box, a 24px icon by default).
  construct new()

  // A glyph of `spec` (null: none yet) at the sizes `options` gives (a 32px
  // box, a 24px icon by default).
  construct new(spec as String or GlyphComposite)

  // A glyph of `spec` (null: none yet) at the sizes `options` gives (a 32px
  // box, a 24px icon by default).
  construct new(spec as String or GlyphComposite, options as GlyphOptions)

  // Sets the glyph's sizes.
  glyphMetrics(metrics as GlyphMetrics) as Glyph

  // Shows another picture (null: none).
  spec() as Glyph

  // Shows another picture (null: none).
  spec(value as String or GlyphComposite) as Glyph

  // Tints a monochrome icon in the text colour around it.
  inheritForeground() as Glyph

  // Tints a monochrome icon in the text colour around it.
  inheritForeground(value as Bool) as Glyph

  // Shows or hides the syncing badge.
  syncing(value as Bool) as Glyph
}

// A pixel icon from the desktop's glyph set ("folder", "play", …), tinted in
// the text colour.
class Icon is Widget {
  // Makes an icon showing the glyph `name` (a star when none is given).
  construct new()

  // Makes an icon showing the glyph `name` (a star when none is given).
  construct new(name as String)

  // Shows another glyph.
  name(value as String) as Icon

  // `name()` that follows a signal.
  bindName(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Icon
}

// A picture, from an address (a `/Home/…` path's URL, or a data: URL).
class Image is Widget {
  // Makes an image from an address, with the text that describes it.
  construct new()

  // Makes an image from an address, with the text that describes it.
  construct new(source as String)

  // Makes an image from an address, with the text that describes it.
  construct new(source as String, alt as String)

  // Sets the picture's address (null: none).
  source as String or Null

  // Sets the picture's address (null: none).
  source=(value as String)

  // Shows a picture file (a `/Home/…` path; null: none).
  file as String or Null

  // Shows a picture file (a `/Home/…` path; null: none).
  file=(value as String)

  // Sets how the picture fills the widget: "contain" (all of it shows),
  // "cover" (it fills, cropped) or "fill" (it stretches).
  fit as "contain" or "cover" or "fill"

  // Sets how the picture fills the widget: "contain" (all of it shows),
  // "cover" (it fills, cropped) or "fill" (it stretches).
  fit=(value as "contain" or "cover" or "fill")

  // Sets the picture's address (null: none).
  source() as Image

  // Sets the picture's address (null: none).
  source(value as String) as Image

  // The picture's address (null: none).
  getSource() as String or Null

  // Shows a picture file (a `/Home/…` path; null: none).
  file() as Image

  // Shows a picture file (a `/Home/…` path; null: none).
  file(path as String) as Image

  // The picture file shown, or null.
  getFile() as String or Null

  // Sets the text that describes the picture.
  alt(value as String) as Image

  // Sets how the picture fills the widget: "contain" (all of it shows),
  // "cover" (it fills, cropped) or "fill" (it stretches).
  fit(value as "contain" or "cover" or "fill") as Image

  // How the picture fills the widget ("contain" where none was set).
  getFit() as "contain" or "cover" or "fill"

  // Follows a signal with how the picture fills the widget.
  bindFit(signal as Signal(of "contain" or "cover" or "fill") or Computed(of "contain" or "cover" or "fill") or (Fn() as "contain" or "cover" or "fill")) as Image

  // Follows a signal with the picture's address.
  bindSource(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Image

  // The picture finished loading.
  onLoad(fn as Fn(ImageLoadEvent))

  // The picture could not be loaded.
  onError(fn as Fn(ImageErrorEvent))
}

// A titled frame around related widgets. What it holds flows inside the
// frame, below the title; a child placed at x, y measures from the group
// box's top-left corner. A disabled group box greys its frame, and nothing
// inside it takes clicks, keys or focus.
class GroupBox is Widget {
  // Makes a group box with a title.
  construct new()

  // Makes a group box with a title.
  construct new(title as String)

  // Sets the title shown in the frame.
  title as String

  // Sets the title shown in the frame.
  title=(value as String)

  // Sets the title shown in the frame.
  title(value as String) as GroupBox

  // The title shown in the frame.
  getTitle() as String
}

// A picture, a surface to draw on and a container for other widgets. The
// drawing calls use the pen (`penColor`, `penWidth`, `textSize`) unless given
// a colour; `drawText` writes at the pen's position and moves it a line down.
// `onPaint` asks for the drawing when the box is first laid out, whenever it
// changes size, and on `refresh()`.
class PictureBox is Widget {
  // Makes an empty picture box with a border.
  construct new()

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture as String or Null

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture=(value as String)

  // Draws a border around the box (or, given false, none).
  bordered as Bool

  // Draws a border around the box (or, given false, none).
  bordered=(value as Bool)

  // Sets the pen's colour (null: the theme's foreground).
  penColor as Color or Null

  // Sets the pen's colour (null: the theme's foreground).
  penColor=(value as Color)

  // Sets how wide lines, boxes and circles draw, in pixels (at least 1).
  penWidth as Num

  // Sets how wide lines, boxes and circles draw, in pixels (at least 1).
  penWidth=(value as Num)

  // Sets the size `drawText` writes at, in pixels (at least 6).
  textSize as Num

  // Sets the size `drawText` writes at, in pixels (at least 6).
  textSize=(value as Num)

  // Sets where the next text goes, from the left, in pixels.
  penX as Num

  // Sets where the next text goes, from the left, in pixels.
  penX=(value as Num)

  // Sets where the next text goes, from the top, in pixels.
  penY as Num

  // Sets where the next text goes, from the top, in pixels.
  penY=(value as Num)

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture() as PictureBox

  // Shows a picture file behind the drawing (a `/Home/…` path; null: none).
  picture(path as String) as PictureBox

  // The picture file shown, or null.
  getPicture() as String or Null

  // Stretches the picture to fill the box (or, given false, fits it inside).
  stretch() as PictureBox

  // Stretches the picture to fill the box (or, given false, fits it inside).
  stretch(value as Bool) as PictureBox

  // Whether the picture is stretched to fill the box.
  isStretched() as Bool

  // Draws a border around the box (or, given false, none).
  bordered() as PictureBox

  // Draws a border around the box (or, given false, none).
  bordered(value as Bool) as PictureBox

  // Whether the box has a border.
  isBordered() as Bool

  // Sets the pen's colour (null: the theme's foreground).
  penColor() as PictureBox

  // Sets the pen's colour (null: the theme's foreground).
  penColor(value as Color) as PictureBox

  // The pen's colour, or null for the theme's foreground.
  getPenColor() as Color or Null

  // Sets how wide lines, boxes and circles draw, in pixels (at least 1).
  penWidth(value as Num) as PictureBox

  // How wide lines, boxes and circles draw, in pixels.
  getPenWidth() as Num

  // Sets the size `drawText` writes at, in pixels (at least 6).
  textSize(value as Num) as PictureBox

  // The size `drawText` writes at, in pixels.
  getTextSize() as Num

  // Sets where the next text goes, from the left, in pixels.
  penX(value as Num) as PictureBox

  // Where the next text goes, from the left, in pixels.
  getPenX() as Num

  // Sets where the next text goes, from the top, in pixels.
  penY(value as Num) as PictureBox

  // Where the next text goes, from the top, in pixels.
  getPenY() as Num

  // Clears everything drawn; the pen goes back to 0, 0.
  clear() as PictureBox

  // Draws a line (in the pen's colour, or the colour given); the pen moves to
  // its end.
  line(x1 as Num, y1 as Num, x2 as Num, y2 as Num) as PictureBox

  // Draws a line (in the pen's colour, or the colour given); the pen moves to
  // its end.
  line(x1 as Num, y1 as Num, x2 as Num, y2 as Num, color as Color) as PictureBox

  // Draws a rectangle's outline (in the pen's colour, or the colour given).
  box(x as Num, y as Num, width as Num, height as Num) as PictureBox

  // Draws a rectangle's outline (in the pen's colour, or the colour given).
  box(x as Num, y as Num, width as Num, height as Num, color as Color) as PictureBox

  // Fills a rectangle (in the pen's colour, or the colour given).
  fillBox(x as Num, y as Num, width as Num, height as Num) as PictureBox

  // Fills a rectangle (in the pen's colour, or the colour given).
  fillBox(x as Num, y as Num, width as Num, height as Num, color as Color) as PictureBox

  // Draws a circle's outline around (x, y) (in the pen's colour, or the
  // colour given).
  circle(x as Num, y as Num, radius as Num) as PictureBox

  // Draws a circle's outline around (x, y) (in the pen's colour, or the
  // colour given).
  circle(x as Num, y as Num, radius as Num, color as Color) as PictureBox

  // Fills a circle around (x, y) (in the pen's colour, or the colour given).
  fillCircle(x as Num, y as Num, radius as Num) as PictureBox

  // Fills a circle around (x, y) (in the pen's colour, or the colour given).
  fillCircle(x as Num, y as Num, radius as Num, color as Color) as PictureBox

  // Sets one pixel (in the pen's colour, or the colour given); the pen moves
  // there.
  point(x as Num, y as Num) as PictureBox

  // Sets one pixel (in the pen's colour, or the colour given); the pen moves
  // there.
  point(x as Num, y as Num, color as Color) as PictureBox

  // Writes text at the pen's position; the pen moves to the start of the next
  // line.
  drawText(text as String) as PictureBox

  // Asks for the drawing again (`onPaint`).
  refresh() as PictureBox

  // The box needs its drawing: it was first laid out, changed size, or
  // `refresh()` was called.
  onPaint(fn as Fn(PictureBoxPaintEvent))
}

// A line across the widget's box: horizontal, vertical, or diagonal down (top
// left to bottom right) or up (bottom left to top right).
class Line is Widget {
  // Makes a line that crosses its box that way (horizontally by default).
  construct new()

  // Makes a line that crosses its box that way (horizontally by default).
  construct new(direction as "horizontal" or "vertical" or "down" or "up")

  // Sets which way the line crosses its box.
  direction as "horizontal" or "vertical" or "down" or "up"

  // Sets which way the line crosses its box.
  direction=(value as "horizontal" or "vertical" or "down" or "up")

  // Sets the line's colour.
  strokeColor as Color

  // Sets the line's colour.
  strokeColor=(value as Color)

  // Sets the line's width, in pixels (at least 1).
  strokeWidth as Num

  // Sets the line's width, in pixels (at least 1).
  strokeWidth=(value as Num)

  // Sets which way the line crosses its box.
  direction(value as "horizontal" or "vertical" or "down" or "up") as Line

  // Which way the line crosses its box.
  getDirection() as "horizontal" or "vertical" or "down" or "up"

  // Sets the line's colour.
  strokeColor(value as Color) as Line

  // The line's colour.
  getStrokeColor() as Color

  // Sets the line's width, in pixels (at least 1).
  strokeWidth(value as Num) as Line

  // The line's width, in pixels.
  getStrokeWidth() as Num
}

// A drawn figure — rectangle, square, oval, circle, or a rounded rectangle or
// square — with a fill and an outline. The square kinds are centred in the
// widget's box; the outline is drawn inside it.
class Shape is Widget {
  // Makes a shape of that figure (a rectangle by default).
  construct new()

  // Makes a shape of that figure (a rectangle by default).
  construct new(figure as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare")

  // Sets the figure drawn.
  figure as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare"

  // Sets the figure drawn.
  figure=(value as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare")

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor as Color or Null

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor=(value as Color)

  // Sets the outline's colour (null: no outline).
  strokeColor as Color or Null

  // Sets the outline's colour (null: no outline).
  strokeColor=(value as Color)

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth as Num

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth=(value as Num)

  // Sets the figure drawn.
  figure(value as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare") as Shape

  // The figure drawn.
  getFigure() as "rectangle" or "square" or "oval" or "circle" or "roundedRectangle" or "roundedSquare"

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor() as Shape

  // Fills the inside with a colour (null: the inside stays transparent).
  fillColor(value as Color) as Shape

  // The inside's colour, or null when it is transparent.
  getFillColor() as Color or Null

  // Sets the outline's colour (null: no outline).
  strokeColor() as Shape

  // Sets the outline's colour (null: no outline).
  strokeColor(value as Color) as Shape

  // The outline's colour, or null when there is none.
  getStrokeColor() as Color or Null

  // Sets the outline's width, in pixels (at least 1).
  strokeWidth(value as Num) as Shape

  // The outline's width, in pixels.
  getStrokeWidth() as Num
}

// A lazily loaded picture that fits its box (pixel art stays crisp).
class Img is Image {
  // Makes an empty picture.
  construct new()

  // Shows the picture at `value` (null: none).
  src() as Img

  // Shows the picture at `value` (null: none).
  src(value as String) as Img

  // `src()` that follows a signal.
  bindSrc(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Img
}

// A link that opens an address (a web page, a yore: address) when clicked.
class Link is Widget {
  // Makes a link to `href` showing `text`.
  construct new()

  // Makes a link to `href` showing `text`.
  construct new(href as String)

  // Makes a link to `href` showing `text`.
  construct new(href as String, text as String)

  // Makes a link to `href` showing `text`.
  construct new(href as String, text as String, options as LinkOptions)
}

// A handheld toy with a 48×32 LCD and three buttons, A, B and C (Tama). Draw
// on its `screen` — a Canvas — and hear its buttons with `onAction`.
class LcdDevice is Box {
  // The device, its screen blank.
  construct new()

  // The 48×32 screen: a pixelated Canvas to draw on.
  screen() as Canvas

  // A button was pressed: "A", "B" or "C".
  onAction(fn as Fn(LcdDeviceActionEvent))
}

// A master/detail split: a list pane and a detail pane with a draggable
// divider, each with an optional header band.
class ListDetail is SplitView {
  // Makes the split of `list` beside `detail`.
  construct new()

  // Makes the split of `list` beside `detail`.
  construct new(list as Widget)

  // Makes the split of `list` beside `detail`.
  construct new(list as Widget, detail as Widget)

  // Makes the split of `list` beside `detail`.
  construct new(list as Widget, detail as Widget, opts as ListDetailOptions)
}

// A titled, bordered box that groups related content. `section(icon, title)`
// makes it a settings page's framed section.
class Panel is Box {
  // Makes a panel, with a small caption title if one is given.
  construct new()

  // Makes a panel, with a small caption title if one is given.
  construct new(title as String)

  // The title label, when the panel was made with a title.
  titleWidget as Label or Null // read-only

  // Drops the border, tint and padding: the panel only groups.
  borderless() as Panel

  // Accent-tinted header band across the panel width. This is the retained
  // counterpart of the compatibility Panel's section-header recipe, kept here
  // so app migrations do not duplicate its typography and spacing.
  headerBand(children as WidgetNode or List(of WidgetNode)) as Panel

  // Accent-tinted header band across the panel width. This is the retained
  // counterpart of the compatibility Panel's section-header recipe, kept here
  // so app migrations do not duplicate its typography and spacing.
  headerBand(children as WidgetNode or List(of WidgetNode), color as Color) as Panel

  // A framed section of a settings or details page: a thin rounded border on
  // the window's colour, and a band across the top with a glyph and the
  // section's title. Its body is what you add after; it pads itself.
  section(icon as String, title as String) as Panel
}

// How a widget looks in one of its states: a background, a colour, a border,
// an outline, a weight… Build one and give it to the state: `hover(style)`,
// `active(style)`, `selectedStyle(style)`, `focusStyle(style)`. Only what it
// sets changes; the rest stays the widget's own.
class Style {
  // Makes an empty style: it changes nothing until you set something.
  construct new()

  // Sets the background colour.
  background(value as Color) as Style

  // Sets the text colour.
  foreground(value as Color) as Style

  // Sets how opaque the widget is, from 0 (invisible) to 1.
  opacity(value as Num) as Style

  // Sets the text's weight: "normal", "medium", "bold", or a number (400,
  // 700).
  weight(value as "normal" or "bold" or "medium" or Num) as Style

  // Sets a border all round: its colour, width in pixels and pattern.
  border(color as Color) as Style

  // Sets a border all round: its colour, width in pixels and pattern.
  border(color as Color, width as Num) as Style

  // Sets a border all round: its colour, width in pixels and pattern.
  border(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Style

  // Sets a border along the bottom edge only.
  borderBottom(color as Color) as Style

  // Sets a border along the bottom edge only.
  borderBottom(color as Color, width as Num) as Style

  // Sets a border along the bottom edge only.
  borderBottom(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Style

  // Sets an outline outside the border (a focus ring): colour, width, how far
  // out, pattern.
  outline(color as Color) as Style

  // Sets an outline outside the border (a focus ring): colour, width, how far
  // out, pattern.
  outline(color as Color, width as Num) as Style

  // Sets an outline outside the border (a focus ring): colour, width, how far
  // out, pattern.
  outline(color as Color, width as Num, offset as Num) as Style

  // Sets an outline outside the border (a focus ring): colour, width, how far
  // out, pattern.
  outline(color as Color, width as Num, offset as Num, pattern as "solid" or "dashed" or "dotted") as Style

  // Sets a drop shadow: its colour, offset, blur and spread in pixels.
  shadow(color as Color) as Style

  // Sets a drop shadow: its colour, offset, blur and spread in pixels.
  shadow(color as Color, offsetX as Num) as Style

  // Sets a drop shadow: its colour, offset, blur and spread in pixels.
  shadow(color as Color, offsetX as Num, offsetY as Num) as Style

  // Sets a drop shadow: its colour, offset, blur and spread in pixels.
  shadow(color as Color, offsetX as Num, offsetY as Num, blur as Num) as Style

  // Sets a drop shadow: its colour, offset, blur and spread in pixels.
  shadow(color as Color, offsetX as Num, offsetY as Num, blur as Num, spread as Num) as Style

  // Underlines the text (in `color`, or the text's own).
  underline() as Style

  // Underlines the text (in `color`, or the text's own).
  underline(color as Color) as Style

  // Sets the pointer's shape over the widget ("pointer", "text", "move"…).
  cursor(value as "default" or "pointer" or "text" or "grab" or "grabbing" or "move" or "cell" or "copy" or "crosshair" or "not-allowed" or "none" or "zoom-in" or "col-resize" or "row-resize" or "ew-resize" or "ns-resize" or "nesw-resize" or "nwse-resize") as Style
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
  value=(value as Color)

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
class ColorPickerPanel is Box {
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

// A paragraph of text.
class Paragraph is Widget {
  // Makes a paragraph with its text.
  construct new()

  // Makes a paragraph with its text.
  construct new(text as String)
}

// A search box: a magnifier, a bare text field and a clear button. It keeps
// its own text (`value`); `onInput` reports every change, the clear button's
// included.
class SearchField is Box {
  // An empty search box; `placeholder` is its hint (default "Find").
  construct new()

  // An empty search box; `placeholder` is its hint (default "Find").
  construct new(opts as SearchFieldOptions)

  // Sets the text (without reporting it).
  value as String

  // Sets the text (without reporting it).
  value=(value as String)

  // Sets the text (without reporting it).
  value(text as String) as SearchField

  // The text in the box.
  getValue() as String

  // Follows a signal of the text (see `value`). Pair it with `onInput` to
  // keep the signal following the user.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as SearchField

  // Turns the browser's spell checking on or off.
  spellcheck(value as Bool) as SearchField

  // A widget after the clear button (a count, a filter menu).
  trailing(widget as Widget) as SearchField

  // The user typed, deleted or cleared: the new text.
  onInput(fn as Fn(SearchFieldInputEvent))

  // The user pressed Enter: the text.
  onEnter(fn as Fn(SearchFieldEnterEvent))

  // The user pressed Escape.
  onEscape(fn as Fn(SearchFieldEscapeEvent))

  // A key went down or up in the box; the sample's `preventDefault` stops
  // what it would do, `consume` stops it reaching the widgets around.
  onKeys(fn as Fn(TextControlKeySample))
}

// The small uppercase caption over a group, a list or a panel section.
class SectionHeader is Label {
  // Makes a caption, with its text if one is given.
  construct new()

  // Makes a caption, with its text if one is given.
  construct new(text as String)

  // Adds a hairline under the caption.
  divider() as SectionHeader

  // Adds a hairline under the caption.
  divider(color as Color) as SectionHeader
}

// Empty space that grows to push its neighbours apart in a row or column.
class Spacer is Box {
  // Makes a spacer.
  construct new()
}

// A strip of tabs over a host that holds their panes.
class TabbedPane is Box {
  // Makes a strip of the tabs `options`, the first selected, and its empty
  // pane host.
  construct new()

  // Makes a strip of the tabs `options`, the first selected, and its empty
  // pane host.
  construct new(options as List(of TabOption))

  // Makes a strip of the tabs `options`, the first selected, and its empty
  // pane host.
  construct new(options as List(of TabOption), opts as TabsOptions)

  // The pane host. Place it where the body goes. Defaults to the shape every
  // caller had built by hand: a column that claims the remaining space and
  // may shrink below its content; framed when the tabs are connected.
  panes as Box // read-only

  // Selects the tab whose value is `value`.
  value as String

  // Selects the tab whose value is `value`.
  value=(value as String)

  // Adds `widget` to the pane host, shown while the tab `value` is selected.
  pane(value as String, widget as Widget) as TabbedPane

  // Selects the tab whose value is `value`.
  value(value as String) as TabbedPane

  // The selected tab's value.
  getValue() as String

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as TabbedPane

  // Runs when the user selects another tab, with its value.
  onChange(fn as Fn(TabbedPaneChangeEvent))
}

// A table of rows and cells: TableHead and TableBody of TableRows of
// TableCells.
class Table is Widget {
  // Makes an empty table.
  construct new()

  // Sizes columns by the first row alone (fast, predictable widths).
  fixedLayout() as Table

  // Shares one border between neighbouring cells.
  borderCollapse() as Table
}

// The body rows of a table.
class TableBody is Widget {
  // Makes an empty body.
  construct new()
}

// One cell of a table row.
class TableCell is Widget {
  // Makes a cell, with its text if one is given.
  construct new()

  // Makes a cell, with its text if one is given.
  construct new(text as String)

  // Spans `value` columns.
  columnSpan(value as Num) as TableCell
}

// The header rows of a table.
class TableHead is Widget {
  // Makes an empty header.
  construct new()
}

// A header cell: the caption of a column (or row).
class TableHeaderCell is Widget {
  // Makes a header cell, with its text if one is given.
  construct new()

  // Makes a header cell, with its text if one is given.
  construct new(text as String)

  // Draws it as a data grid's column header (with the sort affordance when
  // `sortable`).
  dataHeader() as TableHeaderCell

  // Draws it as a data grid's column header (with the sort affordance when
  // `sortable`).
  dataHeader(sortable as Bool) as TableHeaderCell
}

// One row of a table.
class TableRow is Widget {
  // Makes an empty row.
  construct new()
}

// A text field for several lines.
class TextArea is TextControl {
  // Makes an empty text area.
  construct new()

  // Draws ruled lines behind the text, like a note pad.
  ruledNote() as TextArea

  // Sets how many lines tall the area is.
  rows(value as Num) as TextArea

  // Grows the area with its text, up to maxRows lines.
  autoGrow() as TextArea

  // Grows the area with its text, up to maxRows lines.
  autoGrow(maxRows as Num) as TextArea

  // Sets which way the user can resize the area: "both", "horizontal",
  // "vertical" or "none".
  resizable(mode as "both" or "horizontal" or "vertical" or "none") as TextArea
}

// The semantic application window: the program-facing content root, plus the
// typed frame API for its renderer-realized chrome.
class Window is Widget {
  // Makes a window. With no options it is a window built in code: give it a
  // title and content, then `show()` it.
  construct new()

  // Makes a window. With no options it is a window built in code: give it a
  // title and content, then `show()` it.
  construct new(options as WindowOptions)

  // Sets the title in the window's titlebar (null: its name).
  title as String or Null

  // Sets the title in the window's titlebar (null: its name).
  title=(value as String)

  // Sets the page every print from this window starts from: its content's
  // `print()`, `printContent()` and `Printer.print`. Options a print gives
  // win over it.
  pageSetup as PageSetup

  // Sets the page every print from this window starts from: its content's
  // `print()`, `printContent()` and `Printer.print`. Options a print gives
  // win over it.
  pageSetup=(value as PageSetup)

  // Gives the window a titlebar menu: its title opens `menu`'s items, and
  // their shortcuts pick them while the window has the focus; null takes it
  // away. Set it before the window is shown — the title's chevron is built
  // with the frame (a window mounted with `titleMenu: true` has one). The
  // menu is live: bind its items' state, or fill it from `onOpen`.
  menu as Menu or Null

  // Gives the window a titlebar menu: its title opens `menu`'s items, and
  // their shortcuts pick them while the window has the focus; null takes it
  // away. Set it before the window is shown — the title's chevron is built
  // with the frame (a window mounted with `titleMenu: true` has one). The
  // menu is live: bind its items' state, or fill it from `onOpen`.
  menu=(value as Menu)

  // The document the window shows, or null when it shows none.
  document as Document or Null // read-only

  // Sets the title in the window's titlebar (null: its name).
  title() as Window

  // Sets the title in the window's titlebar (null: its name).
  title(value as String) as Window

  // The title in the window's titlebar.
  getTitle() as String

  // Sets the page every print from this window starts from: its content's
  // `print()`, `printContent()` and `Printer.print`. Options a print gives
  // win over it.
  pageSetup(setup as PageSetup) as Window

  // The page prints from this window start from (pageSetup's).
  getPageSetup() as PageSetup

  // Prints `content` without ever showing it — a report, a listing, pages
  // composed only for paper — on this window's page setup. The window must be
  // showing. It keeps the content until the next print.
  printContent(content as WidgetNode) as Window

  // Prints `content` without ever showing it — a report, a listing, pages
  // composed only for paper — on this window's page setup. The window must be
  // showing. It keeps the content until the next print.
  printContent(content as WidgetNode, options as PrintOptions) as Window

  // Pops `menu`'s items up as a menu over this window: at `x`, `y` (pixels
  // from its content's corner), else where the pointer is. It returns at
  // once; a pick runs the item's Click handlers. The window must be showing.
  popupMenu(menu as Menu) as Window

  // Pops `menu`'s items up as a menu over this window: at `x`, `y` (pixels
  // from its content's corner), else where the pointer is. It returns at
  // once; a pick runs the item's Click handlers. The window must be showing.
  popupMenu(menu as Menu, x as Num) as Window

  // Pops `menu`'s items up as a menu over this window: at `x`, `y` (pixels
  // from its content's corner), else where the pointer is. It returns at
  // once; a pick runs the item's Click handlers. The window must be showing.
  popupMenu(menu as Menu, x as Num, y as Num) as Window

  // Gives the window a titlebar menu: its title opens `menu`'s items, and
  // their shortcuts pick them while the window has the focus; null takes it
  // away. Set it before the window is shown — the title's chevron is built
  // with the frame (a window mounted with `titleMenu: true` has one). The
  // menu is live: bind its items' state, or fill it from `onOpen`.
  menu() as Window

  // Gives the window a titlebar menu: its title opens `menu`'s items, and
  // their shortcuts pick them while the window has the focus; null takes it
  // away. Set it before the window is shown — the title's chevron is built
  // with the frame (a window mounted with `titleMenu: true` has one). The
  // menu is live: bind its items' state, or fill it from `onOpen`.
  menu(menu as Menu) as Window

  // The window's titlebar menu, or null.
  getMenu() as Menu or Null

  // Shows the window. The first time, it goes on the desktop as a window of
  // the program `owner` belongs to (a script's own window, supplied for it);
  // after that it comes back where it was. Given a lifetime (a script's,
  // supplied for it), the window closes when the lifetime ends. Its canvases
  // paint in that program's drawing thread (supplied for it).
  show() as Window

  // Whether this is the window the user is working in.
  isActive() as Bool

  // Whether the window is minimized to the taskbar.
  isMinimized() as Bool

  // Shows (true) or hides (false) the window, keeping it.
  setVisibility(visible as Bool) as Window

  // Sizes the window so its content area is width × height pixels.
  setBodySize(width as Num, height as Num) as Window

  // Takes over the close box: pressing it calls the handler instead of
  // closing the window, which stays until the handler closes it (a form runs
  // its Unload first). The latest handler wins. Set it before the window is
  // shown.
  onCloseRequest(fn as Fn(WindowCloseRequestEvent))
}

// A menu item — and, through its items, a menu: text, a check mark, a
// shortcut, a submenu. Click handlers run when the user picks it (or presses
// its shortcut). Build one in code and pop it up with a window's
// `popupMenu(menu)`.
class Menu {
  // A new item showing `text`. `Menu.new()` makes one to use as a separator
  // or a menu that is only its items.
  construct new()

  // A new item showing `text`. `Menu.new()` makes one to use as a separator
  // or a menu that is only its items.
  construct new(text as String)

  // The item, as text: what it shows.
  toString as String // read-only

  // Sets what the item shows.
  text as String

  // Sets what the item shows.
  text=(value as Printable)

  // Shows or clears the item's check mark.
  checked as Bool

  // Shows or clears the item's check mark.
  checked=(value as Bool)

  // Shows the item's state as a check mark or, for one of a set of choices, a
  // radio dot; null (the default) draws a check mark only while checked.
  indicator as "radio" or "check" or Null

  // Shows the item's state as a check mark or, for one of a set of choices, a
  // radio dot; null (the default) draws a check mark only while checked.
  indicator=(value as "radio" or "check")

  // Lets the item be picked, or greys it out (its shortcut does nothing).
  enabled as Bool

  // Lets the item be picked, or greys it out (its shortcut does nothing).
  enabled=(value as Bool)

  // Puts the item in its menu, or leaves it out. A hidden menu can still pop
  // up its own items.
  visible as Bool

  // Puts the item in its menu, or leaves it out. A hidden menu can still pop
  // up its own items.
  visible=(value as Bool)

  // Sets the glyph before the item's text (an icon name, "save"); null for
  // none.
  icon as String or Null

  // Sets the glyph before the item's text (an icon name, "save"); null for
  // none.
  icon=(value as String)

  // Sets a dim glyph at the item's end (a star on the default choice); null
  // for none.
  trailingIcon as String or Null

  // Sets a dim glyph at the item's end (a star on the default choice); null
  // for none.
  trailingIcon=(value as String)

  // Shows a colour chip before the item's text (a colour choice) in place of
  // a glyph; null for none.
  swatch as Color or Null

  // Shows a colour chip before the item's text (a colour choice) in place of
  // a glyph; null for none.
  swatch=(value as Color)

  // Keeps the menu open when the item is picked (a setting to try in place).
  keepOpen as Bool

  // Keeps the menu open when the item is picked (a setting to try in place).
  keepOpen=(value as Bool)

  // Makes the item a caption heading the items under it (not pickable).
  header as Bool

  // Makes the item a caption heading the items under it (not pickable).
  header=(value as Bool)

  // Lists the item (and its submenu) in a window's command palette, or leaves
  // it out (true by default; a Recent Files submenu is data, not commands).
  inCommandPalette as Bool

  // Lists the item (and its submenu) in a window's command palette, or leaves
  // it out (true by default; a Recent Files submenu is data, not commands).
  inCommandPalette=(value as Bool)

  // Sets the key that picks the item while its window has the focus:
  // "Ctrl+S", "F5", "Alt+Shift+N"; null for none. A key other than F1–F24
  // needs Ctrl or Alt (the window's text boxes need the rest).
  shortcut as String or Null

  // Sets the key that picks the item while its window has the focus:
  // "Ctrl+S", "F5", "Alt+Shift+N"; null for none. A key other than F1–F24
  // needs Ctrl or Alt (the window's text boxes need the rest).
  shortcut=(value as String)

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item. `shortcut()` binds one.
  shortcutHint as String or Null

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item. `shortcut()` binds one.
  shortcutHint=(value as String)

  // Keeps any value with the item (a file's path on a Recent item).
  tag as Any

  // Keeps any value with the item (a file's path on a Recent item).
  tag=(value as Any)

  // Makes the item a separator line (it has no text, check mark or items).
  separator as Bool

  // Makes the item a separator line (it has no text, check mark or items).
  separator=(value as Bool)

  // Sets what the item shows.
  text(value as Printable) as Menu

  // What the item shows.
  getText() as String

  // `text()` that follows a signal (for as long as the code that made the
  // item lives — a view's bindings end with the view).
  bindText(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Menu

  // Shows or clears the item's check mark.
  checked(value as Bool) as Menu

  // Whether the item shows a check mark.
  isChecked() as Bool

  // `checked()` that follows a signal: an open menu shows the change.
  bindChecked(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Menu

  // Shows the item's state as a check mark or, for one of a set of choices, a
  // radio dot; null (the default) draws a check mark only while checked.
  indicator() as Menu

  // Shows the item's state as a check mark or, for one of a set of choices, a
  // radio dot; null (the default) draws a check mark only while checked.
  indicator(value as "radio" or "check") as Menu

  // How the item shows its state, or null.
  getIndicator() as "radio" or "check" or Null

  // Lets the item be picked, or greys it out (its shortcut does nothing).
  enabled(value as Bool) as Menu

  // Whether the item can be picked.
  isEnabled() as Bool

  // `enabled()` that follows a signal.
  bindEnabled(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Menu

  // Puts the item in its menu, or leaves it out. A hidden menu can still pop
  // up its own items.
  visible(value as Bool) as Menu

  // Whether the item is in its menu.
  isVisible() as Bool

  // `visible()` that follows a signal.
  bindVisible(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Menu

  // Sets the glyph before the item's text (an icon name, "save"); null for
  // none.
  icon() as Menu

  // Sets the glyph before the item's text (an icon name, "save"); null for
  // none.
  icon(name as String) as Menu

  // The glyph before the item's text, or null.
  getIcon() as String or Null

  // Sets a dim glyph at the item's end (a star on the default choice); null
  // for none.
  trailingIcon() as Menu

  // Sets a dim glyph at the item's end (a star on the default choice); null
  // for none.
  trailingIcon(name as String) as Menu

  // The glyph at the item's end, or null.
  getTrailingIcon() as String or Null

  // Shows a colour chip before the item's text (a colour choice) in place of
  // a glyph; null for none.
  swatch() as Menu

  // Shows a colour chip before the item's text (a colour choice) in place of
  // a glyph; null for none.
  swatch(color as Color) as Menu

  // The item's colour chip, or null.
  getSwatch() as Color or Null

  // Keeps the menu open when the item is picked (a setting to try in place).
  keepOpen() as Menu

  // Keeps the menu open when the item is picked (a setting to try in place).
  keepOpen(on as Bool) as Menu

  // Whether picking the item leaves the menu open.
  isKeepOpen() as Bool

  // Makes the item a caption heading the items under it (not pickable).
  header() as Menu

  // Makes the item a caption heading the items under it (not pickable).
  header(on as Bool) as Menu

  // Whether the item is a caption.
  isHeader() as Bool

  // Lists the item (and its submenu) in a window's command palette, or leaves
  // it out (true by default; a Recent Files submenu is data, not commands).
  inCommandPalette(on as Bool) as Menu

  // Whether the item is listed in a command palette.
  isInCommandPalette() as Bool

  // Sets the key that picks the item while its window has the focus:
  // "Ctrl+S", "F5", "Alt+Shift+N"; null for none. A key other than F1–F24
  // needs Ctrl or Alt (the window's text boxes need the rest).
  shortcut() as Menu

  // Sets the key that picks the item while its window has the focus:
  // "Ctrl+S", "F5", "Alt+Shift+N"; null for none. A key other than F1–F24
  // needs Ctrl or Alt (the window's text boxes need the rest).
  shortcut(value as String) as Menu

  // The item's shortcut ("Ctrl+S"), or null.
  getShortcut() as String or Null

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item. `shortcut()` binds one.
  shortcutHint() as Menu

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item. `shortcut()` binds one.
  shortcutHint(hint as String) as Menu

  // The item's shortcut hint, or null.
  getShortcutHint() as String or Null

  // Keeps any value with the item (a file's path on a Recent item).
  tag(value as Any) as Menu

  // The value kept with the item.
  getTag() as Any

  // Makes the item a separator line (it has no text, check mark or items).
  separator() as Menu

  // Makes the item a separator line (it has no text, check mark or items).
  separator(on as Bool) as Menu

  // Whether the item is a separator line.
  isSeparator() as Bool

  // The item's own items (its submenu), in order.
  items() as List(of Menu)

  // Puts `item` in this item's submenu — at the end, or at `index` — taking
  // it from wherever it was.
  add(item as Menu) as Menu

  // Puts `item` in this item's submenu — at the end, or at `index` — taking
  // it from wherever it was.
  add(item as Menu, index as Num) as Menu

  // Takes `item` out of this item's submenu.
  remove(item as Menu) as Menu

  // Empties this item's submenu.
  clear() as Menu

  // Makes `items` this item's submenu, in order (taking each from wherever it
  // was) — what an `onOpen` that rebuilds its menu calls.
  replaceItems(items as List(of Menu)) as Menu

  // Picks the item from code: its Click handlers run.
  click() as Menu

  // The item's submenu is about to show (or the menu, when it is the one a
  // button or `popupMenu` opens): fill or update it now. A change made here —
  // or at any time while the menu is open — shows at once.
  onOpen(fn as Fn(MenuOpenEvent))

  // The item was picked, or its shortcut pressed.
  onClick(fn as Fn(MenuClickEvent))
}

// Text in a block: a string, or runs composed like widgets — `new
// Label("Saved ", run("report.txt").bold(), " — ", run("3
// warnings").color(Color.warning))`.
class Label is Widget {
  // Makes a label from its text: strings and runs, in order.
  construct new()

  // Makes a label from its text: strings and runs, in order.
  construct new(parts as String or Run or List(of String or Run))

  // Makes the label name a control: its access key (`&Name:`) moves the focus
  // to that control.
  labelFor(control as WidgetNode) as Label
}

// A run of text inside a line.
class Span is Widget {
  // Makes a run of text from strings and runs, in order.
  construct new()

  // Makes a run of text from strings and runs, in order.
  construct new(parts as String or Run or List(of String or Run))
}

// A button with no chrome of its own: a row's inline action, a close glyph.
// Pair it with `reveal()` inside a `group()` row to show it on hover.
class GhostButton is Button {
  // Makes a chromeless button, with a text label if one is given.
  construct new()

  // Makes a chromeless button, with a text label if one is given.
  construct new(label as String)
}

// A one-line text field.
class Input is TextControl {
  // Makes a text field; `bare` leaves off its border and background.
  construct new()

  // Makes a text field; `bare` leaves off its border and background.
  construct new(opts as InputOptions)

  // Hides what is typed (or, given false, shows it again).
  password as Bool

  // Hides what is typed (or, given false, shows it again).
  password=(value as Bool)

  // Makes the field take numbers between min and max (in steps of step).
  numeric(opts as NumericRange) as Input

  // Hides what is typed (or, given false, shows it again).
  password() as Input

  // Hides what is typed (or, given false, shows it again).
  password(value as Bool) as Input

  // Whether what is typed is hidden.
  isPassword() as Bool

  // `"color"` is deliberately absent — use the toolkit's `ColorPicker`.
  type(value as "text" or "search" or "url" or "date" or "time" or "number" or "range" or "password") as Input

  // Sets the smallest and largest number the field takes, and its step.
  numericBounds(opts as NumericBounds) as Input

  // The historical flat-input class lost its transparent resting face to the
  // more-specific global input rule. Preserve what main actually paints:
  // standard input chrome at rest, with the class's hover/focus refinements.
  flat() as Input
}

// A floating list of rows hung from a widget — a completion or suggestion
// popup. The program gives the rows (`rows`) and which one is highlighted
// (`highlight`); the listbox reports a pressed row (`onActivate`), a hovered
// one (`onHover`), and its dismissal by an outside press (`onDismissRequest`
// first, which may keep it open, then `onDismiss`). Keys stay with the field
// that opened it. Open it with `openOverlay()`.
class Listbox is Widget {
  // A listbox hung from `options.anchor`, with no rows yet.
  construct new(options as ListboxOptions)

  // Opens the listbox on the desktop's floating layer (it must not be in a
  // tree).
  openOverlay() as Listbox

  // The rows to show, top to bottom (the listbox owns them until the next
  // call).
  rows(rows as List(of Widget)) as Listbox

  // Highlights a row (-1: none) and scrolls it into view.
  highlight(index as Num) as Listbox

  // Closes the listbox.
  close()

  // A row was pressed.
  onActivate(fn as Fn(ListboxRowSample))

  // The pointer moved onto a row.
  onHover(fn as Fn(ListboxRowSample))

  // A press outside would dismiss the listbox; `preventDefault()` keeps it
  // open.
  onDismissRequest(fn as Fn(ListboxDismissRequest))

  // An outside press dismissed the listbox (it closes next).
  onDismiss(fn as Fn(ListboxDismissEvent))
}

// A quick-open palette: a query field over a list that narrows as it is typed
// (fuzzy, best first), hung from the top of a box. Picking a row closes it
// and reports `onPick`; Escape or a press outside closes it too (`onDismiss`,
// after a pick as well). Open one with `openQuickOpen`.
class QuickOpen is Popover {
  // A row was picked (Enter, or a click): its id. The palette has closed.
  onPick(fn as Fn(QuickOpenPick))
}

// A floating panel hung from a rectangle — a picker, a note, a small form. It
// closes on Escape and on a press outside it, and reports that with
// `onDismiss`. Open it with `openOverlay()` (or `openPopover`).
class Popover is Widget {
  // A popover showing `options.content`, hung from `options.anchor`.
  construct new(options as PopoverOptions)

  // Opens the popover on the desktop's floating layer (it must not be in a
  // tree).
  openOverlay() as Popover

  // Closes the popover.
  close()

  // The popover closed: Escape, a press outside it, or `close()`.
  onDismiss(fn as Fn(PopoverDismissEvent))
}

// A standalone icon-only button, outside a toolbar.
class IconButton is GhostButton {
  // Makes a button showing the glyph `icon`; `label` is its tooltip and
  // accessible name.
  construct new()

  // Makes a button showing the glyph `icon`; `label` is its tooltip and
  // accessible name.
  construct new(icon as String)

  // Makes a button showing the glyph `icon`; `label` is its tooltip and
  // accessible name.
  construct new(icon as String, label as String)

  // Swap the glyph — a toggle whose face shows its state.
  iconName as String

  // Swap the glyph — a toggle whose face shows its state.
  iconName=(value as String)

  // Swap the glyph — a toggle whose face shows its state.
  iconName(name as String) as IconButton

  // The glyph it shows.
  getIconName() as String

  // Sets the glyph's size in pixels (16 by default).
  iconSize(px as Num) as IconButton
}

// A renderer-neutral, keyboard-accessible two-pane split. The divider is the
// shared separator (`../split-divider.ts`): a 1px rule inside a 9px hit
// target. Pixel widths keep the legacy `yore-splitter.*` persistence
// namespace while ratio splits keep their historical raw key.
class SplitView is Box {
  // Makes a split of two panes (empty boxes when none are given).
  construct new()

  // Makes a split of two panes (empty boxes when none are given).
  construct new(paneA as Widget)

  // Makes a split of two panes (empty boxes when none are given).
  construct new(paneA as Widget, paneB as Widget)

  // Makes a split of two panes (empty boxes when none are given).
  construct new(paneA as Widget, paneB as Widget, opts as SplitViewOptions)

  // The first pane (left, or top).
  paneA as Widget // read-only

  // The second pane (right, or bottom).
  paneB as Widget // read-only

  // The draggable divider between them.
  divider as Box // read-only

  // Shows or hides pane A (the divider hides with it).
  showA as Bool

  // Shows or hides pane A (the divider hides with it).
  showA=(value as Bool)

  // Shows or hides pane B (the divider hides with it).
  showB as Bool

  // Shows or hides pane B (the divider hides with it).
  showB=(value as Bool)

  // Shows or hides pane A (the divider hides with it).
  showA() as SplitView

  // Shows or hides pane A (the divider hides with it).
  showA(on as Bool) as SplitView

  // Whether pane A shows.
  isShowA() as Bool

  // `showA()` that follows a signal.
  bindShowA(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as SplitView

  // Shows or hides pane B (the divider hides with it).
  showB() as SplitView

  // Shows or hides pane B (the divider hides with it).
  showB(on as Bool) as SplitView

  // Whether pane B shows.
  isShowB() as Bool

  // `showB()` that follows a signal.
  bindShowB(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as SplitView

  // Whether a pane was shown when the split was last used (`persistShown`),
  // or null when nothing is remembered — the app then keeps its own default.
  // `legacyKey` is an older storage key to read once when the split's own is
  // empty (same "1"/"0" text).
  storedShown(pane as "a" or "b") as Bool or Null

  // Whether a pane was shown when the split was last used (`persistShown`),
  // or null when nothing is remembered — the app then keeps its own default.
  // `legacyKey` is an older storage key to read once when the split's own is
  // empty (same "1"/"0" text).
  storedShown(pane as "a" or "b", legacyKey as String) as Bool or Null
}

// Bold text inside a line of text.
class Bold is Widget {
  // Makes bold text from its text (or runs).
  construct new()

  // Makes bold text from its text (or runs).
  construct new(parts as String or Run or List(of String or Run))
}

// A length: pixels, ems, characters, a percentage of the parent, a share of
// the viewport, a fraction of a grid, or a keyword (auto, fill, content).
class Length {
  // The length's unit ("px", "em", "percent"…) or keyword ("auto", "fill").
  unit as String

  // The number of units.
  value as Num or Null

  // A calculation's first length.
  left as Length or Null

  // A calculation's "add" or "subtract".
  operator as "add" or "subtract" or Null

  // A calculation's second length.
  right as Length or Null

  // The safe-area inset an environment length names.
  name as "safe-area-inset-top" or "safe-area-inset-right" or "safe-area-inset-bottom" or "safe-area-inset-left" or Null
}

// A box on the screen by its edges, in desktop pixels: where a menu or
// popover hangs from, where the caret is.
class ScreenBounds {
  // The left edge, in client pixels.
  left as Num

  // The top edge, in client pixels.
  top as Num

  // The right edge, in client pixels.
  right as Num

  // The bottom edge, in client pixels.
  bottom as Num
}

// A colour a widget paints: a theme token (accent, foreground…, with an
// opacity), a mix of two, a light/dark pair, or a fixed RGB.
class ThemeColor {
  // The theme colour's name ("accent", "foreground", "window"…).
  token as "accent" or "background" or "foreground" or "warning" or "success" or "danger" or "share" or "window" or "button" or "input" or "inherit" or Null

  // How opaque, from 0 to 1.
  opacity as Num or Null

  // The two colours a mix blends.
  mix as List(of ThemeColor) or Null

  // Fraction contributed by the first color, from 0 through 1.
  ratio as Num or Null

  // The colour in light mode.
  light as ThemeColor or Null

  // The colour in dark mode.
  dark as ThemeColor or Null

  // Red, green and blue, each from 0 to 255.
  rgb as List(of Num) or Null
}

// A rectangle in pixels: its left and top, its width and height.
class Rect {
  // The left edge, in pixels.
  left as Num

  // The top edge, in pixels.
  top as Num

  // The right edge, in pixels.
  right as Num

  // The bottom edge, in pixels.
  bottom as Num

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num
}

// The modifier keys held during an event: shift, ctrl, alt and meta.
class EventModifiers {
  // Whether Shift was held.
  shift as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Meta (Command) was held.
  meta as Bool
}

// A double-clicked word and where the pointer was.
class WordSample(of T as Widget) {
  // The word: letters, apostrophes and hyphens around the point.
  word as String

  // Where the pointer was, in pixels from the left of the window.
  x as Num

  // Where the pointer was, in pixels from the top of the window.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A drag of the widget began (it was pressed and moved).
class DragStartSample(of T as Widget) {
  // Where the press was, in pixels from the widget's left edge.
  x as Num

  // Where the press was, in pixels from the widget's top edge.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops the drag. From Wren it is recorded, and the embedder that runs the
  // handler honours it after the handler returns (a block cannot: use the
  // widget's `cancelDrag()`).
  preventDefault()
}

// A drag is over the widget.
class DragOverSample(of T as Widget) {
  // "enter" as the drag arrives, "over" as it moves, "leave" as it goes.
  state as "enter" or "over" or "leave"

  // Where the pointer is, in pixels from the widget's left edge.
  x as Num

  // Where the pointer is, in pixels from the widget's top edge.
  y as Num

  // The widget being dragged.
  dragSource as Widget or Null

  // What the drag carries: the dragged widget's dragData.
  data as Any

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Something was dropped on the widget.
class DropSample(of T as Widget) {
  // Where it was dropped, in pixels from the widget's left edge.
  x as Num

  // Where it was dropped, in pixels from the widget's top edge.
  y as Num

  // The widget dragged here (null for files).
  dragSource as Widget or Null

  // What the drag carried: the dragged widget's dragData when it dropped
  // (read `dragSource.dragData` for what it holds now).
  data as Any

  // Files dropped from Filer or the desktop: their full paths (empty for a
  // widget's drag).
  paths as List(of String)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A drag of the widget ended.
class DragEndSample(of T as Widget) {
  // Whether it was dropped on something that allows drops of it.
  dropped as Bool

  // The widget it was dropped on (null when nothing took it).
  target as Widget or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A click: where it happened (x, y), the widget's bounds, and the modifier
// keys held.
class PressSample(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // Which mouse button: 0 the main one, 1 the middle, 2 the secondary.
  button as Num

  // Where the pointer was, in pixels from the left of the window.
  clientX as Num

  // Where the pointer was, in pixels from the top of the window.
  clientY as Num

  // How many clicks in a row this one completes (2 for a double-click).
  clickCount as Num

  // What pointed: "mouse", "pen" or "touch".
  pointerType as "mouse" or "touch" or "pen" or "unknown" or Null

  // The widget's rectangle when it happened.
  bounds as Rect

  // The modifier keys held.
  modifiers as EventModifiers

  // The left edge, in pixels.
  left as Num

  // The top edge, in pixels.
  top as Num

  // The right edge, in pixels.
  right as Num

  // The bottom edge, in pixels.
  bottom as Num

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num

  // Where the pointer was, in pixels from the left of the window.
  x as Num

  // Where the pointer was, in pixels from the top of the window.
  y as Num

  // Whether Control was held.
  ctrl as Bool

  // Whether Meta (Command) was held.
  meta as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Shift was held.
  shift as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops what the event does by default (a key's typing, a click's action).
  // From Wren it is recorded, and the embedder that runs the handler honours
  // it after the handler returns.
  preventDefault()

  // Stops the event reaching the widgets around this one. From Wren it is
  // recorded, and the embedder that runs the handler honours it after the
  // handler returns.
  consume()
}

// A right-click: where it happened (x, y), the widget's bounds, and the
// modifier keys held.
class RightClickSample(of T as Widget) {
  // Where the pointer was, in pixels from the left of the window.
  x as Num

  // Where the pointer was, in pixels from the top of the window.
  y as Num

  // The left edge, in pixels.
  left as Num

  // The top edge, in pixels.
  top as Num

  // The right edge, in pixels.
  right as Num

  // The bottom edge, in pixels.
  bottom as Num

  // The widget's rectangle when it happened.
  bounds as Rect

  // The modifier keys held.
  modifiers as EventModifiers

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One key stroke on this widget or a descendant, as values: which key, its
// legacy numeric code (0 when the platform has none), and the modifiers held.
// `inText` is true while a text field has the input.
class KeyStrokeSample(of T as Widget) {
  // Whether the key went "down" or "up".
  kind as "up" or "down"

  // The key's value ("a", "Enter", "ArrowUp").
  key as String

  // The physical key ("KeyA", "Enter"), whatever the layout.
  code as String

  // The key's number (65 for A), 0 when the platform has none.
  keyCode as Num

  // Whether the key is repeating because it is held down.
  repeat as Bool

  // Whether an input method is composing text.
  composing as Bool

  // Whether the focus is in a text field.
  inText as Bool

  // Whether Shift was held.
  shift as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Meta (Command) was held.
  meta as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A key going down or up on a widget (or inside it), and what the handler
// asks of it.
class KeySample(of T as Widget) {
  // Whether the key went "down" or "up".
  kind as "up" or "down"

  // The key's value ("a", "Enter", "ArrowUp").
  key as String

  // The physical key ("KeyA", "Enter"), whatever the layout.
  code as String

  // The key's number (65 for A), 0 when the platform has none.
  keyCode as Num

  // Whether the key is repeating because it is held down.
  repeat as Bool

  // Whether an input method is composing text.
  composing as Bool

  // Whether the focus is in a text field.
  inText as Bool

  // Whether Shift was held.
  shift as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Meta (Command) was held.
  meta as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops what the key does by default (typing the character, a shortcut).
  // From Wren it is recorded, and the embedder that runs the handler honours
  // it after the handler returns.
  preventDefault()

  // Stops the key reaching the widgets around this one. From Wren it is
  // recorded, and the embedder that runs the handler honours it after the
  // handler returns.
  consume()
}

// A mouse button going down or up, or the mouse moving, over a widget.
class MouseSample(of T as Widget) {
  // The button that went down or up (null for a move).
  button as "left" or "middle" or "right" or Null

  // The buttons held down.
  buttons as List(of "left" or "middle" or "right")

  // Where the pointer is, in pixels from the widget's left edge.
  x as Num

  // Where the pointer is, in pixels from the widget's top edge.
  y as Num

  // Whether Shift was held.
  shift as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Meta (Command) was held.
  meta as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops what the press does by default (the click it would make, the focus
  // it would move). From Wren it is recorded, and the embedder that runs the
  // handler honours it after the handler returns.
  preventDefault()

  // Stops the event reaching the widgets around this one. From Wren it is
  // recorded, and the embedder that runs the handler honours it after the
  // handler returns.
  consume()
}

// Where the pointer was when it entered or left a widget (x, y).
class HoverSample {
  // Where the pointer was, in pixels from the left of the window.
  x as Num

  // Where the pointer was, in pixels from the top of the window.
  y as Num
}

// What a Canvas's Paint event carries.
class CanvasPaintEvent(of T as Canvas) {
  // Draws this frame of the canvas's picture (only during this event).
  painter as Painter

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Canvas's Update event carries.
class CanvasUpdateEvent(of T as Canvas) {
  // Seconds since the last Update (0 the first time).
  elapsed as Num

  // When this frame started, in milliseconds on the desktop's clock.
  now as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A span of text: from the first character up to (not including) to.
class TextRange {
  // Where it starts, a character offset.
  from as Num

  // Where it ends (exclusive), a character offset.
  to as Num
}

// A key stroke in a text field: the key, its code, and the modifier keys
// held.
class TextControlKeySample(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // Whether the key went "down" or "up".
  kind as "up" or "down"

  // The key's value ("a", "Enter", "ArrowUp").
  key as String

  // The physical key ("KeyA", "Enter"), whatever the layout.
  code as String

  // The key's number (65 for A), 0 when the platform has none.
  keyCode as Num

  // Which of a pair of keys (left or right Shift): 0 standard, 1 left, 2
  // right, 3 keypad.
  location as Num

  // Whether the focus is in a text field.
  inText as Bool

  // Whether the key is repeating because it is held down.
  repeat as Bool

  // Whether an input method is composing text.
  composing as Bool

  // The modifier keys held.
  modifiers as EventModifiers

  // Whether Shift was held.
  shift as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Control was held.
  ctrl as Bool

  // Whether Meta (Command) was held.
  meta as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops what the key does by default (typing the character, a shortcut).
  // From Wren it is recorded, and the embedder that runs the handler honours
  // it after the handler returns.
  preventDefault()

  // Stops the key reaching the widgets around this one. From Wren it is
  // recorded, and the embedder that runs the handler honours it after the
  // handler returns.
  consume()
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

// The page a window's prints start from (`Window.pageSetup`).
class PageSetup {
  // Portrait (the default) or landscape.
  orientation as "portrait" or "landscape" or Null

  // The page margin: the browser's normal one, narrow, or none.
  margin as "normal" or "narrow" or "none" or Null
}

// A row of a listbox, by its index.
class ListboxRowSample(of T as Listbox) {
  // The row's index, from 0.
  index as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A press outside an open listbox, where it would dismiss it.
class ListboxDismissRequest(of T as Listbox) {
  // Where, across the screen.
  x as Num

  // Where, down the screen.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Keeps the listbox open: the press does not dismiss it.
  preventDefault()
}

// A row of a quick-open palette was picked.
class QuickOpenPick(of T as QuickOpen) {
  // The row's id.
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FieldGroup's Submit event carries.
class FieldGroupSubmitEvent(of T as FieldGroup) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Slider's Input event carries.
class SliderInputEvent(of T as Slider) {
  // The user moved the thumb: the new value.
  value as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's Link event carries.
class WidgetLinkEvent(of T as Widget) {
  // Handle a click on a link in this widget's content. Without a handler a
  // styled-text link opens through the desktop's URL handler.
  href as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's Focus event carries.
class WidgetFocusEvent(of T as Widget) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's Blur event carries.
class WidgetBlurEvent(of T as Widget) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's FocusChange event carries.
class WidgetFocusChangeEvent(of T as Widget) {
  // Focus entering (true) or leaving (false) this widget or a descendant.
  focused as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's HoverChange event carries.
class WidgetHoverChangeEvent(of T as Widget) {
  // Report entry and exit without exposing the renderer's native event.
  hovered as Bool

  // Report entry and exit without exposing the renderer's native event.
  sample as HoverSample

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's Wheel event carries.
class WidgetWheelEvent(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // How far the wheel scrolled sideways.
  deltaX as Num

  // How far the wheel scrolled up or down.
  deltaY as Num

  // The length's unit ("px", "em", "percent"…) or keyword ("auto", "fill").
  unit as "pixel" or "line" or "page"

  // Where the pointer was, in pixels from the left of the window.
  clientX as Num

  // Where the pointer was, in pixels from the top of the window.
  clientY as Num

  // The widget's rectangle when it happened.
  bounds as Rect

  // The modifier keys held.
  modifiers as EventModifiers

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's Resize event carries.
class WidgetResizeEvent(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // The width, in pixels.
  width as Num

  // The height, in pixels.
  height as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Overlay's Dismiss event carries.
class OverlayDismissEvent(of T as Overlay) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Canvas's PointerLockChange event carries.
class CanvasPointerLockChangeEvent(of T as Canvas) {
  // The canvas captured the pointer, or gave it back.
  locked as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CheckControl's Change event carries.
class CheckControlChangeEvent(of T as CheckControl) {
  // The user turned it on or off.
  checked as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TextControl's Value event carries.
class TextControlValueEvent(of T as TextControl) {
  // The text changed (as the user types): the new text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TextControl's Input event carries.
class TextControlInputEvent(of T as TextControl) {
  // The user typed or deleted something: the new text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TextControl's Enter event carries.
class TextControlEnterEvent(of T as TextControl) {
  // The user pressed Enter: the text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TextControl's Escape event carries.
class TextControlEscapeEvent(of T as TextControl) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TextControl's Commit event carries.
class TextControlCommitEvent(of T as TextControl) {
  // Commit a native editing gesture (`change`), distinct from live input.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TextControl's BlurValue event carries.
class TextControlBlurValueEvent(of T as TextControl) {
  // The field lost the focus: its text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Image's Load event carries.
class ImageLoadEvent(of T as Image) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Image's Error event carries.
class ImageErrorEvent(of T as Image) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a PictureBox's Paint event carries.
class PictureBoxPaintEvent(of T as PictureBox) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a LcdDevice's Action event carries.
class LcdDeviceActionEvent(of T as LcdDevice) {
  // A button was pressed: "A", "B" or "C".
  action as "A" or "B" or "C"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ColorPicker's Open event carries.
class ColorPickerOpenEvent(of T as ColorPicker) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a SearchField's Input event carries.
class SearchFieldInputEvent(of T as SearchField) {
  // The user typed, deleted or cleared: the new text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a SearchField's Enter event carries.
class SearchFieldEnterEvent(of T as SearchField) {
  // The user pressed Enter: the text.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a SearchField's Escape event carries.
class SearchFieldEscapeEvent(of T as SearchField) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TabbedPane's Change event carries.
class TabbedPaneChangeEvent(of T as TabbedPane) {
  // Runs when the user selects another tab, with its value.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Window's CloseRequest event carries.
class WindowCloseRequestEvent(of T as Window) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Menu's Open event carries.
class MenuOpenEvent(of T as Menu) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Menu's Click event carries.
class MenuClickEvent(of T as Menu) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Listbox's Dismiss event carries.
class ListboxDismissEvent(of T as Listbox) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Popover's Dismiss event carries.
class PopoverDismissEvent(of T as Popover) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
