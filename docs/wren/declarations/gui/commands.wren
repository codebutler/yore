// import "gui/commands" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record CommandMenuItemOptions {
  label as String or Null
}

// One command an app declares once and shows on any surface.
class Command {
  // Makes a command named `id` that shows `label`.
  construct new(id as String)

  // Makes a command named `id` that shows `label`.
  construct new(id as String, label as String)

  // The command's stable name ("file.save").
  id as String // read-only

  // Sets the text the command shows ("Save").
  label as String

  // Sets the text the command shows ("Save").
  label=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets the glyph the command shows (an icon name, "save"); null for none.
  icon as String or Null

  // Sets the glyph the command shows (an icon name, "save"); null for none.
  icon=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Sets where a palette files the command ("View ▸ Panels"); empty for the
  // top.
  group as String

  // Sets where a palette files the command ("View ▸ Panels"); empty for the
  // top.
  group=(value as String)

  // Sets the text a tooltip shows; null shows the label.
  tooltip as String

  // Sets the text a tooltip shows; null shows the label.
  tooltip=(value as String or Null)

  // Lets the command run, or greys it out.
  enabled as Bool

  // Lets the command run, or greys it out.
  enabled=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Offers the command, or leaves it out where it does not apply: a hidden
  // command is in no palette, menu or toolbar, and its keys and `run` do
  // nothing (a disabled one is shown greyed).
  visible as Bool

  // Offers the command, or leaves it out where it does not apply: a hidden
  // command is in no palette, menu or toolbar, and its keys and `run` do
  // nothing (a disabled one is shown greyed).
  visible=(value as Bool or Signal(of Bool) or Computed(of Bool) or (Fn() as Bool))

  // Marks the command on or off, as a toggle; null makes it no toggle.
  checked as Bool or Null

  // Marks the command on or off, as a toggle; null makes it no toggle.
  checked=(value as Bool or Null or Signal(of Bool or Null) or Computed(of Bool or Null) or (Fn() as Bool or Null))

  // Shows the checked state as a check mark ("check", the default: a toggle)
  // or as a radio dot ("radio": one of a set of choices, as a level or a
  // mode), in a menu row and in the title palette.
  indicator as "check" or "radio"

  // Shows the checked state as a check mark ("check", the default: a toggle)
  // or as a radio dot ("radio": one of a set of choices, as a level or a
  // mode), in a menu row and in the title palette.
  indicator=(value as "check" or "radio")

  // Gives the command a submenu: child commands (a fixed list), or a `Menu`
  // that fills itself as it opens (Recents); null for none.
  submenu as Menu or Null

  // Gives the command a submenu: child commands (a fixed list), or a `Menu`
  // that fills itself as it opens (Recents); null for none.
  submenu=(value as Menu or List(of Command) or Null)

  // Keeps a value of your own with the command (the toolkit never reads it),
  // so one handler shared by several commands can tell which ran.
  tag as Any

  // Keeps a value of your own with the command (the toolkit never reads it),
  // so one handler shared by several commands can tell which ran.
  tag=(value as Any)

  // Sets the text the command shows ("Save").
  label(value as String) as Command

  // The text the command shows.
  getLabel() as String

