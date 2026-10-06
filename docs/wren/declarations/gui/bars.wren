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

// A toolbar button with its icon over its label — Archiver's Open/Extract
// strip, Machines' manager toolbar.
class LabeledToolButton is GhostButton {
  // Makes a button showing the glyph `icon` over `label`.
  construct new()

  // Makes a button showing the glyph `icon` over `label`.
  construct new(icon as String)

  // Makes a button showing the glyph `icon` over `label`.
  construct new(icon as String, label as String)

  // The glyph over the label.
  iconName as String

  // The glyph over the label.
  iconName=(value as String)

  // The label under the glyph (also its tooltip and accessible name).
  label as String

  // The label under the glyph (also its tooltip and accessible name).
  label=(value as String)

  // The glyph over the label.
  iconName(name as String) as LabeledToolButton

  // The glyph over the label.
  getIconName() as String

  // The label under the glyph (also its tooltip and accessible name).
  label(text as String) as LabeledToolButton

  // The label under the glyph.
  getLabel() as String
}

// A small icon toggle for a status bar — show or hide a sidebar, mute. A
// click flips it and reports the new state through `onToggle`; `pressed` (or
// `bindPressed`) sets it from the app's own state.
class StatusToggle is GhostButton {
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
  backBtn as ToolButton // read-only

  // The Forward button.
  forwardBtn as ToolButton // read-only

  // The Home button, or null.
  homeBtn as ToolButton or Null // read-only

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

// A toolbar button. `icon(name)` makes it the borderless icon face; a menu
// makes pressing it open an anchored menu, and the renderer draws the menu
// caret on it. `shortcut(hint)` adds the key to the tooltip.
class ToolButton is Button {
  // Makes a toolbar button, with a text label if one is given.
  construct new()

  // Makes a toolbar button, with a text label if one is given.
  construct new(label as String)

  // The glyph it shows, on the borderless icon face ("" for none). Unlike
  // `icon`, it leaves the button's size alone.
  iconName as String

  // The glyph it shows, on the borderless icon face ("" for none). Unlike
  // `icon`, it leaves the button's size alone.
  iconName=(value as String)

  // Pressing the button (click, Enter, Space or Down) opens this menu's
  // items, anchored under it; pressing it again closes it. The menu is live:
  // bind its items' state, or fill it from its `onOpen`, and the open menu
  // shows the change.
  menu as Menu

  // Pressing the button (click, Enter, Space or Down) opens this menu's
  // items, anchored under it; pressing it again closes it. The menu is live:
  // bind its items' state, or fill it from its `onOpen`, and the open menu
  // shows the change.
  menu=(value as Menu)

  // The glyph it shows, on the borderless icon face ("" for none). Unlike
  // `icon`, it leaves the button's size alone.
  iconName(name as String) as ToolButton

  // The glyph it shows ("" for none).
  getIconName() as String

  // The keyboard shortcut that runs the same command, as display text ("F5",
  // "Ctrl+Shift+F8") — derive it from the app's keymap rather than writing it
  // by hand. The tooltip reads "Start (F5)"; the accessible name stays the
  // bare label. A hint only: the key is bound by the keymap.
  shortcut() as ToolButton

  // The keyboard shortcut that runs the same command, as display text ("F5",
  // "Ctrl+Shift+F8") — derive it from the app's keymap rather than writing it
  // by hand. The tooltip reads "Start (F5)"; the accessible name stays the
  // bare label. A hint only: the key is bound by the keymap.
  shortcut(hint as String) as ToolButton

  // Pressing the button (click, Enter, Space or Down) opens this menu's
  // items, anchored under it; pressing it again closes it. The menu is live:
  // bind its items' state, or fill it from its `onOpen`, and the open menu
  // shows the change.
  menu(menu as Menu) as ToolButton

  // The menu the button opens, or null.
  getMenu() as Menu or Null

  // A LABELED menu button that picks a value ("Run: Form1", a configuration):
  // the renderer draws a caret after the label, in right padding this
  // reserves. Pair with `.menu(…)`. An icon-only menu button needs no call
  // (its corner caret is automatic), and a menubar item (`MenuButton`: File,
  // Help) stays without one.
  dropdown() as ToolButton

  // An icon menu button whose glyph already says "menu" (a ⋯) draws no corner
  // caret.
  noMenuCaret() as ToolButton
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

// A labeled menubar item (File, Emulation, Help) that owns an anchored popup
// menu — `ToolButton.menu()` with a text label. Like a Win32 menubar item it
// draws no arrow: the label is the affordance, `hasPopup: "menu"` announces
// it, and the button stays held down while its menu is open. An icon-only
// menu button is a `ToolButton().icon(…).menu(…)`, whose caret the renderer
// draws because an icon alone does not say "menu".
class MenuButton is ToolButton {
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
