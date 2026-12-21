// import "gui/toolkit" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record AnchoredPlacement {
  x as Num
  y as Num
  width as Num
  height as Num
  frameWidth as Num
  frameHeight as Num
  horizontal as "start" or "center" or "end"
  vertical as "start" or "center" or "end"
}

record CommandPaletteOpenOptions {
  query as String or Null
  anchor as "title" or "center" or Null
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

record GradientStop {
  color as Color
  position as Num or Null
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
  mobileBehavior as "drawer" or "drill" or "stack" or "none" or Null
  compactBelowPx as Num or Null
  secondaryLabel as String or Null
  backLabel as String or Null
}

record MotionFrame {
  opacity as Num or Null
  scale as Num or Null
  translateX as Length or Null
  translateY as Length or Null
}

record MotionKeyframe {
  offset as Num
  translateX as Num or Null
  translateY as Num or Null
  scaleX as Num or Null
  scaleY as Num or Null
  rotateDegrees as Num or Null
  opacity as Num or Null
  saturation as Num or Null
}

record MotionSequence {
  durationMs as Num
  easing as "linear" or "ease" or "ease-in" or "ease-out" or "ease-in-out"
  translationSpace as "parent" or "local" or Null
  frames as List(of MotionKeyframe)
}

record NumericRange {
  min as Num
  max as Num
  step as Num or Null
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

record ReorderableOptions {
  axis as "x" or "y" or Null
  mime as String or Null
}

record RepeatingGradientStop {
  color as Color
  position as Length or Null
}

record SearchFieldOptions {
  placeholder as String or Null
  magnifier as Bool or Null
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
  mobileBehavior as "drawer" or "drill" or "stack" or "none" or Null
  compactBelowPx as Num or Null
  secondaryLabel as String or Null
  backLabel as String or Null
}

record TabOption {
  value as String
  label as String
  icon as String or Null
  iconOnly as Bool or Null
  end as Bool or Null
  trailing as WidgetNode or Null
}

record TabsOptions {
  variant as "connected" or "connected-bottom" or "strip" or "subtle" or Null
  subtle as Bool or Null
}

record WindowContentSizeLimits {
  minWidth as Num
  minHeight as Num
  maxWidth as Num
  maxHeight as Num
}

record WindowFrameAppearance {
  clientDecorated as Bool or Null
  independentStack as Bool or Null
  detached as Bool or Null
  group as String or Null
  groupLead as Bool or Null
  independentClose as Bool or Null
  mobileClusterSeparator as "subtle" or "strong" or Null
  icon as String or Null
  iconImage as String or Null
  taskLabel as String or Null
  contentSizeLimits as WindowContentSizeLimits or Null
}

record WindowFrameOptions {
  name as String
  label as String or Null
  labelSuffix as String or Null
  group as String or Null
  groupLead as Bool or Null
  mobileGroupStack as Bool or Null
  independentClose as Bool or Null
  mobileClusterSeparator as "subtle" or "strong" or Null
  minId as String or Null
  dockTo as String or Null
  dockSide as "left" or "right" or "top" or "bottom" or Null
  dockAlign as "start" or "center" or "end" or Null
  dockFitHeight as String or Bool or Null
  dockFitWidth as Bool or Null
  dialog as "alert" or "resizable" or "floating" or Null
  sheet as Bool or Null
  noResize as Bool or Null
  resizeY as Bool or Null
  noClose as Bool or Null
  noMinimize as Bool or Null
  noMaximize as Bool or Null
  noCollapse as Bool or Null
  noTitlebar as Bool or Null
  dragAnywhere as Bool or Null
  noActivate as Bool or Null
  noTaskButton as Bool or Null
  utility as Bool or Null
  compact as Bool or Null
  sticky as Bool or Null
  alwaysOnTop as Bool or Null
  minWidth as "content" or Num or Null
  minHeight as "content" or Num or Null
  aspectBody as String or Null
  document as Bool or Null
  documentIcon as String or Null
  paper as Bool or Null
  mobile as Bool or Null
  minimized as Bool or Null
  width as Num or Null
  height as Num or Null
  left as Num or Null
  top as Num or Null
}

record WindowGeometry {
  left as Num or Null
  top as Num or Null
  width as Num or Null
  height as Num or Null
  zIndex as Num or Null
}

record WindowOptions {
  frame as WindowFrameOptions
  document as Document or Null
}

record WindowToolbarOptions {
  id as String
  labels as "icons" or "icons-and-text" or Null
}

// The toolkit's widgets: build a window's content from the same fluent
// classes a TypeScript app uses.
class Toolkit {
  // Opens a popover on the desktop's floating layer.
  static openPopover(options as PopoverOptions) as Popover

  // Whether the user asked for less motion: animate nothing that only
  // decorates. (It reads the selected host's preference; GUI code never
  // selects a browser adapter.)
  static prefersReducedMotion() as Bool

  // The most recently committed custom colours, newest first, as the colour
  // pickers of this UI environment keep them. Theme colours are never recents
  // — the Theme row already offers every one.
  static recentColors() as List(of Color)

  // The hex a colour paints right now, in the environment's current accent
  // and mode. For formats that cannot carry a token or a pair — an exported
  // image, an HTML file for another program. Never store the result in place
  // of the `Color`: it is frozen, and stops following the theme. A hex has no
  // alpha, so the colour's opacity is dropped.
  static resolveColorHex(color as Color) as String

  // A slash path's crumbs: the root, then each part down to the last.
  static slashCrumbs(path as String) as List(of AddressCrumb)

  // A slash path's crumbs: the root, then each part down to the last.
  static slashCrumbs(path as String, rootLabel as String) as List(of AddressCrumb)

  // Opens a listbox on the desktop's floating layer, above its anchor by
  // default, at most 60% of the screen tall.
  static openListbox(options as ListboxOptions) as Listbox

  // Opens a quick-open palette on the desktop's floating layer.
  static openQuickOpen(options as QuickOpenOptions) as QuickOpen

  // Combine two semantic lengths with addition or subtraction. Both renderers
  // resolve the expression against the same containing geometry.
  static calculatedLength(left as Length, operator as "add" or "subtract", right as Length) as Length

  // Read a host safe-area inset as a semantic length.
  static environmentLength(name as "safe-area-inset-top" or "safe-area-inset-right" or "safe-area-inset-bottom" or "safe-area-inset-left") as Length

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

// The base of every widget: its text, children, layout, colours and input
// events.
class Widget is WidgetNode {
  // The widget's text: a string, or styled runs (`.text(["Saved ",
  // run("report.txt").bold()])`, sdk/gui/styled-text.ts). Paragraph settings
  // — alignment, line spacing, wrapping — stay on the widget.
  text as String

  // The widget's text: a string, or styled runs (`.text(["Saved ",
  // run("report.txt").bold()])`, sdk/gui/styled-text.ts). Paragraph settings
  // — alignment, line spacing, wrapping — stay on the widget.
  text=(value as String or Run or List(of String or Run) or Signal(of String or Run or List(of String or Run)) or Computed(of String or Run or List(of String or Run)) or (Fn() as String or Run or List(of String or Run)))

  // Sets the text shown when the pointer rests on the widget.
  tooltip as String

  // Sets the text shown when the pointer rests on the widget.
  tooltip=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Gives the widget an id the desktop's own scripts and tests can find it
  // by.
  controlId as String

  // Gives the widget an id the desktop's own scripts and tests can find it
  // by.
  controlId=(value as String)

  // Marks the widget as taking the keyboard for itself (a game, a terminal):
  // window shortcuts stand down while it has focus.
  capturesInput as Bool or Null

  // Marks the widget as taking the keyboard for itself (a game, a terminal):
  // window shortcuts stand down while it has focus.
  capturesInput=(value as Bool)

  // Declare who executes an unmodified Tab / Shift+Tab press while this
  // control holds focus.
  tabKey as "traverse" or "input" or Null

  // Declare who executes an unmodified Tab / Shift+Tab press while this
  // control holds focus.
  tabKey=(value as "traverse" or "input" or Null)

  // Sets whether a pointer press moves the keyboard focus to the widget
  // (true, the default for a control). With false the press still activates
  // it but the focus stays where it was, as a Mac's buttons take the focus
  // only from the keyboard: a toolbar button acting on the focused editor, a
  // calculator's keys, an on-screen keyboard. Tab still reaches it.
  focusOnPress as Bool

  // Sets whether a pointer press moves the keyboard focus to the widget
  // (true, the default for a control). With false the press still activates
  // it but the focus stays where it was, as a Mac's buttons take the focus
  // only from the keyboard: a toolbar button acting on the focused editor, a
  // calculator's keys, an on-screen keyboard. Tab still reaches it.
  focusOnPress=(value as Bool)

  // Sets the standard editing commands (Undo, Redo, Cut, Copy, Paste, Select
  // All) this widget performs now. Every app window has those commands: each
  // goes to the focused widget, or the nearest widget around it, that
  // declares it, and runs its `onEditCommand` handlers; with none it is
  // greyed out. Text fields and editors declare their own. Declaring them
  // only routes the commands; it does not make the widget focusable. A leaf
  // surface with no native focus (a drawing) also calls `takeFocusOnPress`.
  editOperations as List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")

  // Sets the standard editing commands (Undo, Redo, Cut, Copy, Paste, Select
  // All) this widget performs now. Every app window has those commands: each
  // goes to the focused widget, or the nearest widget around it, that
  // declares it, and runs its `onEditCommand` handlers; with none it is
  // greyed out. Text fields and editors declare their own. Declaring them
  // only routes the commands; it does not make the widget focusable. A leaf
  // surface with no native focus (a drawing) also calls `takeFocusOnPress`.
  editOperations=(value as List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all") or Signal(of List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")) or Computed(of List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")) or (Fn() as List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")))

  // Sets the name a screen reader says for the widget, whatever its own text
  // or title (empty: back to the name the widget works out for itself).
  ariaLabel as String

  // Sets the name a screen reader says for the widget, whatever its own text
  // or title (empty: back to the name the widget works out for itself).
  ariaLabel=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // What the widget is to a screen reader ("list", "link", "grid",
  // "checkbox"…) when its kind does not already say: a Box laid out as a
  // list.
  role as "tooltip" or "button" or "checkbox" or "dialog" or "heading" or "group" or "grid" or "gridcell" or "table" or "rowgroup" or "cell" or "columnheader" or "list" or "listbox" or "listitem" or "link" or "menu" or "menuitem" or "navigation" or "option" or "progressbar" or "radio" or "radiogroup" or "row" or "search" or "separator" or "slider" or "status" or "tab" or "tablist" or "tabpanel" or "toolbar" or "textbox" or "tree" or "treeitem" or Null

  // What the widget is to a screen reader ("list", "link", "grid",
  // "checkbox"…) when its kind does not already say: a Box laid out as a
  // list.
  role=(value as "tooltip" or "button" or "checkbox" or "dialog" or "heading" or "group" or "grid" or "gridcell" or "table" or "rowgroup" or "cell" or "columnheader" or "list" or "listbox" or "listitem" or "link" or "menu" or "menuitem" or "navigation" or "option" or "progressbar" or "radio" or "radiogroup" or "row" or "search" or "separator" or "slider" or "status" or "tab" or "tablist" or "tabpanel" or "toolbar" or "textbox" or "tree" or "treeitem" or Null)

  // Hides the widget from screen readers (it still shows).
  ariaHidden as Bool or Null

  // Hides the widget from screen readers (it still shows).
  ariaHidden=(value as Bool)

  // Tells screen readers the widget is checked (a toggle drawn by hand).
  checkedState as Bool or Null

  // Tells screen readers the widget is checked (a toggle drawn by hand).
  checkedState=(value as Bool or Null or Signal(of Bool or Null) or Computed(of Bool or Null) or (Fn() as Bool or Null))

  // In a `textFlow()` container: sit against this side, out of the flow, with
  // the text after it wrapping beside it; null puts it back in the flow.
  floatSide as "left" or "right" or Null

  // In a `textFlow()` container: sit against this side, out of the flow, with
  // the text after it wrapping beside it; null puts it back in the flow.
  floatSide=(value as "left" or "right" or Null)

  // In a `textFlow()` container: start below the earlier floats on these
  // sides; null clears nothing. A float that clears its own side stacks under
  // the float before it instead of beside it.
  clearFloats as "left" or "right" or "both" or Null

  // In a `textFlow()` container: start below the earlier floats on these
  // sides; null clears nothing. A float that clears its own side stacks under
  // the float before it instead of beside it.
  clearFloats=(value as "left" or "right" or "both" or Null)

  // Sets how the children line up across the row or column: "start",
  // "center", "end", "stretch" or "baseline".
  items as "start" or "center" or "end" or "stretch" or "baseline"

  // Sets how the children line up across the row or column: "start",
  // "center", "end", "stretch" or "baseline".
  items=(value as "start" or "center" or "end" or "stretch" or "baseline")

  // Sets how this widget lines up across its parent's row or column,
  // overriding the parent's `items`.
  alignSelf as "auto" or "start" or "center" or "end" or "stretch" or "baseline" or Null

  // Sets how this widget lines up across its parent's row or column,
  // overriding the parent's `items`.
  alignSelf=(value as "auto" or "start" or "center" or "end" or "stretch" or "baseline" or Null)

  // Sets how the children share the space along the row or column: "start",
  // "center", "end", "between" or "around".
  justify as "start" or "center" or "end" or "between" or "around"

  // Sets how the children share the space along the row or column: "start",
  // "center", "end", "between" or "around".
  justify=(value as "start" or "center" or "end" or "between" or "around")

  // How wrapped rows (or grid tracks) share the cross-axis space: "start",
  // "center", "end", "stretch", "between" or "around".
  alignContent as "start" or "center" or "end" or "stretch" or "between" or "around" or Null

  // How wrapped rows (or grid tracks) share the cross-axis space: "start",
  // "center", "end", "stretch", "between" or "around".
  alignContent=(value as "start" or "center" or "end" or "stretch" or "between" or "around" or Null)

  // How wide this widget is, Figma-style: `Sizing.fixed(120)`, `"hug"` (its
  // content's width) or `"fill"` (its container's space — a share of the free
  // space along a row, stretched across a column, between its left/right
  // offsets when positioned). The value is resolved against the container
  // again whenever either changes (sdk/gui/sizing.ts).
  widthSizing as AxisSizing or Null

  // How wide this widget is, Figma-style: `Sizing.fixed(120)`, `"hug"` (its
  // content's width) or `"fill"` (its container's space — a share of the free
  // space along a row, stretched across a column, between its left/right
  // offsets when positioned). The value is resolved against the container
  // again whenever either changes (sdk/gui/sizing.ts).
  widthSizing=(value as "fill" or "hug" or AxisSizing or Signal(of "fill" or "hug" or AxisSizing) or Computed(of "fill" or "hug" or AxisSizing) or (Fn() as "fill" or "hug" or AxisSizing))

  // How tall this widget is — see `widthSizing`.
  heightSizing as AxisSizing or Null

  // How tall this widget is — see `widthSizing`.
  heightSizing=(value as "fill" or "hug" or AxisSizing or Signal(of "fill" or "hug" or AxisSizing) or Computed(of "fill" or "hug" or AxisSizing) or (Fn() as "fill" or "hug" or AxisSizing))

  // Lets the widget shrink when its row or column is too small (0: never).
  shrink as Num or Null

  // Lets the widget shrink when its row or column is too small (0: never).
  shrink=(value as Num)

  // What happens to content that does not fit, both ways: "visible",
  // "hidden", "auto" (scrolls when needed) or "scroll".
  overflow as "visible" or "hidden" or "auto" or "scroll" or Null

  // What happens to content that does not fit, both ways: "visible",
  // "hidden", "auto" (scrolls when needed) or "scroll".
  overflow=(value as "visible" or "hidden" or "auto" or "scroll" or Null)

  // What happens to content taller than the widget: "visible", "hidden",
  // "auto" or "scroll".
  overflowY as "visible" or "hidden" or "auto" or "scroll" or Null

  // What happens to content taller than the widget: "visible", "hidden",
  // "auto" or "scroll".
  overflowY=(value as "visible" or "hidden" or "auto" or "scroll" or Null)

  // Puts all four edges this far in from the frame a placed widget uses (0:
  // fills it).
  inset as Num or Null

  // Puts all four edges this far in from the frame a placed widget uses (0:
  // fills it).
  inset=(value as Num)

  // Sets the top offset (which places a positioned widget): pixels, or a
  // Length.
  top as Num

  // Sets the top offset (which places a positioned widget): pixels, or a
  // Length.
  top=(value as String or Num or Length)

  // How far a placed widget's right edge is from its frame's.
  right as Length or Null

  // How far a placed widget's right edge is from its frame's.
  right=(value as String or Num or Length or Null)

  // How far a placed widget's bottom edge is from its frame's.
  bottom as Length or Null

  // How far a placed widget's bottom edge is from its frame's.
  bottom=(value as String or Num or Length or Null)

  // Sets the left offset (which places a positioned widget): pixels, or a
  // Length.
  left as Num

  // Sets the left offset (which places a positioned widget): pixels, or a
  // Length.
  left=(value as String or Num or Length)

  // Sets the width: a number of pixels, or a Length.
  w as Length or Null

  // Sets the width: a number of pixels, or a Length.
  w=(value as String or Num or Length or Null or Signal(of String or Num or Length or Null) or Computed(of String or Num or Length or Null) or (Fn() as String or Num or Length or Null))

  // Sets the height: a number of pixels, or a Length.
  h as Length or Null

  // Sets the height: a number of pixels, or a Length.
  h=(value as String or Num or Length or Null)

  // Makes the width Fixed at this many pixels (keeping its min and max).
  width as Num

  // Makes the width Fixed at this many pixels (keeping its min and max).
  width=(value as Num)

  // Makes the height Fixed at this many pixels (keeping its min and max).
  height as Num

  // Makes the height Fixed at this many pixels (keeping its min and max).
  height=(value as Num)

  // Sets the smallest width the widget may have.
  minW as Length or Null

  // Sets the smallest width the widget may have.
  minW=(value as String or Num or Length or Null)

  // Sets the smallest height the widget may have.
  minH as Length or Null

  // Sets the smallest height the widget may have.
  minH=(value as String or Num or Length or Null)

  // Sets the largest width the widget may have.
  maxW as Length or Null

  // Sets the largest width the widget may have.
  maxW=(value as String or Num or Length or Null)

  // Sets the largest height the widget may have.
  maxH as Length or Null

  // Sets the largest height the widget may have.
  maxH=(value as String or Num or Length or Null)

  // Sets the space between the children, in pixels.
  gap as Num

  // Sets the space between the children, in pixels.
  gap=(value as Num)

  // Sets the space inside the widget's edges: a number for every side, or
  // Insets for each side on its own.
  padding as Insets

  // Sets the space inside the widget's edges: a number for every side, or
  // Insets for each side on its own.
  padding=(value as Num or Insets or Signal(of Num or Insets) or Computed(of Num or Insets) or (Fn() as Num or Insets))

  // Sets the padding on the left and right, in pixels.
  padX as Num

  // Sets the padding on the left and right, in pixels.
  padX=(value as Num)

  // Sets the padding on the top and bottom, in pixels.
  padY as Num

  // Sets the padding on the top and bottom, in pixels.
  padY=(value as Num)

  // The padding above the content, in pixels.
  padT as Num or Null

  // The padding above the content, in pixels.
  padT=(value as Num or Null)

  // The padding above the content plus the screen's top safe area (a phone's
  // notch).
  padTSafeArea as Num or Null

  // The padding above the content plus the screen's top safe area (a phone's
  // notch).
  padTSafeArea=(value as Num)

  // The padding below the content, in pixels.
  padB as Num or Null

  // The padding below the content, in pixels.
  padB=(value as Num or Null)

  // The padding below the content plus the screen's bottom safe area.
  padBSafeArea as Num or Null

  // The padding below the content plus the screen's bottom safe area.
  padBSafeArea=(value as Num or Null)

  // The padding left of the content, in pixels.
  padL as Num or Null

  // The padding left of the content, in pixels.
  padL=(value as Num or Null)

  // The padding right of the content, in pixels.
  padR as Num or Null

  // The padding right of the content, in pixels.
  padR=(value as Num or Null)

  // Sets the space outside the widget's edges: a number for every side,
  // Insets for each side on its own, or null for none.
  margin as Insets

  // Sets the space outside the widget's edges: a number for every side,
  // Insets for each side on its own, or null for none.
  margin=(value as Num or Insets or Null)

  // Sets the margin on the left and right, in pixels.
  marginX as Num or Null

  // Sets the margin on the left and right, in pixels.
  marginX=(value as Num or Null)

  // Sets the margin on the top and bottom, in pixels.
  marginY as Num or Null

  // Sets the margin on the top and bottom, in pixels.
  marginY=(value as Num or Null)

  // The margin above the widget, in pixels.
  mT as Num or Null

  // The margin above the widget, in pixels.
  mT=(value as Num or Null)

  // The margin right of the widget (pixels, or a length).
  mR as Length or Null

  // The margin right of the widget (pixels, or a length).
  mR=(value as String or Num or Length or Null)

  // The margin left of the widget (pixels, or a length).
  mL as Length or Null

  // The margin left of the widget (pixels, or a length).
  mL=(value as String or Num or Length or Null)

