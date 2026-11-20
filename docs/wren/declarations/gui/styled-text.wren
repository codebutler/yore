// import "gui/styled-text" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record BadgeOptions {
  spoken as String or Null
  labelColor as Color or Null
}

// Styled text: runs of text with their own weight, style, colour and size,
// inline icons and links — composed like widgets and shown by any text widget
// (`label.text = [...]`).
class StyledText {
  // The character an inline icon (or badge) occupies in a run's text.
  static ICON_CHARACTER = "￼"

  // A run of text and nested runs: `run("very ", run("big").bold(), "
  // deal")`, the same as `Run.new(...)`.
  static run() as Run

  // A run of text and nested runs: `run("very ", run("big").bold(), "
  // deal")`, the same as `Run.new(...)`.
  static run(parts as String or Run or List(of String or Run)) as Run

  // A pixel icon inline in the text, sized to it and wrapping with it. Names
  // are the desktop's icon names, never emoji.
  static icon(name as String) as Run

  // An icon with a short label set inside it — a road shield with its number,
  // a numbered marker — inline in the text. The icon is as tall as the line
  // and tinted with the run's colour; the label is set in the run's font at
  // the size that fits inside the icon (never below 8 pixels). A screen
  // reader says `spoken`, or the label; the plain text is the label.
  static badge(icon as String, label as String) as Run

  // An icon with a short label set inside it — a road shield with its number,
  // a numbered marker — inline in the text. The icon is as tall as the line
  // and tinted with the run's colour; the label is set in the run's font at
  // the size that fits inside the icon (never below 8 pixels). A screen
  // reader says `spoken`, or the label; the plain text is the label.
  static badge(icon as String, label as String, options as BadgeOptions) as Run

  // The plain text of some content, icons left out and badges as their
  // labels.
  static plainText(content as String or Run or List(of String or Run)) as String

  // Markdown's inline formatting as runs: `**bold**`, `*italic*`,
  // `~~strike~~`, `` `code` ``, `[links](url)`. Paragraphs join with a line
  // break; block structure (headings, lists, tables) is a document's, not a
  // run's.
  static markdown(source as String) as Run
}

// A piece of styled text: immutable, composed like a widget.
class Run {
  // A run of text and nested runs, in order: `Run.new("very ",
  // Run.new("big").bold())`.
  construct new()

  // A run of text and nested runs, in order: `Run.new("very ",
  // Run.new("big").bold())`.
  construct new(parts as String or Run or List(of String or Run))

  // The run's text; icons read as their names in brackets, badges as their
  // labels.
  toString as String // read-only

  // The run's text, with U+FFFC where an icon sits.
  text as String // read-only

  // Bold type.
  bold() as Run

  // Regular weight, undoing a bold run around it.
  normal() as Run

  // Italic type.
  italic() as Run

  // A line under the text, solid or dotted.
  underline() as Run

  // A line under the text, solid or dotted.
  underline(style as "solid" or "dotted") as Run

  // A line through the text.
  strike() as Run

  // The text colour; a theme colour follows the desktop's accent and mode.
  color(color as Color) as Run

  // The text colour; a theme colour follows the desktop's accent and mode.
  color(color as Color, opacity as Num) as Run

  // A colour behind the text.
  background(color as Color) as Run

  // A colour behind the text.
  background(color as Color, opacity as Num) as Run

  // Font size relative to the widget's (1 = the same, 2 = twice as large).
  size(relative as Num) as Run

  // Inline code: the program-text face, a little smaller, on a faint accent
  // chip.
  code() as Run

  // The system monospace face.
  mono() as Run

  // A named typeface family.
  font(family as "ui" or "mono" or "code" or "classic-mono" or "serif" or "display" or "workbench" or "technical" or "chat" or "handwriting" or "prose") as Run

  // How opaque the text is, 0 to 1.
  opacity(value as Num) as Run

  // Raise the text above the baseline ("super") or lower it below ("sub").
  baseline(position as "super" or "sub") as Run

  // Make the run a link. Clicking it opens href through the desktop's URL
  // handler, unless the widget showing it has an `onLink` handler.
  link(href as String) as Run

  // How the run's link looks while the pointer is over it: the style of
  // another run, `.link(url).hover(run().underline())` (its text, if any, is
  // not used).
  hover(style as Run) as Run
}

// A widget's text as plain text plus sorted, non-overlapping styled ranges.
// Text outside every range is drawn in the widget's own style.
class StyledTextState {
  // The plain text.
  text as String

  // The styled ranges, sorted and non-overlapping.
  ranges as List(of TextRangeState)

  // The links the ranges refer to.
  links as List(of TextLinkState)
}

// One range of styled text. `start`/`end` are UTF-16 offsets into
// `StyledTextState.text`. An icon range covers exactly one U+FFFC and draws
// the named pixel icon in its place, sized to the text.
class TextRangeState {
  // Where the range starts: a UTF-16 offset into the text.
  start as Num

  // Where the range ends (exclusive).
  end as Num

  // How the range differs from the widget's own typography.
  format as TextRangeFormat

  // The link the range belongs to: an index into `links`.
  link as Num or Null

  // The pixel icon the range draws in place of its one U+FFFC.
  icon as String or Null

  // A label set inside the icon (a badge run): the icon sized to the line,
  // the label fitted inside it.
  badge as TextBadgeState or Null
}

// A link inside styled text: where it goes and how it looks while the pointer
// is over it. Ranges refer to it by index.
class TextLinkState {
  // The address the link opens.
  href as String

  // How the link's ranges look while the pointer is over them.
  hover as TextRangeFormat or Null
}

// How one range of a widget's styled text differs from the widget's own
// typography. Every field is optional: an absent field inherits the widget's.
// `scale` multiplies the widget's font size; mixed sizes on one line share a
// baseline and the line is as tall as its tallest range.
class TextRangeFormat {
  // The range's weight: "normal", "bold", or a number (400 normal, 700 bold).
  weight as "normal" or "bold" or Num or Null

  // The range is italic.
  italic as Bool or Null

  // Explicit slant takes precedence over the legacy italic flag.
  fontStyle as "normal" or "italic" or "oblique" or Null

  // The range is underlined.
  underline as Bool or Null

  // How the underline is drawn: "dotted" (solid when absent).
  underlineStyle as String or Null

  // The range is struck through.
  strike as Bool or Null

  // The range's text colour.
  foreground as ThemeColor or Null

  // The colour behind the range.
  background as ThemeColor or Null

  // Pad and round the background into a chip (inline code).
  chip as Bool or Null

  // The range's size, as a multiple of the widget's font size.
  scale as Num or Null

  // The range's typeface role.
  family as "ui" or "mono" or "code" or "classic-mono" or "serif" or "display" or "workbench" or "technical" or "chat" or "handwriting" or "prose" or Null

  // How opaque the range is, 0 to 1.
  opacity as Num or Null

  // The range is raised ("super") or lowered ("sub").
  baseline as "super" or "sub" or Null
}

// A badge's label: what it shows inside its icon, what it reads as aloud, and
// its colour (the range's foreground when absent).
class TextBadgeState {
  // The short text set inside the icon.
  label as String

  // What the badge reads as aloud.
  spoken as String

  // The label's colour; the range's foreground when absent.
  labelColor as ThemeColor or Null
}
