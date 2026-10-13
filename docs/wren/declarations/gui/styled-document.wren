// import "gui/styled-document" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// One piece of a document's inline content.
class DocumentInline {
  // What this inline piece contains: text or image.
  kind as String

  // The styled text of a text piece.
  text as Run or Null

  // The image address, or a key resolved by MarkdownView.resources.
  source as String or Null

  // The image description, retained in the text-only projection.
  alt as String or Null

  // An enclosing link's address, when the image is clickable.
  href as String or Null
}

// One block of a styled document; `kind` says which, and which fields it has.
class Block {
  // What the block is: `paragraph`, `heading`, `list`, `code`, `quote`,
  // `table`, `rule`, `image` or `embed`.
  kind as String

  // A paragraph's or heading's text.
  text as Run or Null

  // Space before and after a paragraph or heading, when it differs from the
  // look's.
  spacing as BlockSpacing or Null

  // A heading's level, 1 to 6.
  level as Int or Null

  // Whether a list is numbered.
  ordered as Bool or Null

  // The first number of an ordered list.
  start as Num or Null

  // A bulleted list's marker: `disc` or `square`.
  marker as "disc" or "square" or Null

  // Items whose paragraphs keep their space (blank lines between them).
  loose as Bool or Null

  // A list's items.
  items as List(of ListItem) or Null

  // A code block's language (for its colouring; empty for none).
  language as String or Null

  // A code block's text.
  code as String or Null

  // A quote's blocks.
  blocks as List(of Block) or Null

  // A tinted callout panel rather than a plain quotation rule.
  callout as Bool or Null

  // Each column's alignment (null: the default).
  align as List(of "left" or "right" or "center" or Null) or Null

  // A table's header cells.
  header as List(of Run) or Null

  // A table's rows of cells.
  rows as List(of List(of Run)) or Null

  // An address the view shows directly, or a resource key the host resolves
  // (`MarkdownView.resources`).
  source as String or Null

  // An image's description (read aloud, shown if it cannot load).
  alt as String or Null

  // An image's caption.
  caption as Run or Null

  // Beside the text on the right, at this width (and no taller than
  // maxHeight, scaled to fit), instead of in the flow.
  float as BlockFloat or Null

  // An embed's key: the host fills it with its own widget
  // (`MarkdownView.embed`).
  key as String or Null
}

// Styled documents: blocks of styled text (paragraphs, headings, lists, code,
// quotes, tables, images) that a `MarkdownView` shows.
class StyledDocument {
  // Compose styled text and images for a paragraph, heading or table cell.
  static documentRun(inlines as List(of DocumentInline)) as Run

  // A document run's inline content; ordinary runs contain only styled text.
  static documentInlines(text as Run) as List(of DocumentInline)

  // A document from blocks.
  static styledDocument(blocks as List(of Block)) as StyledDocument

  // Every run-bearing block's text, in order — for search, a11y, tests.
  static documentText(document as StyledDocument) as String

  // A document from markdown (GitHub-flavoured: tables, task lists, fenced
  // code, strikethrough). Explicit: a plain string is never parsed.
  // `baseUrl`, when given, resolves relative links and images against the
  // source document.
  static markdown(source as String) as StyledDocument

  // A document from markdown (GitHub-flavoured: tables, task lists, fenced
  // code, strikethrough). Explicit: a plain string is never parsed.
  // `baseUrl`, when given, resolves relative links and images against the
  // source document.
  static markdown(source as String, baseUrl as String) as StyledDocument

  // Its blocks, in reading order.
  blocks as List(of Block)
}

// Space around a paragraph or heading, in pixels, when it differs from the
// document look's (a word processor's "space before/after").
class BlockSpacing {
  // Space above, in pixels.
  before as Num or Null

  // Space below, in pixels.
  after as Num or Null
}

// One item of a list: its own blocks, and a checkbox state for a task.
class ListItem {
  // The item's blocks.
  blocks as List(of Block)

  // true/false for a task-list item, absent for an ordinary one.
  checked as Bool or Null
}

// An image beside the text on the right: its width, and at most this tall.
class BlockFloat {
  // Its width, in pixels.
  width as Num

  // The tallest it may be, in pixels; none: its own height.
  maxHeight as Num or Null
}
