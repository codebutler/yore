// import "gui/layout" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record FormRowOptions {
  labelWidth as "auto" or Num or Null
  gap as Num or Null
  align as "center" or "start" or Null
  justify as "between" or Null
  labelAlign as "left" or "right" or Null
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

// Empty space that grows to push its neighbours apart in a row or column.
class Spacer is Widget {
  // Makes a spacer.
  construct new()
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
  phonePane=(value as "first" or "second" or Signal(of "first" or "second") or Computed(of "first" or "second") or (Fn() as "first" or "second"))

  // Commands the back bar offers while a phone shows the second pane (the
  // "drill" layout), by name: a reader's Reply and Delete beside its Back.
  // Each is a tool button that follows its command; a name the window has no
  // command for shows nothing.
  phoneCommands as List(of String)

  // Commands the back bar offers while a phone shows the second pane (the
  // "drill" layout), by name: a reader's Reply and Delete beside its Back.
  // Each is a tool button that follows its command; a name the window has no
  // command for shows nothing.
  phoneCommands=(value as List(of String))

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

  // `phonePane()` that follows a signal: each change moves a phone to that
  // pane (a New Post shows its editor), and the user still moves between them
  // until the signal changes again.
  bindPhonePane(signal as Signal(of "first" or "second") or Computed(of "first" or "second") or (Fn() as "first" or "second")) as SplitView

  // The pane a phone shows when it shows one at a time: "first" or "second".
  getPhonePane() as "first" or "second"

  // Commands the back bar offers while a phone shows the second pane (the
  // "drill" layout), by name: a reader's Reply and Delete beside its Back.
  // Each is a tool button that follows its command; a name the window has no
  // command for shows nothing.
  phoneCommands(names as List(of String)) as SplitView

  // The commands the phone's back bar offers, by name.
  getPhoneCommands() as List(of String)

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

// What a TabbedPane's Change event carries.
class TabbedPaneChangeEvent(of T as TabbedPane) {
  // Runs when the user selects another tab, with its value.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