  // `label()` that follows a signal ("Release control" while controlling);
  // binding again replaces the earlier signal.
  bindLabel(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Command

  // Sets the glyph the command shows (an icon name, "save"); null for none.
  icon() as Command

  // Sets the glyph the command shows (an icon name, "save"); null for none.
  icon(name as String) as Command

  // The glyph the command shows, or null.
  getIcon() as String or Null

  // `icon()` that follows a signal; binding again replaces the earlier
  // signal.
  bindIcon(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Command

  // Sets where a palette files the command ("View ▸ Panels"); empty for the
  // top.
  group(path as String) as Command

  // Where a palette files the command.
  getGroup() as String

  // Sets the text a tooltip shows; null shows the label.
  tooltip() as Command

  // Sets the text a tooltip shows; null shows the label.
  tooltip(value as String) as Command

  // The text a tooltip shows: its own, or the label.
  getTooltip() as String

  // Sets the keys that run the command ("mod+p", "f5"); null for none. Every
  // chord runs it, and a hint shows the first.
  shortcut() as Command

  // Sets the keys that run the command ("mod+p", "f5"); null for none. Every
  // chord runs it, and a hint shows the first.
  shortcut(chord as String) as Command

  // Sets the keys that run the command ("mod+p", "f5"); null for none. Every
  // chord runs it, and a hint shows the first.
  shortcut(chord as String, more as String or List(of String)) as Command

  // The first chord that runs the command, or null.
  getShortcut() as String or Null

  // Every chord that runs the command.
  getShortcuts() as List(of String)

  // The first chord as display text ("Ctrl+P", "⌘P" on a Mac), or null.
  shortcutHint() as String or Null

  // Lets the command run, or greys it out.
  enabled(value as Bool) as Command

  // Whether the command can run.
  isEnabled() as Bool

  // `enabled()` that follows a signal; binding again replaces the earlier
  // signal.
  bindEnabled(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Command

  // Offers the command, or leaves it out where it does not apply: a hidden
  // command is in no palette, menu or toolbar, and its keys and `run` do
  // nothing (a disabled one is shown greyed).
  visible(value as Bool) as Command

  // Whether the command is offered.
  isVisible() as Bool

  // `visible()` that follows a signal; binding again replaces the earlier
  // signal.
  bindVisible(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Command

  // Marks the command on or off, as a toggle; null makes it no toggle.
  checked() as Command

  // Marks the command on or off, as a toggle; null makes it no toggle.
  checked(value as Bool) as Command

  // Whether the command is on; null when it is no toggle.
  isChecked() as Bool or Null

  // `checked()` that follows a signal; binding again replaces the earlier
  // signal.
  bindChecked(signal as Signal(of Bool) or Computed(of Bool) or (Fn() as Bool)) as Command

  // Shows the checked state as a check mark ("check", the default: a toggle)
  // or as a radio dot ("radio": one of a set of choices, as a level or a
  // mode), in a menu row and in the title palette.
  indicator(value as "check" or "radio") as Command

  // How the command shows its checked state: "check" or "radio".
  getIndicator() as "check" or "radio"

  // Gives the command a submenu: child commands (a fixed list), or a `Menu`
  // that fills itself as it opens (Recents); null for none.
  submenu() as Command

  // Gives the command a submenu: child commands (a fixed list), or a `Menu`
  // that fills itself as it opens (Recents); null for none.
  submenu(children as Menu or List(of Command)) as Command

  // The `Menu` submenu, if one was set; null when there is none or child
  // commands were set.
  getSubmenu() as Menu or Null

  // The child commands of the submenu, if they were set (empty otherwise).
  getChildren() as List(of Command)

  // Keeps a value of your own with the command (the toolkit never reads it),
  // so one handler shared by several commands can tell which ran.
  tag(value as Any) as Command

  // The value kept with `tag`, or null.
  getTag() as Any

  // Runs the command; false when it is disabled, hidden or nothing handles
  // it.
  run() as Bool

  // A menu row that follows the command (its label, glyph, hint, enabled and
  // checked state) and runs it. Child commands become the row's submenu; a
  // `Menu` submenu is filled each time the row opens. `options.label` words
  // the row for what it acts on and stays while the rest follows the command.
  menuItem() as Menu

  // A menu row that follows the command (its label, glyph, hint, enabled and
  // checked state) and runs it. Child commands become the row's submenu; a
  // `Menu` submenu is filled each time the row opens. `options.label` words
  // the row for what it acts on and stays while the rest follows the command.
  menuItem(options as CommandMenuItemOptions) as Menu

  // A toolbar button that follows the command: in the "tool" look (the
  // default) its glyph, or its label as text when it has none; in the
  // "iconLabel" look its glyph over its label. Its tooltip reads "Label
  // (hint)"; it is pressed while checked and disabled while the command is,
  // and a command with a submenu opens it (a text button of one draws the
  // labeled-picker caret after its label, `Button.dropdown()`, an icon button
  // the corner caret). Pressing it leaves the focus where it was, so the
  // command acts on the focused editor.
  toolButton() as Button

  // A toolbar button that follows the command: in the "tool" look (the
  // default) its glyph, or its label as text when it has none; in the
  // "iconLabel" look its glyph over its label. Its tooltip reads "Label
  // (hint)"; it is pressed while checked and disabled while the command is,
  // and a command with a submenu opens it (a text button of one draws the
  // labeled-picker caret after its label, `Button.dropdown()`, an icon button
  // the corner caret). Pressing it leaves the focus where it was, so the
  // command acts on the focused editor.
  toolButton(look as "tool" or "iconLabel") as Button

  // The command was run: the handler runs.
  onRun(fn as Fn(CommandRunEvent))
}

// What a command's run handler is told.
class CommandRunEvent(of T as Command) {
  // The command that ran.
  command as Command

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