  // The margin below the widget, in pixels.
  mB as Num or Null

  // The margin below the widget, in pixels.
  mB=(value as Num or Null)

  // How many grid columns the widget spans.
  colSpan as Num or Null

  // How many grid columns the widget spans.
  colSpan=(value as Num or Null)

  // When this widget is printed as part of a larger subtree, start it on a
  // new page. Fragmentation only — nothing changes on screen.
  pageBreakBefore as Bool or Null

  // When this widget is printed as part of a larger subtree, start it on a
  // new page. Fragmentation only — nothing changes on screen.
  pageBreakBefore=(value as Bool)

  // Lets the user drag the widget's corner to resize it: "none",
  // "horizontal", "vertical" or "both".
  resize as "both" or "horizontal" or "vertical" or "none" or Null

  // Lets the user drag the widget's corner to resize it: "none",
  // "horizontal", "vertical" or "both".
  resize=(value as "both" or "horizontal" or "vertical" or "none" or Null)

  // Keeps the widget's width divided by its height at this ratio.
  aspectRatio as Num or Null

  // Keeps the widget's width divided by its height at this ratio.
  aspectRatio=(value as Num or Null)

  // The widget's stacking order among its siblings (higher draws on top).
  z as Num or Null

  // The widget's stacking order among its siblings (higher draws on top).
  z=(value as Num or Null)

  // Keeps the widget stuck this far from the top of its scrolling container
  // as it scrolls.
  sticky as Num or Null

  // Keeps the widget stuck this far from the top of its scrolling container
  // as it scrolls.
  sticky=(value as Num)

  // Where this inline box sits on its line, or a table cell's content in its
  // row (an em number shifts a baseline-tuned glyph). To place a box's own
  // text between its top and bottom, use `verticalAlignment`.
  lineAlign as "top" or "middle" or "bottom" or Num or Null

  // Where this inline box sits on its line, or a table cell's content in its
  // row (an em number shifts a baseline-tuned glyph). To place a box's own
  // text between its top and bottom, use `verticalAlignment`.
  lineAlign=(value as "top" or "middle" or "bottom" or Num or Null)

  // Where this box's content — its text and inline pieces — sits between its
  // top and bottom edges; `textAlign` is the horizontal half. A row/column
  // box places its children with `items`/`justify` instead.
  verticalAlignment as "top" or "middle" or "bottom"

  // Where this box's content — its text and inline pieces — sits between its
  // top and bottom edges; `textAlign` is the horizontal half. A row/column
  // box places its children with `items`/`justify` instead.
  verticalAlignment=(value as "top" or "middle" or "bottom")

  // Rounds the widget's corners, by a radius in pixels.
  rounded as Num

  // Rounds the widget's corners, by a radius in pixels.
  rounded=(value as Num)

  // Whether the children wrap onto more rows ("wrap") or stay on one
  // ("nowrap").
  flexWrap as "wrap" or "nowrap" or Null

  // Whether the children wrap onto more rows ("wrap") or stay on one
  // ("nowrap").
  flexWrap=(value as "wrap" or "nowrap" or Null)

  // Several shadows of the box at once, the first on top.
  shadows as List(of BoxShadow) or Null

  // Several shadows of the box at once, the first on top.
  shadows=(value as List(of BoxShadow) or Null or Signal(of List(of BoxShadow) or Null) or Computed(of List(of BoxShadow) or Null) or (Fn() as List(of BoxShadow) or Null))

  // Rotates the widget as it is drawn, in degrees clockwise.
  rotate as Num or Null

  // Rotates the widget as it is drawn, in degrees clockwise.
  rotate=(value as Num or Null)

  // Turns the widget about its vertical axis, in degrees (a card flip).
  rotateY as Num or Null

  // Turns the widget about its vertical axis, in degrees (a card flip).
  rotateY=(value as Num or Null)

  // Pulses the background between its `pulseColors` (on), or stops (off).
  backgroundPulse as Bool

  // Pulses the background between its `pulseColors` (on), or stops (off).
  backgroundPulse=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Sets how opaque the widget is, from 0 (invisible) to 1.
  opacity as Num

  // Sets how opaque the widget is, from 0 (invisible) to 1.
  opacity=(value as Num or Signal(of Num) or Computed(of Num) or (Fn() as Num))

  // Paint this subtree as the desktop would in light or dark mode — theme
  // colours and light/dark pairs resolve for that mode, in the user's current
  // accent — whatever mode the desktop is in; null follows the desktop. For
  // previews (Wrench's designer), not for app chrome.
  colorScheme as "light" or "dark" or Null

  // Paint this subtree as the desktop would in light or dark mode — theme
  // colours and light/dark pairs resolve for that mode, in the user's current
  // accent — whatever mode the desktop is in; null follows the desktop. For
  // previews (Wrench's designer), not for app chrome.
  colorScheme=(value as "light" or "dark" or Null or Signal(of "light" or "dark" or Null) or Computed(of "light" or "dark" or Null) or (Fn() as "light" or "dark" or Null))

  // Hides the widget ("hidden") while keeping its space, or shows it
  // ("visible").
  visibility as "visible" or "hidden" or Null

  // Hides the widget ("hidden") while keeping its space, or shows it
  // ("visible").
  visibility=(value as "visible" or "hidden" or Null)

  // Brightens (above 1) or darkens (below 1) how the widget is drawn.
  brightness as Num or Null

  // Brightens (above 1) or darkens (below 1) how the widget is drawn.
  brightness=(value as Num or Null or Signal(of Num or Null) or Computed(of Num or Null) or (Fn() as Num or Null))

  // Blurs what shows through behind the widget, by this many pixels (frosted
  // glass).
  backdropBlur as Num or Null

  // Blurs what shows through behind the widget, by this many pixels (frosted
  // glass).
  backdropBlur=(value as Num or Null)

  // Sets the text size: pixels, a Length, or "inherit".
  size as Length or Null

  // Sets the text size: pixels, a Length, or "inherit".
  size=(value as "inherit" or Num or Length or Null)

  // Sets the text weight: "normal", "medium", "bold" or a number (100 to
  // 900).
  weight as "normal" or "bold" or "medium" or Num or Null

  // Sets the text weight: "normal", "medium", "bold" or a number (100 to
  // 900).
  weight=(value as "normal" or "bold" or "medium" or Num or Null or Signal(of "normal" or "bold" or "medium" or Num or Null) or Computed(of "normal" or "bold" or "medium" or Num or Null) or (Fn() as "normal" or "bold" or "medium" or Num or Null))

  // Sets the font: a `Font` value (face, size, bold, italic, underline), or a
  // CSS-style family name for the chrome faces.
  font as Font

  // Sets the font: a `Font` value (face, size, bold, italic, underline), or a
  // CSS-style family name for the chrome faces.
  font=(value as String or Font or Signal(of String or Font) or Computed(of String or Font) or (Fn() as String or Font))

  // Sets how the text lines up: "left", "center", "right" or "justify".
  textAlign as "left" or "center" or "right" or "justify"

  // Sets how the text lines up: "left", "center", "right" or "justify".
  textAlign=(value as "left" or "center" or "right" or "justify")

  // Extra space between letters, in multiples of the text size ("inherit":
  // the parent's).
  letterSpacing as String or Num or Null

  // Extra space between letters, in multiples of the text size ("inherit":
  // the parent's).
  letterSpacing=(value as "inherit" or Num or Null)

  // Ends text that does not fit with an ellipsis (…) instead of wrapping it
  // (false: wraps again).
  ellipsis as Bool

  // Ends text that does not fit with an ellipsis (…) instead of wrapping it
  // (false: wraps again).
  ellipsis=(value as Bool)

  // Marks the widget selected (a list's picked row, a tab): it takes its
  // selectedStyle.
  selected as Bool

  // Marks the widget selected (a list's picked row, a tab): it takes its
  // selectedStyle.
  selected=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Marks the widget pressed in (a toggle that is on): it takes its
  // selectedStyle.
  pressed as Bool

  // Marks the widget pressed in (a toggle that is on): it takes its
  // selectedStyle.
  pressed=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // The height of a line of text: a multiple of the text size (0 is
  // "normal"), a length, or a CSS value.
  lineHeight as Num

  // The height of a line of text: a multiple of the text size (0 is
  // "normal"), a length, or a CSS value.
  lineHeight=(value as String or Num or Length)

  // Keeps the widget's text on one line. A widget that keeps its spaces and
  // line breaks (pre-wrap) keeps them without wrapping (pre). Given false,
  // the text wraps again, with the whitespace mode it had before.
  nowrap as Bool

  // Keeps the widget's text on one line. A widget that keeps its spaces and
  // line breaks (pre-wrap) keeps them without wrapping (pre). Given false,
  // the text wraps again, with the whitespace mode it had before.
  nowrap=(value as Bool)

  // How long words break at the edge: "normal", "break-all" or "break-word".
  wordBreak as "normal" or "break-all" or "break-word" or Null

  // How long words break at the edge: "normal", "break-all" or "break-word".
  wordBreak=(value as "normal" or "break-all" or "break-word" or Null)

  // Slants the text (on), or sets it upright.
  italic as Bool or Null

  // Slants the text (on), or sets it upright.
  italic=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // The pointer's look over the widget (null: its parent's).
  cursor as "default" or "pointer" or "text" or "grab" or "grabbing" or "move" or "cell" or "copy" or "crosshair" or "not-allowed" or "none" or "zoom-in" or "zoom-out" or "col-resize" or "row-resize" or "ew-resize" or "ns-resize" or "nesw-resize" or "nwse-resize" or Null

  // The pointer's look over the widget (null: its parent's).
  cursor=(value as "default" or "pointer" or "text" or "grab" or "grabbing" or "move" or "cell" or "copy" or "crosshair" or "not-allowed" or "none" or "zoom-in" or "zoom-out" or "col-resize" or "row-resize" or "ew-resize" or "ns-resize" or "nesw-resize" or "nwse-resize" or Null)

  // Whether the widget takes presses ("auto") or lets them through ("none").
  pointerEvents as "auto" or "none" or Null

  // Whether the widget takes presses ("auto") or lets them through ("none").
  pointerEvents=(value as "auto" or "none" or Null)

  // Makes a finger's drags on the widget its own (true), so the platform
  // neither scrolls nor zooms under it, or gives them back (false).
  ownsTouch as Bool or Null

  // Makes a finger's drags on the widget its own (true), so the platform
  // neither scrolls nor zooms under it, or gives them back (false).
  ownsTouch=(value as Bool)

  // Lets the user select and copy the widget's text (false: the text is not
  // selectable again).
  selectable as Bool

  // Lets the user select and copy the widget's text (false: the text is not
  // selectable again).
  selectable=(value as Bool)

  // How pictures scale: "auto" (smoothly), "pixelated" or "crisp-edges".
  imageRendering as "auto" or "pixelated" or "crisp-edges" or Null

  // How pictures scale: "auto" (smoothly), "pixelated" or "crisp-edges".
  imageRendering=(value as "auto" or "pixelated" or "crisp-edges" or Null)

  // How a picture fits its box: "contain", "cover", "fill", "none" or
  // "scale-down".
  objectFit as "contain" or "cover" or "fill" or "none" or "scale-down" or Null

  // How a picture fits its box: "contain", "cover", "fill", "none" or
  // "scale-down".
  objectFit=(value as "contain" or "cover" or "fill" or "none" or "scale-down" or Null)

  // Hints that the widget's transform will animate, so it is drawn on its own
  // layer.
  willChange as String or Null

  // Hints that the widget's transform will animate, so it is drawn on its own
  // layer.
  willChange=(value as "transform" or Null)

  // Shows the widget only where this image is opaque (null: no mask).
  mask as String or Null

  // Shows the widget only where this image is opaque (null: no mask).
  mask=(value as String or Null)

  // Whether the widget takes presses (on) or lets them through to what is
  // under it.
  pointerEnabled as Bool

  // Whether the widget takes presses (on) or lets them through to what is
  // under it.
  pointerEnabled=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Whether the widget hears presses outside it (`onOutsidePress`): a popup
  // that closes on them.
  outsidePress as Bool or Null

  // Whether the widget hears presses outside it (`onOutsidePress`): a popup
  // that closes on them.
  outsidePress=(value as Bool or Null or Signal(of Bool or Null) or Computed(of Bool or Null) or (Fn() as Bool or Null))

  // Hides the widget (or shows it again, given false). A hidden widget takes
  // no space.
  hidden as Bool

