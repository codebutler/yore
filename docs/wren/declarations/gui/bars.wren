// import "gui/bars" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record NavGroupButton {
  tooltip as String
  icon as String or Null
}

record NavGroupOptions {
  back as NavGroupButton or Null
  forward as NavGroupButton or Null
  home as NavGroupButton or Null
  variant as "bordered" or "icon" or Null
  gap as Num or Null
}

record SegmentedOption {
  value as String
  label as String
}

record SegmentedOptions {
  variant as "tabs" or "pill" or Null
}

record StatusToggleLook {
  icon as String
  offIcon as String or Null
  tipOn as String
  tipOff as String
}

record TabOption {
  value as String
  label as String
  trailing as WidgetNode or Null
}

record TabsOptions {
  variant as "connected" or "strip" or "subtle" or Null
  subtle as Bool or Null
}

record ViewToggleOption {
  value as String
  icon as String
  label as String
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

// The back/forward (and home) cluster of a browsing toolbar. Its buttons
// report `onBack`, `onForward` and `onHome`; `backEnabled` and
// `forwardEnabled` grey them out when there is nowhere to go.
class NavGroup is Box {
  // Makes the cluster.
  construct new()

  // Makes the cluster.
  construct new(opts as NavGroupOptions)

  // The Back button.
  backBtn as Button // read-only

  // The Forward button.
  forwardBtn as Button // read-only

  // The Home button, or null.
  homeBtn as Button or Null // read-only

  // Enables or greys out Back.
  backEnabled as Bool

  // Enables or greys out Back.
  backEnabled=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Enables or greys out Forward.
  forwardEnabled as Bool

  // Enables or greys out Forward.
  forwardEnabled=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Enables or greys out Back.
  backEnabled() as NavGroup

  // Enables or greys out Back.
  backEnabled(on as Bool) as NavGroup

  // Whether Back is enabled.
  isBackEnabled() as Bool

  // `backEnabled()` that follows a signal.
  bindBackEnabled(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as NavGroup

  // Enables or greys out Forward.
  forwardEnabled() as NavGroup

  // Enables or greys out Forward.
  forwardEnabled(on as Bool) as NavGroup

  // Whether Forward is enabled.
  isForwardEnabled() as Bool

  // `forwardEnabled()` that follows a signal.
  bindForwardEnabled(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as NavGroup

  // Runs when Back is pressed.
  onBack(fn as Fn(NavGroupBackEvent))

  // Runs when Forward is pressed.
  onForward(fn as Fn(NavGroupForwardEvent))

  // Runs when Home is pressed (a cluster made with a Home button).
  onHome(fn as Fn(NavGroupHomeEvent))
}

// A thin vertical rule between groups of toolbar buttons. In an overflowed
// toolbar it becomes a menu separator.
class ToolbarSeparator is Box {
  // Makes a separator.
  construct new()
}

// A row of mutually exclusive filter buttons (All / Active / Completed). Its
// `value` is the selected segment's; a click changes it and reports the new
// one through `onChange`.
class Segmented is Box {
  // Makes the control over `options`, the first selected.
  construct new()

  // Makes the control over `options`, the first selected.
  construct new(options as List(of SegmentedOption))

  // Makes the control over `options`, the first selected.
  construct new(options as List(of SegmentedOption), opts as SegmentedOptions)

  // Replaces the segments with one per label (its value is the label). The
  // selected segment stays when a label still carries its value, else the
  // first is selected.
  segmentLabels as List(of String)

  // Replaces the segments with one per label (its value is the label). The
  // selected segment stays when a label still carries its value, else the
  // first is selected.
  segmentLabels=(value as List(of String))

  // The note shown while it has no segments ("" shows none).
  empty as String

  // The note shown while it has no segments ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Selects the segment whose value is `value`.
  value as String

  // Selects the segment whose value is `value`.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Replaces the segments with one per label (its value is the label). The
  // selected segment stays when a label still carries its value, else the
  // first is selected.
  segmentLabels(labels as List(of String)) as Segmented

  // The segments' labels, in order.
  getSegmentLabels() as List(of String)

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

// A bare tab strip over a body the caller owns. Its `value` is the selected
// tab's value; a click or an arrow key changes it and reports the new one
// through `onChange`. It has no panel to connect to, so it draws `strip` (or
// `subtle`); a strip over panes that should read as one framed control is a
// `TabbedPane`.
class Tabs is Box {
  // Makes a strip of the tabs `options`, the first selected.
  construct new()

  // Makes a strip of the tabs `options`, the first selected.
  construct new(options as List(of TabOption))

  // Makes a strip of the tabs `options`, the first selected.
  construct new(options as List(of TabOption), opts as TabsOptions)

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

  // Selects the tab whose value is `value`.
  value as String

  // Selects the tab whose value is `value`.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Replaces the tabs with one per label (its value is the label). The
  // selected tab stays when a label still carries its value, else the first
  // is selected.
  tabLabels(labels as List(of String)) as Tabs

  // The tabs' labels, in order.
  getTabLabels() as List(of String)

  // The note shown while it has no tabs ("" shows none).
  empty(text as String) as Tabs

  // The note shown while it has no tabs.
  getEmpty() as String

  // Follows a signal of the note shown while it has no tabs (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Tabs

  // Selects the tab whose value is `value`.
  value(value as String) as Tabs

  // The selected tab's value.
  getValue() as String

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Tabs

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as Tabs

  // Runs when the user selects another tab, with its value.
  onChange(fn as Fn(TabsChangeEvent))
}

// The bordered pair (or row) of icon buttons that switches a list between
// views — list and icons. Its `value` is the selected view's; a click changes
// it and reports the new one through `onChange`.
class ViewToggle is Box {
  // Makes the toggle over `options` (List and Icons when none are given), the
  // first selected.
  construct new()

  // Makes the toggle over `options` (List and Icons when none are given), the
  // first selected.
  construct new(options as List(of ViewToggleOption))

  // Selects the view whose value is `value`.
  value as String

  // Selects the view whose value is `value`.
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Selects the view whose value is `value`.
  value(value as String) as ViewToggle

  // The selected view's value.
  getValue() as String

  // `value()` that follows a signal.
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as ViewToggle

  // Links value both ways to a cell (a Signal): the cell drives it, and its
  // Change writes the cell.
  linkValue(cell as Signal(of String)) as ViewToggle

  // Runs when the user selects another view, with its value.
  onChange(fn as Fn(ViewToggleChangeEvent))
}

// A row of tool buttons along the top of a window. When the window is too
// narrow, the trailing buttons move into a » menu at its end and come back
// when there is room.
class Toolbar is Box {
  // Makes an empty toolbar.
  construct new()
}

// The strip along the bottom of a window: status text, counts, small toggles.
// Every window footer is one.
class StatusBar is Box {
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

// What a NavGroup's Back event carries.
class NavGroupBackEvent(of T as NavGroup) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a NavGroup's Forward event carries.
class NavGroupForwardEvent(of T as NavGroup) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a NavGroup's Home event carries.
class NavGroupHomeEvent(of T as NavGroup) {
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

// What a Tabs's Change event carries.
class TabsChangeEvent(of T as Tabs) {
  // Runs when the user selects another tab, with its value.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a ViewToggle's Change event carries.
class ViewToggleChangeEvent(of T as ViewToggle) {
  // Runs when the user selects another view, with its value.
  value as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