  // Hides the widget (or shows it again, given false). A hidden widget takes
  // no space.
  hidden=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Shows the widget (or, given false, hides it: a hidden widget takes no
  // space).
  visible as Bool

  // Shows the widget (or, given false, hides it: a hidden widget takes no
  // space).
  visible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Paints the widget's background a colour (null: its own default again). A
  // theme colour stays live: it follows dark mode and the accent.
  background as Color or Null

  // Paints the widget's background a colour (null: its own default again). A
  // theme colour stays live: it follows dark mode and the accent.
  background=(value as Color or Null or Signal(of Color or Null) or Computed(of Color or Null) or (Fn() as Color or Null))

  // Paints the widget's text a colour (null: its own default again).
  foreground as Color or Null

  // Paints the widget's text a colour (null: its own default again).
  foreground=(value as Color or Null or Signal(of Color or Null) or Computed(of Color or Null) or (Fn() as Color or Null))

  // Exclude this entire subtree from focus, interaction and accessibility,
  // without changing its appearance or descendants' own enabled state.
  inert as Bool or Null

  // Exclude this entire subtree from focus, interaction and accessibility,
  // without changing its appearance or descendants' own enabled state.
  inert=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Lets the user use the widget (or, given false, stops them): a disabled
  // control greys out, and a disabled widget and everything inside it take no
  // clicks, keys or focus.
  enabled as Bool

  // Lets the user use the widget (or, given false, stops them): a disabled
  // control greys out, and a disabled widget and everything inside it take no
  // clicks, keys or focus.
  enabled=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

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

  // Sets the widget's place in the Tab order; -1 takes it out.
  tabIndex as Num or Null

  // Sets the widget's place in the Tab order; -1 takes it out.
  tabIndex=(value as Num or Null)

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

  // Gives the widget an id the desktop's own scripts and tests can find it
  // by.
  controlId(value as String) as Widget

  // The id `controlId` gave the widget ("" for none).
  getControlId() as String

  // Marks the widget as taking the keyboard for itself (a game, a terminal):
  // window shortcuts stand down while it has focus.
  capturesInput() as Widget

  // Marks the widget as taking the keyboard for itself (a game, a terminal):
  // window shortcuts stand down while it has focus.
  capturesInput(value as Bool) as Widget

  // Whether the widget takes the keyboard for itself (`capturesInput`).
  isCapturesInput() as Bool or Null

  // Declare who executes an unmodified Tab / Shift+Tab press while this
  // control holds focus.
  tabKey() as Widget

  // Declare who executes an unmodified Tab / Shift+Tab press while this
  // control holds focus.
  tabKey(mode as "traverse" or "input") as Widget

  // Who executes an unmodified Tab while the widget has focus, or null where
  // it never said (Tab traverses).
  getTabKey() as "traverse" or "input" or Null

  // Declare this widget a sequential focus stop: Tab / Shift+Tab reach it in
  // document order like any form control. For capability widgets (code and
  // rich-text editors, terminals) whose focusable native peer lives inside
  // the renderer — the renderer forwards the focus there and reports it back,
  // so the widget, not its internals, is the stop.
  focusStop() as Widget

  // Sets whether a pointer press moves the keyboard focus to the widget
  // (true, the default for a control). With false the press still activates
  // it but the focus stays where it was, as a Mac's buttons take the focus
  // only from the keyboard: a toolbar button acting on the focused editor, a
  // calculator's keys, an on-screen keyboard. Tab still reaches it.
  focusOnPress(on as Bool) as Widget

  // Whether a pointer press moves the focus to the widget (`focusOnPress`).
  isFocusOnPress() as Bool

  // Makes the widget a focus stop that takes the focus when pressed (a
  // primary press on it or on anything inside it that has no focus of its
  // own). For a leaf editing surface drawn on a canvas, which nothing native
  // focuses: once it has the focus, the Edit commands it declares with
  // `editOperations` and its keys reach it. A container that only answers
  // Edit commands for what is focused inside it does not call this.
  takeFocusOnPress() as Widget

  // Sets the standard editing commands (Undo, Redo, Cut, Copy, Paste, Select
  // All) this widget performs now. Every app window has those commands: each
  // goes to the focused widget, or the nearest widget around it, that
  // declares it, and runs its `onEditCommand` handlers; with none it is
  // greyed out. Text fields and editors declare their own. Declaring them
  // only routes the commands; it does not make the widget focusable. A leaf
  // surface with no native focus (a drawing) also calls `takeFocusOnPress`.
  editOperations(operations as List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")) as Widget

  // The standard editing commands this widget performs now (a reactive read).
  getEditOperations() as List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")

  // Follows a signal with the standard editing commands this widget performs.
  bindEditOperations(signal as Signal(of List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")) or Computed(of List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all")) or (Fn() as List(of "undo" or "redo" or "cut" or "copy" or "paste" or "select-all"))) as Widget

  // Follows a signal with the widget's tooltip.
  bindTooltip(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Widget

  // Sets the name a screen reader says for the widget, whatever its own text
  // or title (empty: back to the name the widget works out for itself).
  ariaLabel(value as String) as Widget

  // The name a screen reader says for the widget: the one given, else its
  // own, or "" when it has none.
  getAriaLabel() as String

  // Follows a signal with the name a screen reader says for the widget.
  bindAriaLabel(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Widget

  // What the widget is to a screen reader ("list", "link", "grid",
  // "checkbox"…) when its kind does not already say: a Box laid out as a
  // list.
  role() as Widget

  // What the widget is to a screen reader ("list", "link", "grid",
  // "checkbox"…) when its kind does not already say: a Box laid out as a
  // list.
  role(role as "tooltip" or "button" or "checkbox" or "dialog" or "heading" or "group" or "grid" or "gridcell" or "table" or "rowgroup" or "cell" or "columnheader" or "list" or "listbox" or "listitem" or "link" or "menu" or "menuitem" or "navigation" or "option" or "progressbar" or "radio" or "radiogroup" or "row" or "search" or "separator" or "slider" or "status" or "tab" or "tablist" or "tabpanel" or "toolbar" or "textbox" or "tree" or "treeitem") as Widget

  // What the widget is to a screen reader, or null where its kind says.
  getRole() as "tooltip" or "button" or "checkbox" or "dialog" or "heading" or "group" or "grid" or "gridcell" or "table" or "rowgroup" or "cell" or "columnheader" or "list" or "listbox" or "listitem" or "link" or "menu" or "menuitem" or "navigation" or "option" or "progressbar" or "radio" or "radiogroup" or "row" or "search" or "separator" or "slider" or "status" or "tab" or "tablist" or "tabpanel" or "toolbar" or "textbox" or "tree" or "treeitem" or Null

  // Hides the widget from screen readers (it still shows).
  ariaHidden() as Widget

  // Hides the widget from screen readers (it still shows).
  ariaHidden(value as Bool) as Widget

  // Whether the widget is hidden from screen readers (`ariaHidden`).
  isAriaHidden() as Bool or Null

  // Secondary explainer text under a dialog's primary message.
  dialogNote() as Widget

  // Tells screen readers the widget is a toolbar.
  toolbarRegion() as Widget

  // Tells screen readers the widget is a search area.
  searchRegion() as Widget

  // Tells screen readers the widget is a status line whose changes they
  // announce.
  statusRegion() as Widget

  // Tells screen readers the widget is a dialog.
  dialogRegion() as Widget

  // Tells screen readers the widget groups radio buttons (one may be chosen).
  radioGroup() as Widget

  // Tells screen readers the widget is a radio button.
  radioControl() as Widget

  // Tells screen readers the widget is checked (a toggle drawn by hand).
  checkedState() as Widget

  // Tells screen readers the widget is checked (a toggle drawn by hand).
  checkedState(on as Bool) as Widget

  // Whether screen readers hear the widget as checked, or null where it is
  // not a toggle.
  isCheckedState() as Bool or Null

  // Follows a signal with whether screen readers hear the widget as checked.
  bindCheckedState(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Lays the widget's children out left to right, centred vertically.
  flexRow() as Widget

  // Lays the children out left to right, centred vertically, with the widget
  // itself flowing inline like text.
  inlineFlex() as Widget

  // Lays the widget's children out top to bottom.
  flexCol() as Widget

  // Lays the children out top to bottom as blocks (no flex).
  block() as Widget

  // Like `block`, but the widget flows inline like text.
  inlineBlock() as Widget

  // Lays the children out top to bottom as a document: a child given
  // `floatSide` sits against that side, the text of the children after it
  // wraps beside it and runs the full width below it, and any other child
  // beside it is narrowed to the room left. The box's height includes its
  // floats. Give each gap between children one margin (a renderer may not
  // collapse two).
  textFlow() as Widget

  // In a `textFlow()` container: sit against this side, out of the flow, with
  // the text after it wrapping beside it; null puts it back in the flow.
  floatSide() as Widget

  // In a `textFlow()` container: sit against this side, out of the flow, with
  // the text after it wrapping beside it; null puts it back in the flow.
  floatSide(side as "left" or "right") as Widget

  // The side the widget floats against in a `textFlow()` container, or null
  // in the flow.
  getFloatSide() as "left" or "right" or Null

  // In a `textFlow()` container: start below the earlier floats on these
  // sides; null clears nothing. A float that clears its own side stacks under
  // the float before it instead of beside it.
  clearFloats() as Widget

  // In a `textFlow()` container: start below the earlier floats on these
  // sides; null clears nothing. A float that clears its own side stacks under
  // the float before it instead of beside it.
  clearFloats(side as "left" or "right" or "both") as Widget

  // The sides whose earlier floats the widget starts below, or null for none.
  getClearFloats() as "left" or "right" or "both" or Null

  // Sets how the children line up across the row or column: "start",
  // "center", "end", "stretch" or "baseline".
  items(value as "start" or "center" or "end" or "stretch" or "baseline") as Widget

  // How the children line up across the row or column ("stretch" where none
  // was set).
  getItems() as "start" or "center" or "end" or "stretch" or "baseline"

  // Sets how this widget lines up across its parent's row or column,
  // overriding the parent's `items`.
  alignSelf() as Widget

  // Sets how this widget lines up across its parent's row or column,
  // overriding the parent's `items`.
  alignSelf(value as "auto" or "start" or "center" or "end" or "stretch" or "baseline") as Widget

  // How this widget lines up across its parent's row or column, or null where
  // the parent's `items` decides.
  getAlignSelf() as "auto" or "start" or "center" or "end" or "stretch" or "baseline" or Null

  // Sets how the children share the space along the row or column: "start",
  // "center", "end", "between" or "around".
  justify(value as "start" or "center" or "end" or "between" or "around") as Widget

  // How the children share the space along the row or column ("start" where
  // none was set).
  getJustify() as "start" or "center" or "end" or "between" or "around"

  // How wrapped rows (or grid tracks) share the cross-axis space: "start",
  // "center", "end", "stretch", "between" or "around".
  alignContent() as Widget

  // How wrapped rows (or grid tracks) share the cross-axis space: "start",
  // "center", "end", "stretch", "between" or "around".
  alignContent(value as "start" or "center" or "end" or "stretch" or "between" or "around") as Widget

  // How wrapped rows share the cross-axis space, or null where none was set.
  getAlignContent() as "start" or "center" or "end" or "stretch" or "between" or "around" or Null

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

  // How the width is decided (`widthSizing`, `width`), or null where it never
  // was.
  getWidthSizing() as AxisSizing or Null

  // How the height is decided (`heightSizing`, `height`), or null where it
  // never was.
  getHeightSizing() as AxisSizing or Null

  // Places a positioned widget in its frame and keeps it there as the frame
  // changes size: at `x`, `y`, `width` × `height` when the frame is
  // `frameWidth` × `frameHeight`, keeping its distance to the frame's left or
  // right edge (`horizontal`: "start" or "end") or its place relative to the
  // middle ("center"), and the same down. An axis whose sizing is Fill keeps
  // both distances: it stretches, never past its Fill min or max. The layout
  // does the following, in the same pass that resizes the frame; nothing
  // re-places the widget. Moving or resizing it later (`left`, `width`, …)
  // places it again from where it is, against the frame as it is then;
  // `right`, `bottom` or `inset` stop the anchoring.
  anchored(placement as AnchoredPlacement) as Widget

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

  // Grows into free space from its content's size (flex-basis auto), and may
  // shrink.
  growAuto() as Widget

  // Grows into free space from its content's size (flex-basis auto), and may
  // shrink.
  growAuto(value as Num) as Widget

  // Lets the widget shrink when its row or column is too small (0: never).
  shrink() as Widget

  // Lets the widget shrink when its row or column is too small (0: never).
  shrink(value as Num) as Widget

  // How much the widget shrinks when its row or column is too small, or null
  // where none was set.
  getShrink() as Num or Null

  // Keeps the widget at its own size: it neither grows nor shrinks.
  flexNone() as Widget

  // What happens to content that does not fit, both ways: "visible",
  // "hidden", "auto" (scrolls when needed) or "scroll".
  overflow() as Widget

  // What happens to content that does not fit, both ways: "visible",
  // "hidden", "auto" (scrolls when needed) or "scroll".
  overflow(value as "visible" or "hidden" or "auto" or "scroll") as Widget

  // What happens to content that does not fit (the vertical setting, where
  // the two differ), or null where none was set.
  getOverflow() as "visible" or "hidden" or "auto" or "scroll" or Null

  // What happens to content taller than the widget: "visible", "hidden",
  // "auto" or "scroll".
  overflowY() as Widget

  // What happens to content taller than the widget: "visible", "hidden",
  // "auto" or "scroll".
  overflowY(value as "visible" or "hidden" or "auto" or "scroll") as Widget

  // What happens to content taller than the widget, or null where none was
  // set.
  getOverflowY() as "visible" or "hidden" or "auto" or "scroll" or Null

  // CSS-compatible shorthand kept at the semantic API boundary for existing
  // fluent app code. The renderer still receives closed layout values.
  flex(value as String) as Widget

  // Positions the widget where it flows, and makes it the frame its
  // absolutely placed children use.
  relative() as Widget

  // Places the widget against the screen, out of the flow
  // (`left`/`top`/`right`/`bottom`).
  fixed() as Widget

  // Counts padding and border inside the widget's width and height.
  boxBorder() as Widget

  // Counts only the content in the widget's width and height (padding and
  // border add to it).
  boxContent() as Widget

  // Places the widget against its nearest positioned ancestor, out of the
  // flow (`left`/`top`/`right`/`bottom`).
  absolute() as Widget

  // Puts all four edges this far in from the frame a placed widget uses (0:
  // fills it).
  inset() as Widget

  // Puts all four edges this far in from the frame a placed widget uses (0:
  // fills it).
  inset(value as Num) as Widget

  // How far in the edges are from the frame (the top edge's, where they
  // differ), or null where none was set.
  getInset() as Num or Null

  // Sets the top offset (which places a positioned widget): pixels, or a
  // Length.
  top(value as String or Num or Length) as Widget

  // How far a placed widget's right edge is from its frame's.
  right() as Widget

  // How far a placed widget's right edge is from its frame's.
  right(value as String or Num or Length) as Widget

  // How far a placed widget's right edge is from its frame's, or null where
  // none was set.
  getRight() as Length or Null

  // How far a placed widget's bottom edge is from its frame's.
  bottom() as Widget

  // How far a placed widget's bottom edge is from its frame's.
  bottom(value as String or Num or Length) as Widget

  // How far a placed widget's bottom edge is from its frame's, or null where
  // none was set.
  getBottom() as Length or Null

  // Sets the left offset (which places a positioned widget): pixels, or a
  // Length.
  left(value as String or Num or Length) as Widget

  // Sets the width: a number of pixels, or a Length.
  w() as Widget

  // Sets the width: a number of pixels, or a Length.
  w(value as String or Num or Length) as Widget

  // The width `w` set, or null where none was set.
  getW() as Length or Null

  // Follows a signal with the width.
  bindWidth(signal as Signal(of String or Num or Length) or Computed(of String or Num or Length) or (Fn() as String or Num or Length)) as Widget

  // Makes the widget as wide as its container.
  wFull() as Widget

  // Makes the widget as tall as its container.
  hFull() as Widget

  // Sets the height: a number of pixels, or a Length.
  h() as Widget

  // Sets the height: a number of pixels, or a Length.
  h(value as String or Num or Length) as Widget

  // The height `h` set, or null where none was set.
  getH() as Length or Null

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

  // The left offset, in pixels: where an anchored widget is in its frame now,
  // else the left offset it was given (0 when it has none).
  getLeft() as Num

  // The top offset, in pixels: where an anchored widget is in its frame now,
  // else the top offset it was given (0 when it has none).
  getTop() as Num

  // The width, in pixels: a Fixed width, an anchored one stretched with its
  // frame, else as laid out on screen (0 until it is).
  getWidth() as Num

  // The height, in pixels: a Fixed height, an anchored one stretched with its
  // frame, else as laid out on screen (0 until it is).
  getHeight() as Num

  // Paints the widget in front of every other widget in its container.
  bringToFront() as Widget

  // Paints the widget behind every other widget in its container. (Its
  // container should be a stacking context — `z(0)` — so the widget stays in
  // front of the container's own background.)
  sendToBack() as Widget

  // How the widget lays out its children: "block", "flex", "inline-flex",
  // "grid", "none" (hidden) or "" (its default).
  display(value as "" or "none" or "block" or "flex" or "inline-flex" or "grid") as Widget

  // Sets the smallest width the widget may have.
  minW() as Widget

  // Sets the smallest width the widget may have.
  minW(value as String or Num or Length) as Widget

  // The smallest width the widget may have, or null where none was set.
  getMinW() as Length or Null

  // Sets the smallest height the widget may have.
  minH() as Widget

  // Sets the smallest height the widget may have.
  minH(value as String or Num or Length) as Widget

  // The smallest height the widget may have, or null where none was set.
  getMinH() as Length or Null

  // Sets the largest width the widget may have.
  maxW() as Widget

  // Sets the largest width the widget may have.
  maxW(value as String or Num or Length) as Widget

  // The largest width the widget may have, or null where none was set.
  getMaxW() as Length or Null

  // Sets the largest height the widget may have.
  maxH() as Widget

  // Sets the largest height the widget may have.
  maxH(value as String or Num or Length) as Widget

  // The largest height the widget may have, or null where none was set.
  getMaxH() as Length or Null

  // Sets the space between the children, in pixels.
  gap(value as Num) as Widget

  // The space between the children, in pixels.
  getGap() as Num

  // The space between rows and between columns of children, in pixels.
  gaps(row as Num, column as Num) as Widget

  // Sets the padding on all four sides, in pixels.
  p(value as Num) as Widget

  // Sets the space inside the widget's edges: a number for every side, or
  // Insets for each side on its own.
  padding(value as Num or Insets) as Widget

  // Follows a signal with the space inside the widget's edges (see
  // `padding`).
  bindPadding(signal as Signal(of Num or Insets) or Computed(of Num or Insets) or (Fn() as Num or Insets)) as Widget

  // The space inside each edge, in pixels: what each side was given, else the
  // widget's own default.
  getPadding() as Insets

  // Sets the padding on the left and right, in pixels.
  padX(value as Num) as Widget

  // The padding left and right, in pixels (the left side's, where the sides
  // differ).
  getPadX() as Num

  // Sets the padding on the top and bottom, in pixels.
  padY(value as Num) as Widget

  // The padding above and below, in pixels (the top side's, where the sides
  // differ).
  getPadY() as Num

  // The padding above the content, in pixels.
  padT() as Widget

  // The padding above the content, in pixels.
  padT(value as Num) as Widget

  // The padding above the content this side alone was given, in pixels, or
  // null where the widget's padding decides.
  getPadT() as Num or Null

  // The padding above the content plus the screen's top safe area (a phone's
  // notch).
  padTSafeArea() as Widget

  // The padding above the content plus the screen's top safe area (a phone's
  // notch).
  padTSafeArea(value as Num) as Widget

  // The padding added to the top safe area, or null where the safe area is
  // not padded.
  getPadTSafeArea() as Num or Null

  // The padding below the content, in pixels.
  padB() as Widget

  // The padding below the content, in pixels.
  padB(value as Num) as Widget

  // The padding below the content this side alone was given, in pixels, or
  // null where the widget's padding decides.
  getPadB() as Num or Null

  // The padding below the content plus the screen's bottom safe area.
  padBSafeArea() as Widget

  // The padding below the content plus the screen's bottom safe area.
  padBSafeArea(value as Num) as Widget

  // The padding added to the bottom safe area, or null where the safe area is
  // not padded.
  getPadBSafeArea() as Num or Null

  // The padding left of the content, in pixels.
  padL() as Widget

  // The padding left of the content, in pixels.
  padL(value as Num) as Widget

  // The padding left of the content this side alone was given, in pixels, or
  // null where the widget's padding decides.
  getPadL() as Num or Null

  // The padding right of the content, in pixels.
  padR() as Widget

  // The padding right of the content, in pixels.
  padR(value as Num) as Widget

  // The padding right of the content this side alone was given, in pixels, or
  // null where the widget's padding decides.
  getPadR() as Num or Null

  // Sets the margin on all four sides, in pixels.
  m(value as Num) as Widget

  // Sets the space outside the widget's edges: a number for every side,
  // Insets for each side on its own, or null for none.
  margin() as Widget

  // Sets the space outside the widget's edges: a number for every side,
  // Insets for each side on its own, or null for none.
  margin(value as Num or Insets) as Widget

  // The space outside each edge, in pixels (0 on a side given none).
  getMargin() as Insets

  // Sets the margin on the left and right, in pixels.
  marginX() as Widget

  // Sets the margin on the left and right, in pixels.
  marginX(value as Num) as Widget

  // The margin left and right, in pixels (the left side's), or null where no
  // margin was set.
  getMarginX() as Num or Null

  // Sets the margin on the top and bottom, in pixels.
  marginY() as Widget

  // Sets the margin on the top and bottom, in pixels.
  marginY(value as Num) as Widget

  // The margin above and below, in pixels (the top side's), or null where no
  // margin was set.
  getMarginY() as Num or Null

  // The margin above the widget, in pixels.
  mT() as Widget

  // The margin above the widget, in pixels.
  mT(value as Num) as Widget

  // The margin above the widget, in pixels, or null where no margin was set.
  getMT() as Num or Null

  // The margin right of the widget (pixels, or a length).
  mR() as Widget

  // The margin right of the widget (pixels, or a length).
  mR(value as String or Num or Length) as Widget

  // The margin right of the widget (a pixel length where it was given in
  // pixels), or null where none was set.
  getMR() as Length or Null

  // The margin left of the widget (pixels, or a length).
  mL() as Widget

  // The margin left of the widget (pixels, or a length).
  mL(value as String or Num or Length) as Widget

  // The margin left of the widget (a pixel length where it was given in
  // pixels), or null where none was set.
  getML() as Length or Null

  // The margin below the widget, in pixels.
  mB() as Widget

  // The margin below the widget, in pixels.
  mB(value as Num) as Widget

  // The margin below the widget, in pixels, or null where no margin was set.
  getMB() as Num or Null

  // Lets a row's children wrap onto more lines when they do not fit.
  wrap() as Widget

  // Lays the children out in a grid of this many equal columns.
  gridCols(value as Num) as Widget

  // Lays the children out in a grid of as many columns as fit, each at least
  // this wide.
  gridAutoColumns(minWidth as Num) as Widget

  // Lays the children out in a grid of as many fixed-width columns as fit.
  gridAutoFill(columnWidth as Num) as Widget

  // Lays the children out in a grid with these column widths (`fr(1)`,
  // `px(80)`…).
  gridTracks(tracks as List(of Length)) as Widget

  // Lines the children up on the parent grid's columns.
  subgridColumns() as Widget

  // Follows a signal with the grid's column widths.
  bindGridTracks(signal as Signal(of List(of Length)) or Computed(of List(of Length)) or (Fn() as List(of Length))) as Widget

  // The grid's row heights (`px(24)`, `fr(1)`…); none puts automatic rows
  // back.
  gridRows(tracks as List(of Length)) as Widget

  // The height of rows the grid makes as it needs them.
  gridAutoRows(value as String or Num or Length) as Widget

  // How many grid columns the widget spans.
  colSpan() as Widget

  // How many grid columns the widget spans.
  colSpan(value as Num) as Widget

  // How many grid columns the widget spans, or null where none was set (one).
  getColSpan() as Num or Null

  // Scrolls the widget's content sideways when it is wider than the widget.
  scrollX() as Widget

  // Scrolls the widget's content up and down when it is taller than the
  // widget.
  scrollY() as Widget

  // Scrolls the widget's content both ways when it does not fit.
  scroll() as Widget

  // Hides whatever overflows the widget's box.
  clip() as Widget

  // Skips laying out and drawing the widget while it is off screen, reserving
  // this size for it (long lists).
  contentVisibility(width as Num, height as Num) as Widget

  // Keeps the widget's layout from affecting the rest of the page (a
  // performance hint).
  containLayout() as Widget

  // When this widget is printed as part of a larger subtree, start it on a
  // new page. Fragmentation only — nothing changes on screen.
  pageBreakBefore() as Widget

  // When this widget is printed as part of a larger subtree, start it on a
  // new page. Fragmentation only — nothing changes on screen.
  pageBreakBefore(on as Bool) as Widget

  // Whether a print starts this widget on a new page.
  isPageBreakBefore() as Bool or Null

  // Lets the user drag the widget's corner to resize it: "none",
  // "horizontal", "vertical" or "both".
  resize() as Widget

  // Lets the user drag the widget's corner to resize it: "none",
  // "horizontal", "vertical" or "both".
  resize(value as "both" or "horizontal" or "vertical" or "none") as Widget

  // Which way the user may drag the widget's corner to resize it, or null
  // where none was set.
  getResize() as "both" or "horizontal" or "vertical" or "none" or Null

  // Keeps the widget's width divided by its height at this ratio.
  aspectRatio() as Widget

  // Keeps the widget's width divided by its height at this ratio.
  aspectRatio(value as Num) as Widget

  // The width-to-height ratio the widget keeps, or null where none was set.
  getAspectRatio() as Num or Null

  // The widget's stacking order among its siblings (higher draws on top).
  z() as Widget

  // The widget's stacking order among its siblings (higher draws on top).
  z(value as Num) as Widget

  // The widget's stacking order among its siblings, or null where none was
  // set.
  getZ() as Num or Null

  // Keeps the widget stuck this far from the top of its scrolling container
  // as it scrolls.
  sticky() as Widget

  // Keeps the widget stuck this far from the top of its scrolling container
  // as it scrolls.
  sticky(top as Num) as Widget

  // How far from the top of its scrolling container the widget sticks, or
  // null where it scrolls away.
  getSticky() as Num or Null

  // Where this inline box sits on its line, or a table cell's content in its
  // row (an em number shifts a baseline-tuned glyph). To place a box's own
  // text between its top and bottom, use `verticalAlignment`.
  lineAlign() as Widget

  // Where this inline box sits on its line, or a table cell's content in its
  // row (an em number shifts a baseline-tuned glyph). To place a box's own
  // text between its top and bottom, use `verticalAlignment`.
  lineAlign(value as "top" or "middle" or "bottom" or Num) as Widget

  // Where this inline box sits on its line, or null where none was set.
  getLineAlign() as "top" or "middle" or "bottom" or Num or Null

  // Where this box's content — its text and inline pieces — sits between its
  // top and bottom edges; `textAlign` is the horizontal half. A row/column
  // box places its children with `items`/`justify` instead.
  verticalAlignment(value as "top" or "middle" or "bottom") as Widget

  // Where the content sits between the top and bottom edges ("top" where none
  // was set).
  getVerticalAlignment() as "top" or "middle" or "bottom"

  // Rounds the widget's corners, by a radius in pixels.
  rounded(value as Num) as Widget

  // The corner radius in pixels (the top-left corner's, where they differ;
  // the widget's own look supplies one where none was set).
  getRounded() as Num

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

  // Whether the children wrap onto more rows ("wrap") or stay on one
  // ("nowrap").
  flexWrap() as Widget

  // Whether the children wrap onto more rows ("wrap") or stay on one
  // ("nowrap").
  flexWrap(value as "wrap" or "nowrap") as Widget

  // Whether the children wrap onto more rows, or null where none was set.
  getFlexWrap() as "wrap" or "nowrap" or Null

  // A border along the top edge: its colour, width and pattern ("solid",
  // "dashed" or "dotted").
  borderTop(color as Color) as Widget

  // A border along the top edge: its colour, width and pattern ("solid",
  // "dashed" or "dotted").
  borderTop(color as Color, width as Num) as Widget

  // A border along the top edge: its colour, width and pattern ("solid",
  // "dashed" or "dotted").
  borderTop(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Widget

  // A border along the right edge: its colour (null: none), width and
  // pattern.
  borderRight() as Widget

  // A border along the right edge: its colour (null: none), width and
  // pattern.
  borderRight(color as Color) as Widget

  // A border along the right edge: its colour (null: none), width and
  // pattern.
  borderRight(color as Color, width as Num) as Widget

  // A border along the right edge: its colour (null: none), width and
  // pattern.
  borderRight(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Widget

  // Follows a signal with the right border's colour (null: none).
  bindBorderRight(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Widget

  // A border along the bottom edge: its colour (null: none), width and
  // pattern.
  borderBottom() as Widget

  // A border along the bottom edge: its colour (null: none), width and
  // pattern.
  borderBottom(color as Color) as Widget

  // A border along the bottom edge: its colour (null: none), width and
  // pattern.
  borderBottom(color as Color, width as Num) as Widget

  // A border along the bottom edge: its colour (null: none), width and
  // pattern.
  borderBottom(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Widget

  // A border along the left edge: its colour, width and pattern.
  borderLeft(color as Color) as Widget

  // A border along the left edge: its colour, width and pattern.
  borderLeft(color as Color, width as Num) as Widget

  // A border along the left edge: its colour, width and pattern.
  borderLeft(color as Color, width as Num, pattern as "solid" or "dashed" or "dotted") as Widget

  // An outline outside the border (not taking space): its colour, width,
  // offset and pattern.
  outline(color as Color) as Widget

  // An outline outside the border (not taking space): its colour, width,
  // offset and pattern.
  outline(color as Color, width as Num) as Widget

  // An outline outside the border (not taking space): its colour, width,
  // offset and pattern.
  outline(color as Color, width as Num, offset as Num) as Widget

  // An outline outside the border (not taking space): its colour, width,
  // offset and pattern.
  outline(color as Color, width as Num, offset as Num, pattern as "solid" or "dashed" or "dotted") as Widget

  // Removes the outline (a focus ring included).
  noOutline() as Widget

  // A shadow of the box: its colour, offset, blur and spread in pixels, and
  // whether it falls inside.
  shadow(color as Color) as Widget

  // A shadow of the box: its colour, offset, blur and spread in pixels, and
  // whether it falls inside.
  shadow(color as Color, offsetX as Num) as Widget

  // A shadow of the box: its colour, offset, blur and spread in pixels, and
  // whether it falls inside.
  shadow(color as Color, offsetX as Num, offsetY as Num) as Widget

  // A shadow of the box: its colour, offset, blur and spread in pixels, and
  // whether it falls inside.
  shadow(color as Color, offsetX as Num, offsetY as Num, blur as Num) as Widget

  // A shadow of the box: its colour, offset, blur and spread in pixels, and
  // whether it falls inside.
  shadow(color as Color, offsetX as Num, offsetY as Num, blur as Num, spread as Num) as Widget

  // A shadow of the box: its colour, offset, blur and spread in pixels, and
  // whether it falls inside.
  shadow(color as Color, offsetX as Num, offsetY as Num, blur as Num, spread as Num, insetShadow as Bool) as Widget

  // Several shadows of the box at once, the first on top.
  shadows() as Widget

  // Several shadows of the box at once, the first on top.
  shadows(value as List(of BoxShadow)) as Widget

  // The box's shadows `shadows` set, the first on top, or null where none
  // were set.
  getShadows() as List(of BoxShadow) or Null

  // Follows a signal with the box's shadows.
  bindShadows(signal as Signal(of List(of BoxShadow)) or Computed(of List(of BoxShadow)) or (Fn() as List(of BoxShadow))) as Widget

  // Moves the widget by this much as it is drawn (pixels or lengths), without
  // changing its layout.
  translate(x as Num or Length, y as Num or Length) as Widget

  // The point the widget scales and rotates about; numbers are fractions of
  // its size.
  transformOrigin(x as "left" or "right" or "center" or Num, y as "top" or "bottom" or "center" or Num) as Widget

  // Scales the widget as it is drawn (1: its size), without changing its
  // layout.
  scale(x as Num) as Widget

  // Scales the widget as it is drawn (1: its size), without changing its
  // layout.
  scale(x as Num, y as Num) as Widget

  // Rotates the widget as it is drawn, in degrees clockwise.
  rotate() as Widget

  // Rotates the widget as it is drawn, in degrees clockwise.
  rotate(degrees as Num) as Widget

  // How far the widget is rotated as it is drawn, in degrees clockwise, or
  // null where it was never rotated.
  getRotate() as Num or Null

  // Turns the widget about its vertical axis, in degrees (a card flip).
  rotateY() as Widget

  // Turns the widget about its vertical axis, in degrees (a card flip).
  rotateY(degrees as Num) as Widget

  // How far the widget is turned about its vertical axis, in degrees, or null
  // where it was never turned.
  getRotateY() as Num or Null

  // Animates changes to these properties over `durationMs`, with an easing.
  motion(properties as List(of "width" or "height" or "minWidth" or "minHeight" or "maxWidth" or "maxHeight" or "padding" or "margin" or "marginLeft" or "marginRight" or "opacity" or "brightness" or "transform" or "background" or "foreground" or "border" or "borderTop" or "borderRight" or "borderBottom" or "borderLeft" or "shadow"), durationMs as Num) as Widget

  // Animates changes to these properties over `durationMs`, with an easing.
  motion(properties as List(of "width" or "height" or "minWidth" or "minHeight" or "maxWidth" or "maxHeight" or "padding" or "margin" or "marginLeft" or "marginRight" or "opacity" or "brightness" or "transform" or "background" or "foreground" or "border" or "borderTop" or "borderRight" or "borderBottom" or "borderLeft" or "shadow"), durationMs as Num, easing as "linear" or "ease" or "ease-in" or "ease-out" or "ease-in-out") as Widget

  // Animates changes to these properties over `durationMs`, with an easing.
  motion(properties as List(of "width" or "height" or "minWidth" or "minHeight" or "maxWidth" or "maxHeight" or "padding" or "margin" or "marginLeft" or "marginRight" or "opacity" or "brightness" or "transform" or "background" or "foreground" or "border" or "borderTop" or "borderRight" or "borderBottom" or "borderLeft" or "shadow"), durationMs as Num, easing as "linear" or "ease" or "ease-in" or "ease-out" or "ease-in-out", delayMs as Num) as Widget

  // Stops a keyframe sequence and restores the widget's resting paint.
  stopKeyframes() as Widget

  // Plays typed poses once on the owning host's clock, then restores the
  // resting paint.
  keyframes(sequence as MotionSequence) as Widget

  // Scrolls the widget's content sideways in a loop, in `steps` jumps per
  // `durationMs`.
  marquee(durationMs as Num, steps as Num) as Widget

  // Fades the widget in and out in a loop (a waiting light).
  pulse() as Widget

  // Fades the widget in and out in a loop (a waiting light).
  pulse(durationMs as Num) as Widget

  // Pulses the widget to draw the eye (a taskbar button asking for
  // attention).
  attentionPulse() as Widget

  // Pulses the widget to draw the eye (a taskbar button asking for
  // attention).
  attentionPulse(durationMs as Num) as Widget

  // The two colours the background pulses between, and how long one pulse
  // takes.
  pulseColors(from as Color, to as Color) as Widget

  // The two colours the background pulses between, and how long one pulse
  // takes.
  pulseColors(from as Color, to as Color, durationMs as Num) as Widget

  // Whether the background pulses between its `pulseColors`.
  isBackgroundPulse() as Bool

  // Pulses the background between its `pulseColors` (on), or stops (off).
  backgroundPulse(on as Bool) as Widget

  // Follows a signal with whether the background pulses (see
  // `backgroundPulse`).
  bindBackgroundPulse(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Paints the widget's background as a transparency checkerboard.
  checkerboardSurface() as Widget

  // Fills the background with a gradient at an angle (degrees; 90 runs left
  // to right).
  linearGradient(angleDegrees as Num, stops as List(of GradientStop)) as Widget

  // Fills the background with a gradient that repeats every last stop's
  // length (stripes).
  repeatingLinearGradient(angleDegrees as Num, stops as List(of RepeatingGradientStop)) as Widget

  // Fills the background with a gradient out from a centre (percent across
  // and down).
  radialGradient(shape as "circle" or "ellipse", centerX as Num, centerY as Num, stops as List(of GradientStop)) as Widget

  // Sets how opaque the widget is, from 0 (invisible) to 1.
  opacity(value as Num) as Widget

  // How opaque the widget is, from 0 (invisible) to 1.
  getOpacity() as Num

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

  // The colour scheme the subtree paints in, or null where it follows the
  // desktop.
  getColorScheme() as "light" or "dark" or Null

  // Follows a signal with the colour scheme the widget paints in (see
  // `colorScheme`).
  bindColorScheme(signal as Signal(of "light" or "dark") or Computed(of "light" or "dark") or (Fn() as "light" or "dark")) as Widget

  // Hides the widget ("hidden") while keeping its space, or shows it
  // ("visible").
  visibility() as Widget

  // Hides the widget ("hidden") while keeping its space, or shows it
  // ("visible").
  visibility(value as "visible" or "hidden") as Widget

  // Whether the widget is drawn ("visible") or keeps only its space
  // ("hidden"), or null where its parent's setting holds.
  getVisibility() as "visible" or "hidden" or Null

  // Animates the widget in from a pose (faded, scaled, moved) to how it
  // rests, over `durationMs`.
  enter(from as MotionFrame) as Widget

  // Animates the widget in from a pose (faded, scaled, moved) to how it
  // rests, over `durationMs`.
  enter(from as MotionFrame, durationMs as Num) as Widget

  // Animates the widget out to a pose over `durationMs`; finishes when it is
  // there.
  exit(to as MotionFrame)

  // Animates the widget out to a pose over `durationMs`; finishes when it is
  // there.
  exit(to as MotionFrame, durationMs as Num)

  // Follows a signal with how opaque the widget is.
  bindOpacity(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Widget

  // Brightens (above 1) or darkens (below 1) how the widget is drawn.
  brightness() as Widget

  // Brightens (above 1) or darkens (below 1) how the widget is drawn.
  brightness(value as Num) as Widget

  // How bright the widget is drawn (1: as it is), or null where none was set.
  getBrightness() as Num or Null

  // Follows a signal with the brightness.
  bindBrightness(signal as Signal(of Num) or Computed(of Num) or (Fn() as Num)) as Widget

  // Blurs what shows through behind the widget, by this many pixels (frosted
  // glass).
  backdropBlur() as Widget

  // Blurs what shows through behind the widget, by this many pixels (frosted
  // glass).
  backdropBlur(value as Num) as Widget

  // How many pixels what shows through behind the widget is blurred by, or
  // null where none was set.
  getBackdropBlur() as Num or Null

  // Follows a signal with the background colour.
  bindBackground(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Widget

  // Follows a signal with the text colour.
  bindForeground(signal as Signal(of Color) or Computed(of Color) or (Fn() as Color)) as Widget

  // Sets the text size: pixels, a Length, or "inherit".
  size() as Widget

  // Sets the text size: pixels, a Length, or "inherit".
  size(value as "inherit" or Num or Length) as Widget

  // The text size the widget was given (pixels as a pixel length), or null
  // where it takes its parent's (or its look's).
  getSize() as Length or Null

  // Sets the text weight: "normal", "medium", "bold" or a number (100 to
  // 900).
  weight() as Widget

  // Sets the text weight: "normal", "medium", "bold" or a number (100 to
  // 900).
  weight(value as "normal" or "bold" or "medium" or Num) as Widget

  // The text weight the widget was given, or null where it takes its
  // parent's.
  getWeight() as "normal" or "bold" or "medium" or Num or Null

  // Follows a signal with the text weight.
  bindWeight(signal as Signal(of "normal" or "bold" or "medium" or Num) or Computed(of "normal" or "bold" or "medium" or Num) or (Fn() as "normal" or "bold" or "medium" or Num)) as Widget

  // Sets the text in the desktop's UI face.
  uiFont() as Widget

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

  // `font()` that follows a signal (a title bold while it is unread, say).
  bindFont(signal as Signal(of Font) or Computed(of Font) or (Fn() as Font)) as Widget

  // The font, as a `Font` value (the default face at 14 pixels where none was
  // set).
  getFont() as Font

  // Sets the text in the classic monospace face.
  classicMono() as Widget

  // Sets the text in the serif face.
  serif() as Widget

  // Sets the text in the display face (headlines).
  displayFont() as Widget

  // Sets the text in the Workbench face.
  workbenchFont() as Widget

  // Sets the text in the technical face.
  technicalFont() as Widget

  // Sets the text in the chat face.
  chatFont() as Widget

  // A shadow behind the text: its colour, offset and blur, in pixels.
  textShadow(color as Color) as Widget

  // A shadow behind the text: its colour, offset and blur, in pixels.
  textShadow(color as Color, offsetX as Num) as Widget

  // A shadow behind the text: its colour, offset and blur, in pixels.
  textShadow(color as Color, offsetX as Num, offsetY as Num) as Widget

  // A shadow behind the text: its colour, offset and blur, in pixels.
  textShadow(color as Color, offsetX as Num, offsetY as Num, blur as Num) as Widget

  // Sets the text in the handwriting face.
  handwritingFont() as Widget

  // Sets how the text lines up: "left", "center", "right" or "justify".
  textAlign(value as "left" or "center" or "right" or "justify") as Widget

  // How the text lines up ("left" where none was set).
  getTextAlign() as "left" or "center" or "right" or "justify"

  // Sets how the text lines up (the same as textAlign).
  align(value as "left" or "center" or "right" or "justify") as Widget

  // Shows the text in capitals.
  uppercase() as Widget

  // Extra space between letters, in multiples of the text size ("inherit":
  // the parent's).
  letterSpacing() as Widget

  // Extra space between letters, in multiples of the text size ("inherit":
  // the parent's).
  letterSpacing(value as "inherit" or Num) as Widget

  // The extra space between letters the widget was given, or null where it
  // takes its parent's.
  getLetterSpacing() as String or Num or Null

  // Ends text that does not fit with an ellipsis (…) instead of wrapping it
  // (false: wraps again).
  ellipsis() as Widget

  // Ends text that does not fit with an ellipsis (…) instead of wrapping it
  // (false: wraps again).
  ellipsis(on as Bool) as Widget

  // Whether text that does not fit ends with an ellipsis.
  isEllipsis() as Bool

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

  // The height of a line of text: a multiple of the text size (0 is
  // "normal"), a length, or a CSS value.
  lineHeight(value as String or Num or Length) as Widget

  // The line height as a multiple of the text size; 0 for "normal" or a line
  // height that is not a multiple.
  getLineHeight() as Num

  // Keeps the widget's text on one line. A widget that keeps its spaces and
  // line breaks (pre-wrap) keeps them without wrapping (pre). Given false,
  // the text wraps again, with the whitespace mode it had before.
  nowrap() as Widget

  // Keeps the widget's text on one line. A widget that keeps its spaces and
  // line breaks (pre-wrap) keeps them without wrapping (pre). Given false,
  // the text wraps again, with the whitespace mode it had before.
  nowrap(value as Bool) as Widget

  // Whether the widget keeps its text on one line.
  isNowrap() as Bool

  // Explicitly use ordinary whitespace, overriding an inherited pre mode.
  normalWhitespace() as Widget

  // Keeps the text's spaces and line breaks, and does not wrap it.
  pre() as Widget

  // Keeps the text's line breaks but runs of spaces collapse; it wraps.
  preLine() as Widget

  // Keeps the text's spaces and line breaks, and wraps it.
  preWrap() as Widget

  // How long words break at the edge: "normal", "break-all" or "break-word".
  wordBreak() as Widget

  // How long words break at the edge: "normal", "break-all" or "break-word".
  wordBreak(value as "normal" or "break-all" or "break-word") as Widget

  // How long words break at the edge, or null where it takes its parent's.
  getWordBreak() as "normal" or "break-all" or "break-word" or Null

  // Set text top to bottom — a sideways label on a vertical tab strip.
  verticalText() as Widget

  // Draws digits at one width, so columns of numbers line up.
  tabularNums() as Widget

  // Draws a line through the widget's text.
  strike() as Widget

  // Underlines the text (on), in a colour of its own if given; off removes
  // it.
  underline() as Widget

  // Underlines the text (on), in a colour of its own if given; off removes
  // it.
  underline(on as Bool) as Widget

  // Underlines the text (on), in a colour of its own if given; off removes
  // it.
  underline(on as Bool, color as Color) as Widget

  // Follows a signal with whether the text is underlined.
  bindUnderline(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Lets the text wrap inside any word when it must.
  wrapAnywhere() as Widget

  // Slants the text (on), or sets it upright.
  italic() as Widget

  // Slants the text (on), or sets it upright.
  italic(on as Bool) as Widget

  // Whether the text is slanted, or null where it takes its parent's.
  isItalic() as Bool or Null

  // Follows a signal with whether the text is italic.
  bindItalic(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // The pointer's look over the widget (null: its parent's).
  cursor() as Widget

  // The pointer's look over the widget (null: its parent's).
  cursor(value as "default" or "pointer" or "text" or "grab" or "grabbing" or "move" or "cell" or "copy" or "crosshair" or "not-allowed" or "none" or "zoom-in" or "zoom-out" or "col-resize" or "row-resize" or "ew-resize" or "ns-resize" or "nesw-resize" or "nwse-resize") as Widget

  // The pointer's look over the widget, or null where none was set (or the
  // pointer is an image).
  getCursor() as "default" or "pointer" or "text" or "grab" or "grabbing" or "move" or "cell" or "copy" or "crosshair" or "not-allowed" or "none" or "zoom-in" or "zoom-out" or "col-resize" or "row-resize" or "ew-resize" or "ns-resize" or "nesw-resize" or "nwse-resize" or Null

  // A pointer drawn from an image over the widget: its address, the hotspot
  // (the pixel that points) and a fallback look.
  cursorImage(image as String) as Widget

  // A pointer drawn from an image over the widget: its address, the hotspot
  // (the pixel that points) and a fallback look.
  cursorImage(image as String, hotspotX as Num) as Widget

  // A pointer drawn from an image over the widget: its address, the hotspot
  // (the pixel that points) and a fallback look.
  cursorImage(image as String, hotspotX as Num, hotspotY as Num) as Widget

  // A pointer drawn from an image over the widget: its address, the hotspot
  // (the pixel that points) and a fallback look.
  cursorImage(image as String, hotspotX as Num, hotspotY as Num, fallback as "default" or "pointer") as Widget

  // Lets presses pass through the widget to what is under it.
  noPointer() as Widget

  // Whether the widget takes presses ("auto") or lets them through ("none").
  pointerEvents() as Widget

  // Whether the widget takes presses ("auto") or lets them through ("none").
  pointerEvents(value as "auto" or "none") as Widget

  // Whether the widget takes presses ("auto") or lets them through ("none"),
  // or null where it takes its parent's.
  getPointerEvents() as "auto" or "none" or Null

  // Makes a finger's drags on the widget its own (true), so the platform
  // neither scrolls nor zooms under it, or gives them back (false).
  ownsTouch() as Widget

  // Makes a finger's drags on the widget its own (true), so the platform
  // neither scrolls nor zooms under it, or gives them back (false).
  ownsTouch(value as Bool) as Widget

  // Whether a finger's drags on the widget are its own (`ownsTouch`).
  isOwnsTouch() as Bool or Null

  // Stops the user selecting the widget's text.
  noSelect() as Widget

  // Makes the widget a strip whose items (`reorderItem`) the user drags into
  // a new order. The strip never reorders itself: `onItemReorder` reports
  // each drop and the program moves the item.
  reorderable() as Widget

  // Makes the widget a strip whose items (`reorderItem`) the user drags into
  // a new order. The strip never reorders itself: `onItemReorder` reports
  // each drop and the program moves the item.
  reorderable(options as ReorderableOptions) as Widget

  // Makes this widget one item, with a stable id, of the reorderable strip
  // around it.
  reorderItem(id as String) as Widget

  // Keeps a press on this widget (a tab's close button) from dragging the
  // reorder item around it.
  noDrag() as Widget

  // Lets the user select and copy the widget's text (false: the text is not
  // selectable again).
  selectable() as Widget

  // Lets the user select and copy the widget's text (false: the text is not
  // selectable again).
  selectable(on as Bool) as Widget

  // Whether the user may select and copy the widget's text.
  isSelectable() as Bool

  // Scales the widget's pictures up in sharp pixels.
  pixelated() as Widget

  // How pictures scale: "auto" (smoothly), "pixelated" or "crisp-edges".
  imageRendering() as Widget

  // How pictures scale: "auto" (smoothly), "pixelated" or "crisp-edges".
  imageRendering(value as "auto" or "pixelated" or "crisp-edges") as Widget

  // How pictures scale, or null where none was set.
  getImageRendering() as "auto" or "pixelated" or "crisp-edges" or Null

  // How a picture fits its box: "contain", "cover", "fill", "none" or
  // "scale-down".
  objectFit() as Widget

  // How a picture fits its box: "contain", "cover", "fill", "none" or
  // "scale-down".
  objectFit(value as "contain" or "cover" or "fill" or "none" or "scale-down") as Widget

  // How a picture fits its box, or null where none was set.
  getObjectFit() as "contain" or "cover" or "fill" or "none" or "scale-down" or Null

  // Hints that the widget's transform will animate, so it is drawn on its own
  // layer.
  willChange() as Widget

  // Hints that the widget's transform will animate, so it is drawn on its own
  // layer.
  willChange(value as "transform") as Widget

  // What the widget hints will animate, or null for nothing.
  getWillChange() as String or Null

  // Shows the widget only where this image is opaque (null: no mask).
  mask() as Widget

  // Shows the widget only where this image is opaque (null: no mask).
  mask(url as String) as Widget

  // The image the widget shows only through, or null for none.
  getMask() as String or Null

  // Gives the widget's scrollbars the thin look.
  thinScrollbar() as Widget

  // Every scroller in this subtree, this box included, uses the thin
  // scrollbar — for dense chrome whose content the caller does not build (a
  // dock panel's body). `thinScrollbar()` is one scroller's own.
  thinScrollbarScope() as Widget

  // Hides the widget's scrollbars (it still scrolls).
  hideScrollbar() as Widget

  // Whether the widget takes presses (on) or lets them through to what is
  // under it.
  pointerEnabled(on as Bool) as Widget

  // Whether the widget takes presses (its own setting: true unless it lets
  // them through).
  isPointerEnabled() as Bool

  // Follows a signal with whether the widget takes presses.
  bindPointerEnabled(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

  // Whether the widget hears presses outside it (`onOutsidePress`): a popup
  // that closes on them.
  outsidePress() as Widget

  // Whether the widget hears presses outside it (`onOutsidePress`): a popup
  // that closes on them.
  outsidePress(on as Bool) as Widget

  // Whether the widget hears presses outside it.
  isOutsidePress() as Bool or Null

  // Follows a signal with whether the widget hears presses outside it.
  bindOutsidePress(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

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

  // Whether the subtree is excluded from focus, interaction and accessibility
  // (`inert`).
  isInert() as Bool or Null

  // Follows a signal with whether the widget is inert (see `inert`).
  bindInert(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Widget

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
  tabIndex() as Widget

  // Sets the widget's place in the Tab order; -1 takes it out.
  tabIndex(value as Num) as Widget

  // The widget's place in the Tab order (-1: reachable only by a press), or
  // null where none was set.
  getTabIndex() as Num or Null

  // Calls `onShow` when the widget scrolls into view within `root` (by
  // `marginPx`) and `onHide` when it leaves.
  observeVisibility(root as Widget, marginPx as Num, onShow as Fn(), onHide as Fn()) as Widget

  // Keeps one child per item of a Signal (or a Fn) holding a List: render
  // makes an item's widget, and an item kept by identity keeps it.
  each(of T)(items as Signal(of List(of T)) or Computed(of List(of T)) or (Fn() as List(of T)), render as Fn(T)) as Widget

  // The word under a double-click in this widget's text (or any text inside
  // it), with the pointer's position for a popover.
  onWordDoubleClick(fn as Fn(WordSample))

  // Handle a click on a link in this widget's content. Without a handler a
  // styled-text link opens through the desktop's URL handler.
  onLink(fn as Fn(WidgetLinkEvent))

  // A standard editing command (Undo, Copy…) went to this widget: the
  // operation to perform.
  onEditCommand(fn as Fn(WidgetEditCommandEvent))

  // An item of this strip was dropped at another place in it (see
  // `reorderable`).
  onItemReorder(fn as Fn(ItemReorder))

  // An item dragged from another strip of the same `mime` was dropped here. A
  // strip with no handler refuses such drags.
  onItemAdopt(fn as Fn(ItemAdopt))

  // A press landed outside the widget (while `outsidePress` is on): where,
  // and the widgets it hit, nearest first.
  onOutsidePress(fn as Fn(OutsidePressSample))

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

  // The user clicked directly on this widget (not a descendant) for a press
  // that began on this widget itself. Coordinates `x`/`y` are relative to
  // this widget's bounds.
  onOwnClick(fn as Fn(PressSample))

  // The user double-clicked directly on this widget (not a descendant) for a
  // press that began on this widget itself. Coordinates `x`/`y` are relative
  // to this widget's bounds.
  onOwnDoubleClick(fn as Fn(PressSample))

  // A mouse button went down directly on this widget (not a descendant, and
  // not during a drag).
  onOwnMouseDown(fn as Fn(MouseSample))

  // A mouse button came up directly on this widget (not a descendant, and not
  // during a drag).
  onOwnMouseUp(fn as Fn(MouseSample))

  // The mouse moved directly over this widget (not a descendant, and not
  // during a drag).
  onOwnMouseMove(fn as Fn(MouseSample))

  // The user right-clicked the widget (or pressed the menu key on it).
  onRightClick(fn as Fn(RightClickSample))

  // A scroll in this widget or a descendant changed: its content offset and
  // size. Scroll events bubble; use `onOwnScroll` for this widget alone.
  onScroll(fn as Fn(ScrollSample))

  // This widget's own scroll changed. Descendant scrolls are ignored.
  onOwnScroll(fn as Fn(ScrollSample))

  // A pointer entered, moved over, pressed, released or left the widget.
  onPointer(fn as Fn(WidgetPointerEvent))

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

  // A pointer pressed the widget: which button, where, and the modifier keys.
  onPointerPress(fn as Fn(PointerPressSample))

  // The user turned the mouse wheel (or scrolled a trackpad) over the widget.
  onWheel(fn as Fn(WidgetWheelEvent))

  // The widget's laid-out size changed — or, since the event bubbles, the
  // size of a descendant that is watched too: the sample's `id` says whose.
  onResize(fn as Fn(WidgetResizeEvent))

  // This widget's own laid-out size changed (never a descendant's).
  onOwnResize(fn as Fn(WidgetOwnResizeEvent))

  // Something is being dragged over the widget, or was dropped on it.
  onDrag(fn as Fn(WidgetDragEvent))
}

// A box with a border and a title that groups related widgets. Its `look`
// says how: a titled group box (the default), a tinted panel, a settings
// page's section, or plain. What it holds flows inside, below the title; a
// child placed at x, y measures from the frame's top-left. A disabled frame
// dims its border and title, and nothing inside it takes clicks, keys or
// focus.
class Frame is Widget {
  // Makes a frame (a titled group box), with a title if one is given.
  construct new()

  // Makes a frame (a titled group box), with a title if one is given.
  construct new(title as String)

  // Sets how the frame is drawn: "group", "panel", "section" or "plain".
  look as "group" or "panel" or "section" or "plain"

  // Sets how the frame is drawn: "group", "panel", "section" or "plain".
  look=(value as "group" or "panel" or "section" or "plain")

  // Sets the title (a group box's legend, a panel's caption, a section's
  // band).
  title as String

  // Sets the title (a group box's legend, a panel's caption, a section's
  // band).
  title=(value as String)

  // Sets a section's glyph, before its title ("" for none).
  icon as String

  // Sets a section's glyph, before its title ("" for none).
  icon=(value as String)

  // Sets the colour of a group box's border.
  frameColor as Color

  // Sets the colour of a group box's border.
  frameColor=(value as Color)

  // The title's text widget in a group box or panel (null in a section, or
  // with no title), for styling it.
  titleWidget as Text or Null // read-only

  // Sets how the frame is drawn: "group", "panel", "section" or "plain".
  look(value as "group" or "panel" or "section" or "plain") as Frame

  // How the frame is drawn.
  getLook() as "group" or "panel" or "section" or "plain"

  // Sets the title (a group box's legend, a panel's caption, a section's
  // band).
  title(value as String) as Frame

  // The title.
  getTitle() as String

  // Sets a section's glyph, before its title ("" for none).
  icon(name as String) as Frame

  // A section's glyph.
  getIcon() as String

  // Sets the colour of a group box's border.
  frameColor(color as Color) as Frame

  // The colour of a group box's border.
  getFrameColor() as Color

  // Makes the frame a settings or details page's section: a thin rounded
  // border on the window's colour and a band across the top with a glyph and
  // the title. Its body is what you add after; it pads itself.
  section(icon as String, title as String) as Frame

  // Drops the border, tint and padding: the frame only groups.
  borderless() as Frame

  // Puts a band across the top of the frame with those widgets (a header of
  // the program's own).
  headerBand(children as WidgetNode or List(of WidgetNode)) as Frame

  // Puts a band across the top of the frame with those widgets (a header of
  // the program's own).
  headerBand(children as WidgetNode or List(of WidgetNode), color as Color) as Frame
}

// One of a set of options, only one of which is on: the radios with the same
// group name are a set.
class Radio is CheckControl {
  // Makes a radio, on or off.
  construct new()

  // Makes a radio, on or off.
  construct new(checked as Bool)

  // Sets the name of the set this radio belongs to.
  group as String or Null

  // Sets the name of the set this radio belongs to.
  group=(value as String or Null)

  // Sets the name of the set this radio belongs to.
  group() as Radio

  // Sets the name of the set this radio belongs to.
  group(value as String) as Radio

  // The name of the set this radio belongs to, or null where none was given.
  getGroup() as String or Null
}

// A container for other widgets. Its `flow` lays them out: `free` (the
// default — they sit where they are placed, as blocks), `row` (left to
// right), `column` (top to bottom) or `grid` (`gridColumns` equal columns,
// filled row by row).
class Box is Widget {
  // Makes an empty box.
  construct new()

  // Makes an empty box.
  construct new(recipe as "plain" or "link" or "window" or "toolbar" or "tool-button" or "button" or "tint-button" or "ghost-button" or "input" or "bare-input" or "select" or "listbox" or "list-row" or "scroll-region" or "data-table-header" or "data-table-header-sortable" or "segmented-bar" or "segmented-item" or "segmented-pill-bar" or "segmented-pill-item" or "tabs" or "tab" or "tabs-subtle" or "tab-subtle" or "tabs-connected" or "tab-connected" or "tab-panel" or "tabs-connected-bottom" or "tab-connected-bottom" or "tab-panel-bottom" or "taskbar-start" or "status-bar" or "throbber" or "progress" or "progress-chunky" or "paper-window" or "ruled-note" or "empty-state" or "icon-grid" or "icon-grid-tile" or "desktop-icon")

  // Sets how the children are laid out: "free", "row", "column" or "grid".
  flow as "free" or "row" or "column" or "grid"

  // Sets how the children are laid out: "free", "row", "column" or "grid".
  flow=(value as "free" or "row" or "column" or "grid")

  // The number of equal columns a grid box has (1 by default).
  gridColumns as Num

  // The number of equal columns a grid box has (1 by default).
  gridColumns=(value as Num)

  // The heights of a grid box's rows, as relative shares: "1 1 2" is three
  // rows, the last twice as tall. Empty (the default) sizes the rows by their
  // content. A grid's rows only; kept, and unused, while the flow is
  // something else.
  gridRowSizes as String

  // The heights of a grid box's rows, as relative shares: "1 1 2" is three
  // rows, the last twice as tall. Empty (the default) sizes the rows by their
  // content. A grid's rows only; kept, and unused, while the flow is
  // something else.
  gridRowSizes=(value as String)

  // Scrolls the box's content when it does not fit: up and down ("vertical"),
  // sideways ("horizontal"), both ways ("both"), or not at all ("none", the
  // default: the content spills out).
  scrolling as "both" or "horizontal" or "vertical" or "none"

  // Scrolls the box's content when it does not fit: up and down ("vertical"),
  // sideways ("horizontal"), both ways ("both"), or not at all ("none", the
  // default: the content spills out).
  scrolling=(value as "both" or "horizontal" or "vertical" or "none")

  // Draws a thin border around the box (or, given false, none): along the
  // edges `borderEdges` names, in `borderColor`.
  bordered as Bool

  // Draws a thin border around the box (or, given false, none): along the
  // edges `borderEdges` names, in `borderColor`.
  bordered=(value as Bool)

  // The colour of a bordered box's border (null: the foreground at half
  // strength).
  borderColor as Color or Null

  // The colour of a bordered box's border (null: the foreground at half
  // strength).
  borderColor=(value as Color or Null)

  // The edges a bordered box draws its border along: every one ("all"), one
  // ("top", "bottom", "left", "right"), or a pair ("top-bottom",
  // "left-right").
  borderEdges as "all" or "top" or "bottom" or "left" or "right" or "top-bottom" or "left-right"

  // The edges a bordered box draws its border along: every one ("all"), one
  // ("top", "bottom", "left", "right"), or a pair ("top-bottom",
  // "left-right").
  borderEdges=(value as "all" or "top" or "bottom" or "left" or "right" or "top-bottom" or "left-right")

  // Sets how the children are laid out: "free", "row", "column" or "grid".
  flow(value as "free" or "row" or "column" or "grid") as Box

  // How the children are laid out.
  getFlow() as "free" or "row" or "column" or "grid"

  // The number of equal columns a grid box has (1 by default).
  gridColumns(value as Num) as Box

  // The heights of a grid box's rows, as relative shares: "1 1 2" is three
  // rows, the last twice as tall. Empty (the default) sizes the rows by their
  // content. A grid's rows only; kept, and unused, while the flow is
  // something else.
  gridRowSizes(value as String) as Box

  // The rows a grid box has, as relative shares ("" for rows sized by
  // content).
  getGridRowSizes() as String

  // The number of columns a grid box has.
  getGridColumns() as Num

  // Scrolls the box's content when it does not fit: up and down ("vertical"),
  // sideways ("horizontal"), both ways ("both"), or not at all ("none", the
  // default: the content spills out).
  scrolling(value as "both" or "horizontal" or "vertical" or "none") as Box

  // Which ways the box scrolls content that does not fit.
  getScrolling() as "both" or "horizontal" or "vertical" or "none"

  // Draws a thin border around the box (or, given false, none): along the
  // edges `borderEdges` names, in `borderColor`.
  bordered() as Box

  // Draws a thin border around the box (or, given false, none): along the
  // edges `borderEdges` names, in `borderColor`.
  bordered(value as Bool) as Box

  // Whether the box has a border.
  isBordered() as Bool

  // The colour of a bordered box's border (null: the foreground at half
  // strength).
  borderColor() as Box

  // The colour of a bordered box's border (null: the foreground at half
  // strength).
  borderColor(value as Color) as Box

  // The border's colour, or null for the foreground at half strength.
  getBorderColor() as Color or Null

  // The edges a bordered box draws its border along: every one ("all"), one
  // ("top", "bottom", "left", "right"), or a pair ("top-bottom",
  // "left-right").
  borderEdges(value as "all" or "top" or "bottom" or "left" or "right" or "top-bottom" or "left-right") as Box

  // The edges a bordered box draws its border along.
  getBorderEdges() as "all" or "top" or "bottom" or "left" or "right" or "top-bottom" or "left-right"
}

// A push button: the user clicks it (or presses Enter or Space on it) to act.
class Button is Widget {
  // Makes a button with a caption.
  construct new()

  // Makes a button with a caption.
  construct new(label as String)

  // Sets the button's look: "standard", "ghost", "tool", "icon" or
  // "iconLabel". A look's own face (padding, border, hover) applies unless
  // the caller has set that property; set the look before the caption and the
  // glyph.
  look as "standard" or "ghost" or "tool" or "icon" or "iconLabel"

  // Sets the button's look: "standard", "ghost", "tool", "icon" or
  // "iconLabel". A look's own face (padding, border, hover) applies unless
  // the caller has set that property; set the look before the caption and the
  // glyph.
  look=(value as "standard" or "ghost" or "tool" or "icon" or "iconLabel")

  // The glyph the button shows ("" for none). In the `tool` look it is the
  // borderless icon face; `icon` and `iconLabel` are the glyph's own looks; a
  // `standard` button shows it before its caption.
  iconName as String

  // The glyph the button shows ("" for none). In the `tool` look it is the
  // borderless icon face; `icon` and `iconLabel` are the glyph's own looks; a
  // `standard` button shows it before its caption.
  iconName=(value as String)

  // Makes the button its window's default button: Enter presses it when
  // nothing else took the key (a button or a multi-line field with the focus
  // keeps its own Enter). One per window; the first one wins.
  defaultButton as Bool

  // Makes the button its window's default button: Enter presses it when
  // nothing else took the key (a button or a multi-line field with the focus
  // keeps its own Enter). One per window; the first one wins.
  defaultButton=(value as Bool)

  // Makes the button its window's cancel button: Escape presses it when
  // nothing else took the key. One per window; the first one wins.
  cancelButton as Bool

  // Makes the button its window's cancel button: Escape presses it when
  // nothing else took the key. One per window; the first one wins.
  cancelButton=(value as Bool)

  // Sets the glyph's size in pixels (the look's own size by default).
  iconSize as Num or Null

  // Sets the glyph's size in pixels (the look's own size by default).
  iconSize=(value as Num or Null)

  // The keyboard shortcut that runs the same command, as display text ("F5",
  // "Ctrl+Shift+F8") — derive it from the app's keymap rather than writing it
  // by hand. The tooltip reads "Start (F5)"; the accessible name stays the
  // bare label. A hint only: the key is bound by the keymap.
  shortcut as String or Null

  // The keyboard shortcut that runs the same command, as display text ("F5",
  // "Ctrl+Shift+F8") — derive it from the app's keymap rather than writing it
  // by hand. The tooltip reads "Start (F5)"; the accessible name stays the
  // bare label. A hint only: the key is bound by the keymap.
  shortcut=(value as String or Null)

  // Pressing the button (click, Enter, Space or Down) opens this menu's
  // items, anchored under it; pressing it again closes it. The menu is live:
  // bind its items' state, or fill it from its `onOpen`, and the open menu
  // shows the change. An icon-only tool button gets the renderer's corner
  // caret; a labeled one (a menubar's File, Help) draws no arrow.
  menu as Menu or Null

  // Pressing the button (click, Enter, Space or Down) opens this menu's
  // items, anchored under it; pressing it again closes it. The menu is live:
  // bind its items' state, or fill it from its `onOpen`, and the open menu
  // shows the change. An icon-only tool button gets the renderer's corner
  // caret; a labeled one (a menubar's File, Help) draws no arrow.
  menu=(value as Menu)

  // A LABELED menu button that picks a value ("Run: Form1", a configuration):
  // the renderer draws a caret after the label, in right padding this
  // reserves. Pair with `.menu(…)`. An icon-only menu button needs no call
  // (its corner caret is automatic), and a menubar item (File, Help) stays
  // without one. `dropdown(false)` takes it back off, restoring the right
  // padding the button had before.
  dropdown as Bool

  // A LABELED menu button that picks a value ("Run: Form1", a configuration):
  // the renderer draws a caret after the label, in right padding this
  // reserves. Pair with `.menu(…)`. An icon-only menu button needs no call
  // (its corner caret is automatic), and a menubar item (File, Help) stays
  // without one. `dropdown(false)` takes it back off, restoring the right
  // padding the button had before.
  dropdown=(value as Bool)

  // Sets the button's look: "standard", "ghost", "tool", "icon" or
  // "iconLabel". A look's own face (padding, border, hover) applies unless
  // the caller has set that property; set the look before the caption and the
  // glyph.
  look(value as "standard" or "ghost" or "tool" or "icon" or "iconLabel") as Button

  // The button's look.
  getLook() as "standard" or "ghost" or "tool" or "icon" or "iconLabel"

  // The glyph the button shows ("" for none). In the `tool` look it is the
  // borderless icon face; `icon` and `iconLabel` are the glyph's own looks; a
  // `standard` button shows it before its caption.
  iconName(name as String) as Button

  // Makes the button its window's default button: Enter presses it when
  // nothing else took the key (a button or a multi-line field with the focus
  // keeps its own Enter). One per window; the first one wins.
  defaultButton(on as Bool) as Button

  // Whether Enter presses the button (`defaultButton`).
  isDefaultButton() as Bool

  // Makes the button its window's cancel button: Escape presses it when
  // nothing else took the key. One per window; the first one wins.
  cancelButton(on as Bool) as Button

  // Whether Escape presses the button (`cancelButton`).
  isCancelButton() as Bool

  // The glyph it shows ("" for none).
  getIconName() as String

  // Sets the glyph's size in pixels (the look's own size by default).
  iconSize() as Button

  // Sets the glyph's size in pixels (the look's own size by default).
  iconSize(px as Num) as Button

  // The glyph's size in pixels, or null where the look's own size applies.
  getIconSize() as Num or Null

  // Puts a glyph on the button. A `tool` button takes the 24×22 icon face; a
  // `standard` one becomes a tinted row of the glyph and `label`.
  icon(name as String) as Button

  // Puts a glyph on the button. A `tool` button takes the 24×22 icon face; a
  // `standard` one becomes a tinted row of the glyph and `label`.
  icon(name as String, label as String) as Button

  // The keyboard shortcut that runs the same command, as display text ("F5",
  // "Ctrl+Shift+F8") — derive it from the app's keymap rather than writing it
  // by hand. The tooltip reads "Start (F5)"; the accessible name stays the
  // bare label. A hint only: the key is bound by the keymap.
  shortcut() as Button

  // The keyboard shortcut that runs the same command, as display text ("F5",
  // "Ctrl+Shift+F8") — derive it from the app's keymap rather than writing it
  // by hand. The tooltip reads "Start (F5)"; the accessible name stays the
  // bare label. A hint only: the key is bound by the keymap.
  shortcut(hint as String) as Button

  // The keyboard shortcut hint the tooltip shows, or null for none.
  getShortcut() as String or Null

  // Pressing the button (click, Enter, Space or Down) opens this menu's
  // items, anchored under it; pressing it again closes it. The menu is live:
  // bind its items' state, or fill it from its `onOpen`, and the open menu
  // shows the change. An icon-only tool button gets the renderer's corner
  // caret; a labeled one (a menubar's File, Help) draws no arrow.
  menu(menu as Menu) as Button

  // The menu the button opens, or null.
  getMenu() as Menu or Null

  // A LABELED menu button that picks a value ("Run: Form1", a configuration):
  // the renderer draws a caret after the label, in right padding this
  // reserves. Pair with `.menu(…)`. An icon-only menu button needs no call
  // (its corner caret is automatic), and a menubar item (File, Help) stays
  // without one. `dropdown(false)` takes it back off, restoring the right
  // padding the button had before.
  dropdown() as Button

  // A LABELED menu button that picks a value ("Run: Form1", a configuration):
  // the renderer draws a caret after the label, in right padding this
  // reserves. Pair with `.menu(…)`. An icon-only menu button needs no call
  // (its corner caret is automatic), and a menubar item (File, Help) stays
  // without one. `dropdown(false)` takes it back off, restoring the right
  // padding the button had before.
  dropdown(on as Bool) as Button

  // Whether the button draws a caret after its label (`dropdown`).
  isDropdown() as Bool

  // An icon menu button whose glyph already says "menu" (a ⋯) draws no corner
  // caret.
  noMenuCaret() as Button

  // Sets what the button does in a form: "button" (nothing more), "submit" or
  // "reset".
  type(value as "button" or "submit" or "reset") as Button

  // What the button does in a form: "button", "submit" or "reset".
  getType() as "button" or "submit" or "reset"

  // Gives the button the tinted face of a secondary action.
  tint() as Button

  // Adds a primary/default action or mobile sizing to the standard face.
  // `primary` gives the accent face and registers the window's Enter action;
  // focused buttons and multiline editors keep their own Enter behavior.
  // Chain `defaultButton(false)` for the accent face alone.
  dialog() as Button

  // Adds a primary/default action or mobile sizing to the standard face.
  // `primary` gives the accent face and registers the window's Enter action;
  // focused buttons and multiline editors keep their own Enter behavior.
  // Chain `defaultButton(false)` for the accent face alone.
  dialog(opts as DialogButtonOptions) as Button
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
  checked=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Turns it on (true) or off (false).
  checked(value as Bool) as CheckControl

  // Whether it is on.
  isChecked() as Bool

  // Follows a signal with whether it is on.
  bindChecked(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as CheckControl

  // Links checked both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkChecked(cell as Signal(of Bool)) as CheckControl

  // The user turned it on or off.
  onChange(fn as Fn(CheckControlChangeEvent))
}

// The base of Input and TextArea: an editable text value, with its editing
// events.
class TextControl is Widget {
  // Sets the text in the field (a dropped field starts empty).
  value as String

  // Sets the text in the field (a dropped field starts empty).
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets the grey text shown while the field is empty.
  placeholder as String

  // Sets the grey text shown while the field is empty.
  placeholder=(value as String)

  // Sets the most characters the field takes (0: no limit).
  maxLen as Num

  // Sets the most characters the field takes (0: no limit).
  maxLen=(value as Num)

  // Sets whether the browser may offer earlier entries: "on" or "off".
  autocomplete as "on" or "off" or Null

  // Sets whether the browser may offer earlier entries: "on" or "off".
  autocomplete=(value as "on" or "off" or Null)

  // Sets what an on-screen keyboard capitalizes: "none", "sentences", "words"
  // or "characters".
  autocapitalize as "none" or "sentences" or "words" or "characters" or Null

  // Sets what an on-screen keyboard capitalizes: "none", "sentences", "words"
  // or "characters".
  autocapitalize=(value as "none" or "sentences" or "words" or "characters" or Null)

  // Sets whether an on-screen keyboard may replace words it thinks are
  // misspelled. Turn it off where text must arrive exactly as typed: a
  // command, a path, an address, code. A password field never autocorrects.
  autocorrect as Bool or Null

  // Sets whether an on-screen keyboard may replace words it thinks are
  // misspelled. Turn it off where text must arrive exactly as typed: a
  // command, a path, an address, code. A password field never autocorrects.
  autocorrect=(value as Bool or Null)

  // Sets whether misspelled words are underlined.
  spellcheck as Bool or Null

  // Sets whether misspelled words are underlined.
  spellcheck=(value as Bool or Null)

  // Makes the text read-only (or, given false, editable again).
  readOnly as Bool

  // Makes the text read-only (or, given false, editable again).
  readOnly=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Sets the on-screen keyboard to use ("numeric").
  inputMode as String or Null

  // Sets the on-screen keyboard to use ("numeric").
  inputMode=(value as "numeric" or Null)

  // Sets the text in the field (a dropped field starts empty).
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
  autocomplete() as TextControl

  // Sets whether the browser may offer earlier entries: "on" or "off".
  autocomplete(value as "on" or "off") as TextControl

  // Whether the browser may offer earlier entries, or null where the field
  // never said.
  getAutocomplete() as "on" or "off" or Null

  // Sets what an on-screen keyboard capitalizes: "none", "sentences", "words"
  // or "characters".
  autocapitalize() as TextControl

  // Sets what an on-screen keyboard capitalizes: "none", "sentences", "words"
  // or "characters".
  autocapitalize(value as "none" or "sentences" or "words" or "characters") as TextControl

  // What an on-screen keyboard capitalizes, or null where the field never
  // said.
  getAutocapitalize() as "none" or "sentences" or "words" or "characters" or Null

  // Sets whether an on-screen keyboard may replace words it thinks are
  // misspelled. Turn it off where text must arrive exactly as typed: a
  // command, a path, an address, code. A password field never autocorrects.
  autocorrect() as TextControl

  // Sets whether an on-screen keyboard may replace words it thinks are
  // misspelled. Turn it off where text must arrive exactly as typed: a
  // command, a path, an address, code. A password field never autocorrects.
  autocorrect(value as Bool) as TextControl

  // Whether an on-screen keyboard may replace words, or null where the field
  // never said.
  getAutocorrect() as Bool or Null

  // Sets whether misspelled words are underlined.
  spellcheck() as TextControl

  // Sets whether misspelled words are underlined.
  spellcheck(value as Bool) as TextControl

  // Whether misspelled words are underlined, or null where the field never
  // said.
  isSpellcheck() as Bool or Null

  // Makes the text read-only (or, given false, editable again).
  readOnly() as TextControl

  // Makes the text read-only (or, given false, editable again).
  readOnly(value as Bool) as TextControl

  // Whether the text is read-only.
  isReadOnly() as Bool

  // Sets the on-screen keyboard to use ("numeric").
  inputMode() as TextControl

  // Sets the on-screen keyboard to use ("numeric").
  inputMode(value as "numeric") as TextControl

  // The on-screen keyboard the field asks for ("numeric"), or null for the
  // usual one.
  getInputMode() as String or Null

  // Follows a signal with the text in the field.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as TextControl

  // Follows a signal with whether the text is read-only.
  bindReadOnly(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as TextControl

  // The selected characters, from and to (null when the field has no focus).
  getSelection() as TextRange or Null

  // Selects the characters from start up to end.
  setSelectionRange(start as Num, end as Num) as TextControl

  // Sets the text to value and selects from start up to end, as the user's
  // input (onInput hears it). A field the renderer edits natively (the DOM's)
  // does not keep it in its own undo history.
  editValue(value as String, start as Num) as TextControl

  // Sets the text to value and selects from start up to end, as the user's
  // input (onInput hears it). A field the renderer edits natively (the DOM's)
  // does not keep it in its own undo history.
  editValue(value as String, start as Num, end as Num) as TextControl

  // Empties the field.
  clearValue() as TextControl

  // Empties the field (the same as clearValue).
  clear() as TextControl

  // Gives the field the focus when it is shown.
  autofocus() as TextControl

  // Selects all of the text.
  selectAll() as TextControl

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Value writes the cell.
  linkValue(cell as Signal(of String)) as TextControl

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

  // A changed user value commits on Enter in Input, or on focus loss in Input
  // or TextArea.
  onCommit(fn as Fn(TextControlCommitEvent))

  // The field lost the focus: its text.
  onBlurValue(fn as Fn(TextControlBlurValueEvent))
}

// A form row: a fixed-width, right-aligned label beside one or more controls.
class FormRow is Widget {
  // Makes a row of `labelText` beside the control (or controls).
  construct new()

  // Makes a row of `labelText` beside the control (or controls).
  construct new(labelText as String)

  // Makes a row of `labelText` beside the control (or controls).
  construct new(labelText as String, control as WidgetNode or List(of WidgetNode))

  // Makes a row of `labelText` beside the control (or controls).
  construct new(labelText as String, control as WidgetNode or List(of WidgetNode), opts as FormRowOptions)

  // The row's label, for styling it.
  labelWidget as Text // read-only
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

  // The list (under its header, if it has one).
  list as Widget // read-only

  // The detail (under its header, if it has one).
  detail as Widget // read-only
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

  // Sets an outline round the border: colour, width, how far out (negative is
  // inside), pattern. For focus, use `focusRing()`.
  outline(color as Color) as Style

  // Sets an outline round the border: colour, width, how far out (negative is
  // inside), pattern. For focus, use `focusRing()`.
  outline(color as Color, width as Num) as Style

  // Sets an outline round the border: colour, width, how far out (negative is
  // inside), pattern. For focus, use `focusRing()`.
  outline(color as Color, width as Num, offset as Num) as Style

  // Sets an outline round the border: colour, width, how far out (negative is
  // inside), pattern. For focus, use `focusRing()`.
  outline(color as Color, width as Num, offset as Num, pattern as "solid" or "dashed" or "dotted") as Style

  // Draws the desktop's focus ring: a dashed accent rectangle a pixel inside
  // the border ("inside", the default), round the outside of a control too
  // small to hold one ("outside"), or none, for a focus stop that shows its
  // focus another way ("none"). Every focus stop uses it, so focus looks the
  // same everywhere; give a focus state no `outline` of its own.
  focusRing() as Style

  // Draws the desktop's focus ring: a dashed accent rectangle a pixel inside
  // the border ("inside", the default), round the outside of a control too
  // small to hold one ("outside"), or none, for a focus stop that shows its
  // focus another way ("none"). Every focus stop uses it, so focus looks the
  // same everywhere; give a focus state no `outline` of its own.
  focusRing(placement as "inside" or "outside" or "none") as Style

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
  cursor(value as "default" or "pointer" or "text" or "grab" or "grabbing" or "move" or "cell" or "copy" or "crosshair" or "not-allowed" or "none" or "zoom-in" or "zoom-out" or "col-resize" or "row-resize" or "ew-resize" or "ns-resize" or "nesw-resize" or "nwse-resize") as Style
}

// A search box: a magnifier, a bare text field and a clear button. It keeps
// its own text (`value`); `onInput` reports every change, the clear button's
// included.
class SearchField is Widget {
  // An empty search box; `placeholder` is its hint (default "Find"), and
  // `magnifier: false` leaves its magnifier out.
  construct new()

  // An empty search box; `placeholder` is its hint (default "Find"), and
  // `magnifier: false` leaves its magnifier out.
  construct new(opts as SearchFieldOptions)

  // The colour of a one-pixel frame around the box (null: no frame), for a
  // box that stands on a bar of its own colour (a toolbar).
  borderColor as Color or Null

  // The colour of a one-pixel frame around the box (null: no frame), for a
  // box that stands on a bar of its own colour (a toolbar).
  borderColor=(value as Color or Null)

  // Sets the text (without reporting it).
  value as String

  // Sets the text (without reporting it).
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The hint shown while it is empty (and its accessible name).
  placeholder as String

  // The hint shown while it is empty (and its accessible name).
  placeholder=(value as String)

  // Turns the browser's spell checking on or off.
  spellcheck as Bool or Null

  // Turns the browser's spell checking on or off.
  spellcheck=(value as Bool or Null)

  // The colour of a one-pixel frame around the box (null: no frame), for a
  // box that stands on a bar of its own colour (a toolbar).
  borderColor() as SearchField

  // The colour of a one-pixel frame around the box (null: no frame), for a
  // box that stands on a bar of its own colour (a toolbar).
  borderColor(value as Color) as SearchField

  // The frame colour chosen with `borderColor`, or null.
  getBorderColor() as Color or Null

  // Sets the text (without reporting it).
  value(text as String) as SearchField

  // The text in the box.
  getValue() as String

  // Follows a signal of the text (see `value`). Pair it with `onInput` to
  // keep the signal following the user.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as SearchField

  // The hint shown while it is empty (and its accessible name).
  placeholder(text as String) as SearchField

  // The hint shown while it is empty.
  getPlaceholder() as String

  // Turns the browser's spell checking on or off.
  spellcheck() as SearchField

  // Turns the browser's spell checking on or off.
  spellcheck(value as Bool) as SearchField

  // Whether the browser checks the spelling, or null where the box never
  // said.
  isSpellcheck() as Bool or Null

  // A widget after the clear button (a count, a filter menu).
  trailing(widget as Widget) as SearchField

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Input writes the cell.
  linkValue(cell as Signal(of String)) as SearchField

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

// Empty space that grows to push its neighbours apart in a row or column.
class Spacer is Widget {
  // Makes a spacer.
  construct new()
}

// A tab control: a strip of tabs over the pages they show, one widget.
class TabbedPane is Widget {
  // Makes a strip of the tabs `options`, the first selected, over their empty
  // pages.
  construct new()

  // Makes a strip of the tabs `options`, the first selected, over their empty
  // pages.
  construct new(options as List(of TabOption))

  // Makes a strip of the tabs `options`, the first selected, over their empty
  // pages.
  construct new(options as List(of TabOption), opts as TabsOptions)

  // The tabs.
  strip as Box // read-only

  // The pages: a column that claims the remaining space and may shrink below
  // its content; framed when the tabs are connected.
  panes as Box // read-only

  // Replaces the tabs with one per label (its value is the label). The
  // selected tab stays when a label still carries its value, else the first
  // is selected.
  tabLabels as List(of String)

  // Replaces the tabs with one per label (its value is the label). The
  // selected tab stays when a label still carries its value, else the first
  // is selected.
  tabLabels=(value as List(of String))

  // The note shown while it has no tabs ("" shows none).
  empty as String

  // The note shown while it has no tabs ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Selects the tab whose value is `value` (in a designer, the page shown);
  // "" selects the first.
  value as String

  // Selects the tab whose value is `value` (in a designer, the page shown);
  // "" selects the first.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Replaces the tabs with one per label (its value is the label). The
  // selected tab stays when a label still carries its value, else the first
  // is selected.
  tabLabels(labels as List(of String)) as TabbedPane

  // The tabs' labels, in order.
  getTabLabels() as List(of String)

  // The note shown while it has no tabs ("" shows none).
  empty(text as String) as TabbedPane

  // The note shown while it has no tabs.
  getEmpty() as String

  // Follows a signal of the note shown while it has no tabs (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as TabbedPane

  // Adds `widget` as the page of tab `value`, shown while that tab is
  // selected.
  pane(value as String, widget as Widget) as TabbedPane

  // Selects the tab whose value is `value` (in a designer, the page shown);
  // "" selects the first.
  value(value as String) as TabbedPane

  // The selected tab's value.
  getValue() as String

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as TabbedPane

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as TabbedPane

  // Runs when the user selects another tab, with its value.
  onChange(fn as Fn(TabbedPaneChangeEvent))
}

// A table of rows and cells: `head()` and `body()` give its two sections,
// `row()` adds a row to one, and `cell(text)` / `headerCell(text)` add a cell
// to a row. Every part is a widget, styled like any other.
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

// A text field for several lines.
class TextArea is TextControl {
  // Makes an empty text area.
  construct new()

  // Sets how many lines tall the area is.
  rows as Num or Null

  // Sets how many lines tall the area is.
  rows=(value as Num or Null)

  // Grows the area with its text, up to maxRows lines.
  autoGrow as Num or Null

  // Grows the area with its text, up to maxRows lines.
  autoGrow=(value as Num)

  // Sets which way the user can resize the area: "both", "horizontal",
  // "vertical" or "none".
  resizable as "both" or "horizontal" or "vertical" or "none" or Null

  // Sets which way the user can resize the area: "both", "horizontal",
  // "vertical" or "none".
  resizable=(value as "both" or "horizontal" or "vertical" or "none" or Null)

  // Draws ruled lines behind the text, like a note pad.
  ruledNote() as TextArea

  // Sets how many lines tall the area is.
  rows() as TextArea

  // Sets how many lines tall the area is.
  rows(value as Num) as TextArea

  // How many lines tall the area is, or null where its height is not set in
  // lines.
  getRows() as Num or Null

  // Grows the area with its text, up to maxRows lines.
  autoGrow() as TextArea

  // Grows the area with its text, up to maxRows lines.
  autoGrow(maxRows as Num) as TextArea

  // How many lines the area grows to with its text, or null where it does not
  // grow.
  getAutoGrow() as Num or Null

  // Sets which way the user can resize the area: "both", "horizontal",
  // "vertical" or "none".
  resizable() as TextArea

  // Sets which way the user can resize the area: "both", "horizontal",
  // "vertical" or "none".
  resizable(mode as "both" or "horizontal" or "vertical" or "none") as TextArea

  // Which way the user can resize the area, or null where it never said.
  getResizable() as "both" or "horizontal" or "vertical" or "none" or Null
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
  title as String

  // Sets the title in the window's titlebar (null: its name).
  title=(value as String or Null)

  // Sets the page every print from this window starts from: its content's
  // `print()`, `printContent()` and `Printer.print`. Options a print gives
  // win over it.
  pageSetup as PageSetup

  // Sets the page every print from this window starts from: its content's
  // `print()`, `printContent()` and `Printer.print`. Options a print gives
  // win over it.
  pageSetup=(value as PageSetup)

  // Gives the window an undo history (null takes it away): the History
  // command and panel show its steps, and Undo and Redo act on it when
  // nothing focused (a field, an editor, the window's own edit operations)
  // takes them.
  undoHistory as UndoHistory or Null

  // Gives the window an undo history (null takes it away): the History
  // command and panel show its steps, and Undo and Redo act on it when
  // nothing focused (a field, an editor, the window's own edit operations)
  // takes them.
  undoHistory=(value as UndoHistory or Null)

  // Sets the commands the title palette lists, in order: command ids, and
  // "separator" for a rule between groups. An id the window has no command
  // for is skipped when the palette is drawn.
  titleCommands as List(of String)

  // Sets the commands the title palette lists, in order: command ids, and
  // "separator" for a rule between groups. An id the window has no command
  // for is skipped when the palette is drawn.
  titleCommands=(value as List(of String))

  // Shows (true, the default) or hides (false) the toolbar for the app's own
  // reasons — a full-window mode, say — without touching the user's Hide
  // Toolbar choice. Its commands keep their keys while it is hidden.
  toolbarVisible as Bool

  // Shows (true, the default) or hides (false) the toolbar for the app's own
  // reasons — a full-window mode, say — without touching the user's Hide
  // Toolbar choice. Its commands keep their keys while it is hidden.
  toolbarVisible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Where the window opens when no explicit position is set: `"auto"`
  // (cascade, the default) or `"center"` (centred on the desktop).
  startPosition as "auto" or "center"

  // Where the window opens when no explicit position is set: `"auto"`
  // (cascade, the default) or `"center"` (centred on the desktop).
  startPosition=(value as "auto" or "center")

  // Names the widget that receives keyboard focus when this window opens
  // (`null` leaves the default rule in charge: for dialogs, the first text
  // field or the default button; for ordinary windows, nothing).
  initialFocus as Widget or Null

  // Names the widget that receives keyboard focus when this window opens
  // (`null` leaves the default rule in charge: for dialogs, the first text
  // field or the default button; for ordinary windows, nothing).
  initialFocus=(value as Widget or Null)

  // Releases the keys still held down when the window stops being the active
  // one or the page loses focus: each gets its key-up, from the widget it
  // went down in. The real release goes to another window, or nowhere, so a
  // game would otherwise keep the key held for ever (SDL does the same when a
  // window loses the keyboard). Off unless asked.
  releaseKeysWhenInactive as Bool

  // Releases the keys still held down when the window stops being the active
  // one or the page loses focus: each gets its key-up, from the widget it
  // went down in. The real release goes to another window, or nowhere, so a
  // game would otherwise keep the key held for ever (SDL does the same when a
  // window loses the keyboard). Off unless asked.
  releaseKeysWhenInactive=(value as Bool)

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
  // showing. The content is released (disposed) once the print has ended, or
  // at the next print on a renderer that cannot tell when it ends.
  printContent(content as WidgetNode) as Window

  // Prints `content` without ever showing it — a report, a listing, pages
  // composed only for paper — on this window's page setup. The window must be
  // showing. The content is released (disposed) once the print has ended, or
  // at the next print on a renderer that cannot tell when it ends.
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

  // Adds a command to the window: its key chords run it (again on every
  // repeat of a held key) while the window has the focus, and the title
  // palette and menus can list it. A plain key yields to a text field or a
  // control that uses the key itself, like a slider's arrows. When two
  // commands share a chord, the first enabled one added wins. Throws when the
  // window already has a command with the same id. Commands added while a
  // view is built leave with that view's content generation (the window
  // system's own commands stay).
  addCommand(command as Command) as Window

  // Takes the command with this id off the window, and its keys with it.
  removeCommand(id as String) as Window

  // The window's commands in the order they were added.
  commands() as List(of Command)

  // The command with this id, or null.
  command(id as String) as Command or Null

  // Gives the window an undo history (null takes it away): the History
  // command and panel show its steps, and Undo and Redo act on it when
  // nothing focused (a field, an editor, the window's own edit operations)
  // takes them.
  undoHistory() as Window

  // Gives the window an undo history (null takes it away): the History
  // command and panel show its steps, and Undo and Redo act on it when
  // nothing focused (a field, an editor, the window's own edit operations)
  // takes them.
  undoHistory(value as UndoHistory) as Window

  // The window's undo history, or null (a reactive read).
  getUndoHistory() as UndoHistory or Null

  // Sets the commands the title palette lists, in order: command ids, and
  // "separator" for a rule between groups. An id the window has no command
  // for is skipped when the palette is drawn.
  titleCommands(entries as List(of String)) as Window

  // The command ids and separators the title palette lists.
  getTitleCommands() as List(of String)

  // Gives the window a toolbar: `defaults` is the app's arrangement — command
  // ids, toolbar item ids, "separator", "space" and "flexible-space" — and
  // `options.id` names the toolbar, so the user's own arrangement of it is
  // saved for the app. An id the window has no command or item for is left
  // out until it has one. The toolbar is drawn only while it shows a command
  // or an item and the user has not hidden it.
  toolbar(defaults as List(of String), options as WindowToolbarOptions) as Window

  // Offers a widget for the toolbar under the item's id, for the arrangement
  // to name. An item with the same id is replaced. Items added while a view
  // is built leave with that view's content generation.
  addToolbarItem(item as ToolbarItem) as Window

  // The toolbar items the window offers, in the order they were added.
  toolbarItems() as List(of ToolbarItem)

  // What the toolbar shows, in order: the user's arrangement or the app's
  // default, less any id the window has no command or item for. Empty when
  // the window has no toolbar.
  toolbarEntries() as List(of String)

  // Sets the user's arrangement of the toolbar and saves it (null: back to
  // the app's default).
  setToolbarEntries() as Window

  // Sets the user's arrangement of the toolbar and saves it (null: back to
  // the app's default).
  setToolbarEntries(entries as List(of String)) as Window

  // The user's saved arrangement of the toolbar, or null where it follows the
  // app's default.
  getToolbarEntries() as List(of String) or Null

  // How the toolbar's command buttons look: "icons" or "icons-and-text".
  toolbarLabels() as "icons" or "icons-and-text"

  // Sets how the toolbar's command buttons look and saves it (null: back to
  // the app's default).
  setToolbarLabels() as Window

  // Sets how the toolbar's command buttons look and saves it (null: back to
  // the app's default).
  setToolbarLabels(labels as "icons" or "icons-and-text") as Window

  // The user's saved look of the toolbar's buttons, or null where it follows
  // the app's default.
  getToolbarLabels() as "icons" or "icons-and-text" or Null

  // Whether the user has hidden the toolbar.
  toolbarHidden() as Bool

  // Hides (true) or shows (false) the toolbar and saves it (null: back to
  // shown).
  setToolbarHidden() as Window

  // Hides (true) or shows (false) the toolbar and saves it (null: back to
  // shown).
  setToolbarHidden(hidden as Bool) as Window

  // Whether the user saved the toolbar hidden, or null where it follows the
  // default (shown).
  isToolbarHidden() as Bool or Null

  // Shows (true, the default) or hides (false) the toolbar for the app's own
  // reasons — a full-window mode, say — without touching the user's Hide
  // Toolbar choice. Its commands keep their keys while it is hidden.
  toolbarVisible(visible as Bool) as Window

  // Whether the app shows the toolbar (`toolbarVisible`), apart from the
  // user's own Hide Toolbar.
  isToolbarVisible() as Bool

  // `toolbarVisible()` that follows a signal: the toolbar shows while it
  // reads true.
  bindToolbarVisible(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Window

  // Adds a search to the window's Command Palette: a query that starts with
  // its prefix searches its items instead of the commands, and a pick reports
  // the item's id. A search whose prefix is empty takes every plain query,
  // and the commands are typed after `>`. Searches added while a view is
  // built leave with that view's content generation.
  addPaletteSearch(search as PaletteSearch) as Window

  // Opens the window's Command Palette: its commands, the curated ones first,
  // searchable as you type. It hangs under the title ("title") or from the
  // top of the window's content ("center", the default); a query opens it
  // with that text typed. The window must be showing.
  openCommandPalette() as Window

  // Opens the window's Command Palette: its commands, the curated ones first,
  // searchable as you type. It hangs under the title ("title") or from the
  // top of the window's content ("center", the default); a query opens it
  // with that text typed. The window must be showing.
  openCommandPalette(options as CommandPaletteOpenOptions) as Window

  // Loads the window: its Load handlers run, once, one after another, each
  // finishing (an async one included) before the next. `arg` is what they get
  // (showDialog's argument). Settles when the last has finished; a failing
  // handler fails the load ("Load failed"), and the ones after it do not run.
  load() as Window

  // Loads the window: its Load handlers run, once, one after another, each
  // finishing (an async one included) before the next. `arg` is what they get
  // (showDialog's argument). Settles when the last has finished; a failing
  // handler fails the load ("Load failed"), and the ones after it do not run.
  load(arg as Any) as Window

  // Whether the window is loaded (its Load has run and it is not closed).
  isLoaded() as Bool

  // Shows the window, loading it first: it appears once its Load has
  // finished, and the call settles once it is on the desktop, so the code
  // after it finds the window's controls there. With no Load handlers it
  // presents synchronously. A Load that fails leaves it unshown, and the call
  // fails too; one that closes the window shows nothing. Called from inside
  // its own Load, it shows the window at once.
  show() as Window

  // Loads the window with `arg`, shows it as a dialog and waits: the answer
  // is what `close(result)` passed — null when the user closed it. It is a
  // sheet on the caller's window when reachable, else a screen modal; on
  // mobile, a screen modal.
  showDialog() as Any

  // Loads the window with `arg`, shows it as a dialog and waits: the answer
  // is what `close(result)` passed — null when the user closed it. It is a
  // sheet on the caller's window when reachable, else a screen modal; on
  // mobile, a screen modal.
  showDialog(arg as Any) as Any

  // Whether the window is shown as a dialog: from showDialog until it closes.
  isDialog() as Bool

  // Hides the window. It stays loaded: its controls keep their values.
  hide() as Window

  // Closes the window programmatically: its Unload handlers run, one after
  // another, each finishing (an async one included) before the next, then its
  // window leaves the desktop (a dialog's sheet slides away). A dialog's
  // `showDialog` answers `result` (null when none is given). Never asks about
  // unsaved changes. A failing handler does not stop later handlers or the
  // close, and the call fails afterwards ("Unload failed"). Called from
  // inside its own Unload, it answers at once.
  close() as Window

  // Closes the window programmatically: its Unload handlers run, one after
  // another, each finishing (an async one included) before the next, then its
  // window leaves the desktop (a dialog's sheet slides away). A dialog's
  // `showDialog` answers `result` (null when none is given). Never asks about
  // unsaved changes. A failing handler does not stop later handlers or the
  // close, and the call fails afterwards ("Unload failed"). Called from
  // inside its own Unload, it answers at once.
  close(result as Any) as Window

  // Where the window opens when no explicit position is set: `"auto"`
  // (cascade, the default) or `"center"` (centred on the desktop).
  startPosition(position as "auto" or "center") as Window

  // Where the window opens when no explicit position is set (`"auto"` or
  // `"center"`).
  getStartPosition() as "auto" or "center"

  // Names the widget that receives keyboard focus when this window opens
  // (`null` leaves the default rule in charge: for dialogs, the first text
  // field or the default button; for ordinary windows, nothing).
  initialFocus() as Window

  // Names the widget that receives keyboard focus when this window opens
  // (`null` leaves the default rule in charge: for dialogs, the first text
  // field or the default button; for ordinary windows, nothing).
  initialFocus(widget as Widget) as Window

  // The widget named to receive keyboard focus when this window opens, or
  // null.
  getInitialFocus() as Widget or Null

  // Releases the keys still held down when the window stops being the active
  // one or the page loses focus: each gets its key-up, from the widget it
  // went down in. The real release goes to another window, or nowhere, so a
  // game would otherwise keep the key held for ever (SDL does the same when a
  // window loses the keyboard). Off unless asked.
  releaseKeysWhenInactive() as Window

  // Releases the keys still held down when the window stops being the active
  // one or the page loses focus: each gets its key-up, from the widget it
  // went down in. The real release goes to another window, or nowhere, so a
  // game would otherwise keep the key held for ever (SDL does the same when a
  // window loses the keyboard). Off unless asked.
  releaseKeysWhenInactive(on as Bool) as Window

  // Whether the window lets go of held keys when it stops being the active
  // one.
  isReleaseKeysWhenInactive() as Bool

  // Whether the window is showing on the desktop. Read in a computed or an
  // effect, it is followed: the computed runs again when the window shows or
  // hides.
  isShowing() as Bool

  // Whether nobody can see the window: minimized, on another virtual desktop,
  // hidden, or not shown yet. The toolkit's version of xdg-toplevel's
  // `suspended` state, for work the DISPLAY does not already pace — a
  // simulation tick, a poll, a self-paced render worker. A display-paced
  // worker surface needs nothing here: its frame callbacks simply stop
  // (`Canvas.onWorkerFrameDue`). Followed like `isShowing`.
  isSuspended() as Bool

  // The window's name: unique among the program's windows, and what it is
  // found by.
  name() as String

  // The window's label: how lists of windows (the taskbar's, Butler's) name
  // it.
  label() as String

  // The id of the app the window belongs to, or null for one no app owns.
  app() as String or Null

  // Whether the user can close the window (it has a close button).
  canClose() as Bool

  // Whether the user can minimize the window.
  canMinimize() as Bool

  // Whether the user can maximize the window.
  canMaximize() as Bool

  // The window's icon: a `px-` glyph name, or null for its app's.
  icon() as String or Null

  // What the window's taskbar button says, or null for its title.
  taskLabel() as String or Null

  // Whether the window is asking for attention (its taskbar button pulses).
  attention() as Bool

  // Whether the window is maximized.
  isMaximized() as Bool

  // The window frame's place and size on the desktop, in pixels.
  frame() as WindowFrameRect

  // Sets the key the desktop remembers the window's place and size under
  // (null: the window's name). Windows that share a key reopen where the last
  // one was.
  setGeometryPersistenceKey() as Window

  // Sets the key the desktop remembers the window's place and size under
  // (null: the window's name). Windows that share a key reopen where the last
  // one was.
  setGeometryPersistenceKey(key as String) as Window

  // The key the desktop remembers the window's place and size under, or null
  // for the window's name.
  getGeometryPersistenceKey() as String or Null

  // Whether this is the window the user is working in.
  isActive() as Bool

  // Whether the window was closed (a window not yet shown is not).
  isClosed() as Bool

  // Whether the window is minimized to the taskbar.
  isMinimized() as Bool

  // Sets the frame's height in pixels, keeping its width.
  setHeight(height as Num) as Window

  // Moves the frame's top-left corner to left, top, sliding there over
  // durationMs (0: at once).
  moveTo(left as Num, top as Num)

  // Moves the frame's top-left corner to left, top, sliding there over
  // durationMs (0: at once).
  moveTo(left as Num, top as Num, durationMs as Num)

  // Sets how the window's frame and taskbar button look and stack: its group,
  // whether it draws its own title bar, its icon and taskbar label. A field
  // left out stays as it is.
  appearance(appearance as WindowFrameAppearance) as Window

  // Sets the window's icon: a `px-` glyph name, or null for its app's.
  setIcon() as Window

  // Sets the window's icon: a `px-` glyph name, or null for its app's.
  setIcon(icon as String) as Window

  // The window's icon (a `px-` glyph name), or null for its app's.
  getIcon() as String or Null

  // Sets what the window's taskbar button says (null: its title).
  setTaskLabel() as Window

  // Sets what the window's taskbar button says (null: its title).
  setTaskLabel(label as String) as Window

  // What the window's taskbar button says, or null for its title.
  getTaskLabel() as String or Null

  // Keeps this window above `owner`, hidden while it is minimized and closed
  // with it (null: no owner). In Wren `owner()` takes no argument: the owner
  // is the program's own window.
  owner() as Window

  // Takes the window off the desktop for good, without asking.
  detach() as Window

  // Sets the paper a `paperSkin` window is drawn on: its colour's id and
  // palette (null: none).
  setPaperAppearance(appearance as WindowFramePaperAppearance) as Window

  // The paper a `paperSkin` window is drawn on, or null when it has none.
  getPaperAppearance() as WindowFramePaperAppearance or Null

  // The id of the window's paper colour, or null when it has none.
  paperColorId() as String or Null

  // Whether the window is pinned to the desktop (it stays put, under the
  // others, off the taskbar).
  isPinned() as Bool

  // Pins the window to the desktop (true) or lets it go (false). A pinned
  // window leaves the taskbar and the window switcher; an unpinned one
  // returns to them.
  setPinned(pinned as Bool) as Window

  // Moves and sizes the window frame, in pixels; a field left out stays as it
  // is.
  setGeometry(geometry as WindowGeometry) as Window

  // Sizes the window so its content area is width × height pixels.
  setBodySize(width as Num, height as Num) as Window

  // Size the frame so `target` — a descendant widget of this window —
  // measures exactly width × height.
  sizeToContent(target as Widget, width as Num, height as Num) as Window

  // Makes the window the active one (true), or not (false).
  setActive(active as Bool) as Window

  // Draws the window as a sheet of paper (a sticky note's look); its colour
  // is `setPaperAppearance`'s.
  paperSkin() as Window

  // The window is loading: set it up here. It gets `showDialog`'s argument. A
  // handler may be async: the window shows once it has finished.
  onLoad(fn as Fn(WindowLoadEvent))

  // The window is closing (`close()`, its close box, or disposal). A handler
  // may be async: the window goes once it has finished.
  onUnload(fn as Fn(WindowUnloadEvent))

  // Takes over the close box: pressing it calls the handler instead of
  // closing the window, which stays until the handler closes it (a form runs
  // its Unload first). The latest handler wins. Set it before the window is
  // shown.
  onCloseRequest(fn as Fn(WindowCloseRequestEvent))

  // The window started (true) or stopped (false) showing on the desktop.
  onShowingChange(fn as Fn(WindowShowingChangeEvent))

  // Nobody can see the window any more (true), or somebody can again (false).
  onSuspendedChange(fn as Fn(WindowSuspendedChangeEvent))

  // The window became the one the user is working in (true), or stopped being
  // it (false): another window was clicked, or it was minimized or closed.
  onActiveChange(fn as Fn(WindowActiveChangeEvent))

  // Hears keys left by this window's content and commands while it is
  // activated (a command's chord runs first, focused or not). In a group,
  // unconsumed keys from the activated member also reach the group's lead.
  // `consume()` takes the key. null removes the handler. A view's
  // `cx.bindKeys` keymap is usually what you want; this is the raw hook.
  onKey(fn as Fn(WindowKeySample))

  // The user finished moving or resizing the window: its new place and size.
  onGeometryChange(fn as Fn(WindowFrameRect))

  // The user right-clicked the window's frame: where; `preventDefault()`
  // keeps the desktop's menu away.
  onContextMenu(fn as Fn(WindowContextSample))
}

// A menu item — and, through its items, a menu: text, a check mark, a key
// hint, a submenu. Click handlers run when the user picks it. Build one in
// code and pop it up with a window's `popupMenu(menu)`.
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
  text=(value as Printable or Signal(of Printable) or Computed(of Printable) or (Fn() as Printable))

  // Shows or clears the item's check mark.
  checked as Bool

  // Shows or clears the item's check mark.
  checked=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Shows the item's state as a check mark or, for one of a set of choices, a
  // radio dot; null (the default) draws a check mark only while checked.
  indicator as "check" or "radio" or Null

  // Shows the item's state as a check mark or, for one of a set of choices, a
  // radio dot; null (the default) draws a check mark only while checked.
  indicator=(value as "check" or "radio" or Null)

  // Lets the item be picked, or greys it out.
  enabled as Bool

  // Lets the item be picked, or greys it out.
  enabled=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Puts the item in its menu, or leaves it out. A hidden menu can still pop
  // up its own items.
  visible as Bool

  // Puts the item in its menu, or leaves it out. A hidden menu can still pop
  // up its own items.
  visible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Sets the glyph before the item's text (an icon name, "save"); null for
  // none.
  icon as String or Null

  // Sets the glyph before the item's text (an icon name, "save"); null for
  // none.
  icon=(value as String or Null)

  // Sets a dim glyph at the item's end (a star on the default choice); null
  // for none.
  trailingIcon as String or Null

  // Sets a dim glyph at the item's end (a star on the default choice); null
  // for none.
  trailingIcon=(value as String or Null)

  // Shows a colour chip before the item's text (a colour choice) in place of
  // a glyph; null for none.
  swatch as Color or Null

  // Shows a colour chip before the item's text (a colour choice) in place of
  // a glyph; null for none.
  swatch=(value as Color or Null)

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

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item.
  shortcutHint as String or Null

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item.
  shortcutHint=(value as String or Null)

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
  indicator(value as "check" or "radio") as Menu

  // How the item shows its state, or null.
  getIndicator() as "check" or "radio" or Null

  // Lets the item be picked, or greys it out.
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

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item.
  shortcutHint() as Menu

  // Shows a key that runs the same command, as display text ("⇧⌘Z",
  // "Ctrl+Shift+F8") — a hint only: the key is bound where the command is (a
  // window's keymap), not by the item.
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

  // The item was picked.
  onClick(fn as Fn(MenuClickEvent))
}

// Text, in one of the toolkit's styles: a string, or runs composed like
// widgets — `new Text("Saved ", run("report.txt").bold(), " — ", run("3
// warnings").color(Color.warning))`.
class Text is Widget {
  // Makes text from its parts: strings and runs, in order.
  construct new()

  // Makes text from its parts: strings and runs, in order.
  construct new(parts as String or Run or List(of String or Run))

  // The colour of a one-pixel frame around the text (null: no frame). Stored
  // as a designer property so a form can show its frame without running its
  // Load handler.
  borderColor as Color or Null

  // The colour of a one-pixel frame around the text (null: no frame). Stored
  // as a designer property so a form can show its frame without running its
  // Load handler.
  borderColor=(value as Color or Null)

  // Sets how a string text is read: "plain" shows it as written, "markdown"
  // formats it (`**bold**`, `*italic*`, `` `code` ``, links) and gives it no
  // access key. Text given as runs shows as it is either way, and the text
  // reads back as it was set.
  format as "plain" or "markdown"

  // Sets how a string text is read: "plain" shows it as written, "markdown"
  // formats it (`**bold**`, `*italic*`, `` `code` ``, links) and gives it no
  // access key. Text given as runs shows as it is either way, and the text
  // reads back as it was set.
  format=(value as "plain" or "markdown")

  // Whether an `&` in the text marks its access key when the text labels a
  // control (`labelFor`): `&Name:` underlines the N, and Alt+N moves the
  // focus to the control. Off shows every `&` as written.
  useMnemonic as Bool

  // Whether an `&` in the text marks its access key when the text labels a
  // control (`labelFor`): `&Name:` underlines the N, and Alt+N moves the
  // focus to the control. Off shows every `&` as written.
  useMnemonic=(value as Bool)

  // Sets what the text is: "body", "inline", "bold", "code", "codeBlock",
  // "caption", "section" or "heading1" to "heading6". The style's own
  // typography applies unless the caller has set that property; set the style
  // before the widget is shown, since a block/inline style decides how it is
  // placed in its line.
  style as "body" or "inline" or "bold" or "code" or "codeBlock" or "caption" or "section" or "heading1" or "heading2" or "heading3" or "heading4" or "heading5" or "heading6"

  // Sets what the text is: "body", "inline", "bold", "code", "codeBlock",
  // "caption", "section" or "heading1" to "heading6". The style's own
  // typography applies unless the caller has set that property; set the style
  // before the widget is shown, since a block/inline style decides how it is
  // placed in its line.
  style=(value as "body" or "inline" or "bold" or "code" or "codeBlock" or "caption" or "section" or "heading1" or "heading2" or "heading3" or "heading4" or "heading5" or "heading6")

  // The colour of a one-pixel frame around the text (null: no frame). Stored
  // as a designer property so a form can show its frame without running its
  // Load handler.
  borderColor() as Text

  // The colour of a one-pixel frame around the text (null: no frame). Stored
  // as a designer property so a form can show its frame without running its
  // Load handler.
  borderColor(value as Color) as Text

  // The frame colour chosen with `borderColor`, or null.
  getBorderColor() as Color or Null

  // Sets how a string text is read: "plain" shows it as written, "markdown"
  // formats it (`**bold**`, `*italic*`, `` `code` ``, links) and gives it no
  // access key. Text given as runs shows as it is either way, and the text
  // reads back as it was set.
  format(value as "plain" or "markdown") as Text

  // How a string text is read: "plain" or "markdown".
  getFormat() as "plain" or "markdown"

  // Whether an `&` in the text marks its access key when the text labels a
  // control (`labelFor`): `&Name:` underlines the N, and Alt+N moves the
  // focus to the control. Off shows every `&` as written.
  useMnemonic(on as Bool) as Text

  // Whether an `&` in the text marks its access key.
  isUseMnemonic() as Bool

  // Sets what the text is: "body", "inline", "bold", "code", "codeBlock",
  // "caption", "section" or "heading1" to "heading6". The style's own
  // typography applies unless the caller has set that property; set the style
  // before the widget is shown, since a block/inline style decides how it is
  // placed in its line.
  style(value as "body" or "inline" or "bold" or "code" or "codeBlock" or "caption" or "section" or "heading1" or "heading2" or "heading3" or "heading4" or "heading5" or "heading6") as Text

  // The text's style.
  getStyle() as "body" or "inline" or "bold" or "code" or "codeBlock" or "caption" or "section" or "heading1" or "heading2" or "heading3" or "heading4" or "heading5" or "heading6"

  // Makes the text name a control: its access key (`&Name:`) moves the focus
  // to that control.
  labelFor(control as WidgetNode) as Text

  // Draws the text in a small tinted, bordered box (inline code as a chip).
  chip() as Text

  // Adds a hairline under the text (a section caption's rule).
  divider() as Text

  // Adds a hairline under the text (a section caption's rule).
  divider(color as Color) as Text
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

  // Sets the smallest and largest number the field takes, and its step.
  numericBounds as NumericBounds or Null

  // Sets the smallest and largest number the field takes, and its step.
  numericBounds=(value as NumericBounds)

  // Makes the field take numbers between min and max (in steps of step).
  numeric(opts as NumericRange) as Input

  // Hides what is typed (or, given false, shows it again).
  password() as Input

  // Hides what is typed (or, given false, shows it again).
  password(value as Bool) as Input

  // Whether what is typed is hidden.
  isPassword() as Bool

  // Date and time fields edit ISO-shaped text on Skia, validated when the
  // draft commits; DOM uses its native segmented controls. `"color"` is
  // deliberately absent — use `ColorPicker` — and so is `"search"`: use
  // `SearchField`, whose clear button every renderer draws.
  type() as Input

  // Date and time fields edit ISO-shaped text on Skia, validated when the
  // draft commits; DOM uses its native segmented controls. `"color"` is
  // deliberately absent — use `ColorPicker` — and so is `"search"`: use
  // `SearchField`, whose clear button every renderer draws.
  type(value as "text" or "url" or "date" or "time" or "number" or "password") as Input

  // The field's type, or null for a plain text field that was never given
  // one.
  getType() as "text" or "url" or "date" or "time" or "number" or "password" or Null

  // Sets the smallest and largest number the field takes, and its step.
  numericBounds(opts as NumericBounds) as Input

  // The smallest and largest number the field takes, and its step, or null
  // where none were set.
  getNumericBounds() as NumericBounds or Null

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
  // Highlights a row (-1: none) and scrolls it into view.
  highlight as Num

  // Highlights a row (-1: none) and scrolls it into view.
  highlight=(value as Num)

  // Opens the listbox on the desktop's floating layer (it must not be in a
  // tree).
  openOverlay() as Listbox

  // The rows to show, top to bottom (the listbox owns them until the next
  // call).
  rows(rows as List(of Widget)) as Listbox

  // Highlights a row (-1: none) and scrolls it into view.
  highlight(index as Num) as Listbox

  // The highlighted row's index (-1: none).
  getHighlight() as Num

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

// A renderer-neutral, keyboard-accessible two-pane split. The divider is the
// shared separator (`../split-divider.ts`): a 1px rule inside a 9px hit
// target. Pixel widths keep the legacy `yore-splitter.*` persistence
// namespace while ratio splits keep their historical raw key.
class SplitView is Widget {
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

  // Lays the panes out side by side ("horizontal", the first on the left) or
  // one above the other ("vertical", the first on top). The fixed pane keeps
  // its size along the new direction.
  orientation as "horizontal" or "vertical"

  // Lays the panes out side by side ("horizontal", the first on the left) or
  // one above the other ("vertical", the first on top). The fixed pane keeps
  // its size along the new direction.
  orientation=(value as "horizontal" or "vertical")

  // How the split adapts on a phone (narrower than 520 pixels): "drawer" (the
  // first pane slides over the second from a button), "drill" (one pane at a
  // time: the first, then the second under a back bar), "stack" (one above
  // the other) or "none" (as on the desktop). A horizontal split uses a
  // drawer and a vertical one stays as it is unless told.
  mobileBehavior as "drawer" or "drill" or "stack" or "none"

  // How the split adapts on a phone (narrower than 520 pixels): "drawer" (the
  // first pane slides over the second from a button), "drill" (one pane at a
  // time: the first, then the second under a back bar), "stack" (one above
  // the other) or "none" (as on the desktop). A horizontal split uses a
  // drawer and a vertical one stays as it is unless told.
  mobileBehavior=(value as "drawer" or "drill" or "stack" or "none")

  // The text of the back bar over the second pane when a phone shows one pane
  // at a time (the "drill" layout).
  backLabel as String

  // The text of the back bar over the second pane when a phone shows one pane
  // at a time (the "drill" layout).
  backLabel=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Which pane a phone shows when it shows one at a time (the "drill"
  // layout): "first", or "second" under its back bar. The user moves between
  // them: a back bar goes to the first, and a list split (`ListDetail`) goes
  // to the second when a row is picked.
  phonePane as "first" or "second"

  // Which pane a phone shows when it shows one at a time (the "drill"
  // layout): "first", or "second" under its back bar. The user moves between
  // them: a back bar goes to the first, and a list split (`ListDetail`) goes
  // to the second when a row is picked.
  phonePane=(value as "first" or "second")

  // Shows or hides pane A (the divider hides with it).
  showA as Bool

  // Shows or hides pane A (the divider hides with it).
  showA=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Shows or hides pane B (the divider hides with it).
  showB as Bool

  // Shows or hides pane B (the divider hides with it).
  showB=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Puts the divider: the fixed pane's size in pixels, or in a ratio split
  // pane A's share of the width (0 to 1). Dragging the divider moves it too.
  position as Num or Null

  // Puts the divider: the fixed pane's size in pixels, or in a ratio split
  // pane A's share of the width (0 to 1). Dragging the divider moves it too.
  position=(value as Num)

  // The draggable divider between the panes.
  divider as Box // read-only

  // Lays the panes out side by side ("horizontal", the first on the left) or
  // one above the other ("vertical", the first on top). The fixed pane keeps
  // its size along the new direction.
  orientation(value as "horizontal" or "vertical") as SplitView

  // How the panes are laid out: "horizontal" (side by side) or "vertical".
  getOrientation() as "horizontal" or "vertical"

  // How the split adapts on a phone (narrower than 520 pixels): "drawer" (the
  // first pane slides over the second from a button), "drill" (one pane at a
  // time: the first, then the second under a back bar), "stack" (one above
  // the other) or "none" (as on the desktop). A horizontal split uses a
  // drawer and a vertical one stays as it is unless told.
  mobileBehavior(value as "drawer" or "drill" or "stack" or "none") as SplitView

  // How the split adapts on a phone: "drawer", "drill", "stack" or "none".
  getMobileBehavior() as "drawer" or "drill" or "stack" or "none"

  // The text of the back bar over the second pane when a phone shows one pane
  // at a time (the "drill" layout).
  backLabel(text as String) as SplitView

  // The back bar's text on a phone.
  getBackLabel() as String

  // `backLabel()` that follows a signal (the folder a list shows).
  bindBackLabel(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as SplitView

  // Which pane a phone shows when it shows one at a time (the "drill"
  // layout): "first", or "second" under its back bar. The user moves between
  // them: a back bar goes to the first, and a list split (`ListDetail`) goes
  // to the second when a row is picked.
  phonePane(pane as "first" or "second") as SplitView

  // The pane a phone shows when it shows one at a time: "first" or "second".
  getPhonePane() as "first" or "second"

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

  // Puts the divider: the fixed pane's size in pixels, or in a ratio split
  // pane A's share of the width (0 to 1). Dragging the divider moves it too.
  position(value as Num) as SplitView

  // Where the divider is (see `position`); null until it is placed or
  // dragged.
  getPosition() as Num or Null

  // Whether a pane was shown when the split was last used (`persistShown`),
  // or null when nothing is remembered — the app then keeps its own default.
  // `legacyKey` is an older storage key to read once when the split's own is
  // empty (same "1"/"0" text). What is remembered belongs to where the split
  // is shown, so it is null until the split is; with `persistShown` the split
  // shows the remembered panes itself when it is.
  storedShown(pane as "a" or "b") as Bool or Null

  // Whether a pane was shown when the split was last used (`persistShown`),
  // or null when nothing is remembered — the app then keeps its own default.
  // `legacyKey` is an older storage key to read once when the split's own is
  // empty (same "1"/"0" text). What is remembered belongs to where the split
  // is shown, so it is null until the split is; with `persistShown` the split
  // shows the remembered panes itself when it is.
  storedShown(pane as "a" or "b", legacyKey as String) as Bool or Null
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
  token as "accent" or "background" or "foreground" or "warning" or "success" or "danger" or "share" or "window" or "button" or "input" or "scrollTrack" or "start" or "paper" or "ink" or "paperLine" or "inherit" or Null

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

// A click: where it happened (x, y), the widget's bounds, and the modifier
// keys held.
class PressSample(of T as Widget) {
  // The widget's id.
  id as Num

  // The kind of event.
  type as String

  // Which mouse button: 0 the main one, 1 the middle, 2 the secondary.
  button as Num

  // Where the pointer was, in pixels from the left of the window.
  clientX as Num

  // Where the pointer was, in pixels from the top of the window.
  clientY as Num

  // How many clicks in a row this one completes (2 for a double-click).
  clickCount as Num

  // True when this pointer press made the owning window the key target.
  activatedWindow as Bool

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

// One entry of a drop-down list: an option (a value and its label) or a
// header.
class SelectEntry {
  // The value the option stands for.
  value as String or Null

  // The text the option shows.
  label as String or Null

  // An icon shown after the label.
  trailingIcon as String or Null

  // Shown dimmed: still picked like any other, but not what the list suggests
  // (a binding source that does not fit its row).
  muted as Bool or Null

  // A header's text (a row that cannot be picked).
  header as String or Null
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

// One shadow of a widget's box (`shadows`): its colour, offset, blur and
// spread in pixels.
class BoxShadow {
  // The shadow's colour.
  color as Color

  // How far across it is cast.
  offsetX as Num

  // How far down it is cast.
  offsetY as Num

  // How soft its edge is.
  blur as Num

  // How far it grows past the box.
  spread as Num

  // It falls inside the box, not outside.
  inset as Bool or Null
}

// A press outside a widget (`Widget.onOutsidePress`): where, and what it hit.
class OutsidePressSample(of T as Widget) {
  // The pointer's x on the page.
  x as Num

  // The pointer's y on the page.
  y as Num

  // The ids of the widgets the press hit, nearest first (compare with a
  // widget's `id`).
  targets as List(of Num)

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

  // Stops the drag. From Wren, whether a handler or a block calls it, it
  // stops the drag by the widget's `cancelDrag()`.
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

// Where a scrolled widget's content is, and the widget's size
// (`Widget.onScroll`).
class ScrollSample(of T as Widget) {
  // How far the content is scrolled from the left, in pixels.
  left as Num

  // How far the content is scrolled from the top, in pixels.
  top as Num

  // The widget's width, in pixels.
  width as Num

  // The widget's height, in pixels.
  height as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A key going down or up on a widget or inside it (`Widget.onKeyStroke`).
class KeyStrokeSample(of T as Widget) {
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

  // Whether the key is repeating because it is held down.
  repeat as Bool

  // Whether an input method is composing text.
  composing as Bool

  // Whether the focus is in a text field.
  inText as Bool

  // Whether the focus is in a control that uses this key itself (a list's
  // arrows, a tree's Delete): a plain-key shortcut leaves it alone.
  inLocalControl as Bool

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

  // Which of a pair of keys (left or right Shift): 0 standard, 1 left, 2
  // right, 3 keypad.
  location as Num

  // Whether the key is repeating because it is held down.
  repeat as Bool

  // Whether an input method is composing text.
  composing as Bool

  // Whether the focus is in a text field.
  inText as Bool

  // Whether the focus is in a control that uses this key itself (a list's
  // arrows, a tree's Delete): a plain-key shortcut leaves it alone.
  inLocalControl as Bool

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
  // From Wren it counts until the block first waits, or for one second.
  preventDefault()

  // Stops the key reaching the widgets around this one. From Wren, prevents a
  // held key's default and commands until the block first waits or for one
  // second. Handlers already reached still run.
  consume()
}

// Where the pointer was when it entered or left a widget (x, y).
class HoverSample {
  // Where the pointer was, in pixels from the left of the window.
  x as Num

  // Where the pointer was, in pixels from the top of the window.
  y as Num
}

// A press on a widget: the pointer's details, the widget's box, and the
// modifier keys held.
class PointerPressSample(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // "down", "move", "up", "cancel", "enter" or "leave".
  phase as "down" or "move" or "up" or "cancel" or "enter" or "leave"

  // Which pointer (one per finger or pen).
  pointerId as Num

  // "mouse", "touch", "pen" or "unknown".
  pointerType as "mouse" or "touch" or "pen" or "unknown"

  // It is the primary pointer (the mouse, or the first finger).
  primary as Bool

  // The button that changed: 0 primary, 1 middle, 2 secondary.
  button as Num

  // The buttons held, as bits (1 primary, 2 secondary, 4 middle).
  buttons as Num

  // The click count (2 for a double-click), where the platform has one.
  detail as Num or Null

  // Where the pointer was, in pixels from the left of the window.
  clientX as Num

  // Where the pointer was, in pixels from the top of the window.
  clientY as Num

  // How far it moved across since the last event.
  movementX as Num

  // How far it moved down since the last event.
  movementY as Num

  // A pen's pressure, 0 to 1.
  pressure as Num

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

  // Control is held.
  ctrl as Bool

  // Command (or the Windows key) is held.
  meta as Bool

  // Alt (Option) is held.
  alt as Bool

  // Shift is held.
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

  // Whether the focus is in a control that uses the key itself (a slider's
  // arrows).
  inLocalControl as Bool or Null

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
  // From Wren it counts until the block first waits, or for one second.
  preventDefault()

  // Stops the key reaching the widgets around this one. From Wren, prevents a
  // held key's default and commands until the block first waits or for one
  // second. Handlers already reached still run.
  consume()
}

// The page a window's prints start from (`Window.pageSetup`).
class PageSetup {
  // Portrait (the default) or landscape.
  orientation as "portrait" or "landscape" or Null

  // The page margin: the browser's normal one, narrow, or none.
  margin as "normal" or "narrow" or "none" or Null
}

// A key pressed while the window is active (`Window.onKey`).
class WindowKeySample(of T as Window) {
  // The key's value ("a", "Enter", "ArrowUp").
  key as String

  // The physical key ("KeyF"), for a chord whose `key` a modifier changes
  // (⌥⇧F types "Ï" on a Mac).
  code as String

  // Whether Control was held.
  ctrl as Bool

  // Whether Meta (Command) was held.
  meta as Bool

  // Whether Alt (Option) was held.
  alt as Bool

  // Whether Shift was held.
  shift as Bool

  // Whether the focus is in a text field.
  inText as Bool

  // Whether the focus is in a control that uses the key itself (a list's
  // arrows).
  inLocalControl as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops what the key does by default in the page. From Wren it counts until
  // the block first waits, or for one second.
  preventDefault()

  // Keeps the key from the window's content: the handler took it. From Wren,
  // prevents a held key's default and commands until the block first waits or
  // for one second. Handlers already reached still run.
  consume()
}

// A window frame's place and size on the desktop, in pixels.
class WindowFrameRect(of T as Window) {
  // The frame's left edge.
  left as Num

  // The frame's top edge.
  top as Num

  // The frame's width.
  width as Num

  // The frame's height.
  height as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The paper a paper window is drawn on: its colour's id and its palette.
class WindowFramePaperAppearance {
  // The id of the paper's colour ("yellow"), or null for none.
  colorId as String or Null

  // The colours it is drawn in.
  palette as WindowFramePaperPalette
}

// A right-click on the window's frame (`Window.onContextMenu`): where, on the
// page.
class WindowContextSample(of T as Window) {
  // Where the pointer was, in pixels from the left of the page.
  x as Num

  // Where the pointer was, in pixels from the top of the page.
  y as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Stops the desktop's own menu for the click. From Wren it is recorded, and
  // the embedder that runs the handler honours it after the handler returns.
  preventDefault()
}

// Limits for a number field, each optional.
class NumericBounds {
  // The smallest number the field takes.
  min as Num or Null

  // The largest number the field takes.
  max as Num or Null

  // How far one step moves the number.
  step as Num or Null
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

// A span of selected text: from start up to (not including) end, and which
// way it was made.
class TextSelection {
  // Where it starts, a character offset.
  start as Num

  // Where it ends (exclusive), a character offset.
  end as Num

  // Which end the caret is at: "forward", "backward" or "none".
  direction as "forward" or "backward" or "none" or Null
}

// The colours of a paper window (a sticky note).
class WindowFramePaperPalette {
  // The title band and the frame's edge.
  accent as RgbColor

  // The sheet.
  paper as RgbColor

  // The text.
  ink as RgbColor

  // The ruled lines.
  lineColor as RgbColor

  // The scroll bar's thumb.
  thumb as RgbColor
}

// A fixed colour: red, green and blue, with an opacity.
class RgbColor {
  // Red, green and blue, each from 0 to 255.
  rgb as List(of Num)

  // How opaque, from 0 to 1.
  opacity as Num
}

// One choice of a drop-down list: the value it stands for and the text it
// shows.
class SelectOption {
  // The value the option stands for.
  value as String

  // The text the option shows.
  label as String

  // An icon shown after the label.
  trailingIcon as String or Null

  // Shown dimmed: still picked like any other, but not what the list suggests
  // (a binding source that does not fit its row).
  muted as Bool or Null
}

// What a Widget's Link event carries.
class WidgetLinkEvent(of T as Widget) {
  // Handle a click on a link in this widget's content. Without a handler a
  // styled-text link opens through the desktop's URL handler.
  href as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's EditCommand event carries.
class WidgetEditCommandEvent(of T as Widget) {
  // A standard editing command (Undo, Copy…) went to this widget: the
  // operation to perform.
  operation as "undo" or "redo" or "cut" or "copy" or "paste" or "select-all"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Widget's Pointer event carries.
class WidgetPointerEvent(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // "down", "move", "up", "cancel", "enter" or "leave".
  phase as "down" or "move" or "up" or "cancel" or "enter" or "leave"

  // Which pointer (one per finger or pen).
  pointerId as Num

  // "mouse", "touch", "pen" or "unknown".
  pointerType as "mouse" or "touch" or "pen" or "unknown"

  // It is the primary pointer (the mouse, or the first finger).
  primary as Bool

  // The button that changed: 0 primary, 1 middle, 2 secondary.
  button as Num

  // The buttons held, as bits (1 primary, 2 secondary, 4 middle).
  buttons as Num

  // The click count (2 for a double-click), where the platform has one.
  detail as Num or Null

  // Where the pointer was, in pixels from the left of the window.
  clientX as Num

  // Where the pointer was, in pixels from the top of the window.
  clientY as Num

  // How far it moved across since the last event.
  movementX as Num

  // How far it moved down since the last event.
  movementY as Num

  // A pen's pressure, 0 to 1.
  pressure as Num

  // The widget's rectangle when it happened.
  bounds as Rect

  // The modifier keys held.
  modifiers as EventModifiers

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

  // True when the host knows this is a pinch (Safari's trackpad gesture):
  // `deltaY` is then −100 × ln(the step's scale), so spreading the fingers
  // gives a negative `deltaY`, as a wheel turned up does. Absent where the
  // host cannot tell: a Chromium or Firefox pinch arrives as a wheel with
  // `modifiers.ctrl` in pixels, in the same units, and cannot be told from
  // Ctrl held over a smooth-scrolling mouse.
  pinch as Bool or Null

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

// What a Widget's OwnResize event carries.
class WidgetOwnResizeEvent(of T as Widget) {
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

// What a Widget's Drag event carries.
class WidgetDragEvent(of T as Widget) {
  // The kind of event.
  type as String

  // The widget's id.
  id as Num

  // "start", "move", "end" or "cancel".
  phase as "start" or "move" or "end" or "cancel"

  // Which pointer (one per finger or pen).
  pointerId as Num

  // "mouse", "touch", "pen" or "unknown".
  pointerType as "mouse" or "touch" or "pen" or "unknown"

  // Where the drag started, across the window.
  startX as Num

  // Where the drag started, down the window.
  startY as Num

  // Where the pointer is, across the window.
  clientX as Num

  // Where the pointer is, down the window.
  clientY as Num

  // How far it has moved across since the start.
  deltaX as Num

  // How far it has moved down since the start.
  deltaY as Num

  // How far it moved across since the last event.
  stepX as Num

  // How far it moved down since the last event.
  stepY as Num

  // The widget's rectangle when it happened.
  bounds as Rect

  // The modifier keys held.
  modifiers as EventModifiers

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
  // A changed user value commits on Enter in Input, or on focus loss in Input
  // or TextArea.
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

// What a Window's Load event carries.
class WindowLoadEvent(of T as Window) {
  // The window is loading: set it up here. It gets `showDialog`'s argument. A
  // handler may be async: the window shows once it has finished.
  arg as Any

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Window's Unload event carries.
class WindowUnloadEvent(of T as Window) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Window's CloseRequest event carries.
class WindowCloseRequestEvent(of T as Window) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Window's ShowingChange event carries.
class WindowShowingChangeEvent(of T as Window) {
  // The window started (true) or stopped (false) showing on the desktop.
  showing as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Window's SuspendedChange event carries.
class WindowSuspendedChangeEvent(of T as Window) {
  // Nobody can see the window any more (true), or somebody can again (false).
  suspended as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Window's ActiveChange event carries.
class WindowActiveChangeEvent(of T as Window) {
  // The window became the one the user is working in (true), or stopped being
  // it (false): another window was clicked, or it was minimized or closed.
  active as Bool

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
