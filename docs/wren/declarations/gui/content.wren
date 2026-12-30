// import "gui/content" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record CodeEditorCompletionMember {
  name as String
  kind as "property" or "method" or "event"
  detail as String or Null
  info as String or Null
  type as String or Null
  callType as String or Null
}

record CodeEditorCompletionScope {
  sourceDocument as String or Null
  symbols as List(of CodeEditorCompletionSymbol)
  types as List(of CodeEditorCompletionType) or Null
}

record CodeEditorCompletionSymbol {
  name as String
  kind as "object" or "class" or "function"
  detail as String or Null
  info as String or Null
  members as List(of CodeEditorCompletionMember)
  type as String or Null
  lines as CodeEditorLineRange or Null
  additionalEdits as List(of CodeEditorTextEdit) or Null
}

record CodeEditorCompletionType {
  name as String
  members as List(of CodeEditorCompletionMember)
  element as String or Null
}

record CodeEditorLineRange {
  from as Num
  to as Num
}

record CodeEditorTextEdit {
  line as Num
  col as Num
  endLine as Num
  endCol as Num
  text as String
}

record ConsoleOptions {
  prompt as ConsolePrompt or Null
  appearance as "code" or "transcript" or Null
  maxScrollback as Num or Null
}

record ConsolePrompt {
  placeholder as String or Null
  language as "markdown" or "html" or "wren" or "json" or "typescript" or Null
}

record DocumentLookOverrides {
  font as "ui" or "mono" or "code" or "classic-mono" or "serif" or "display" or "workbench" or "technical" or "chat" or "handwriting" or "prose" or Null
  size as Num or Null
  lineHeight as "normal" or Num or Null
  textLineHeight as Num or Null
  color as Color or Null
  tracking as Num or Null
  maxWidth as Num or Null
  measure as Length or Null
  padX as Num or Null
  padY as Num or Null
  headingFont as "ui" or "mono" or "code" or "classic-mono" or "serif" or "display" or "workbench" or "technical" or "chat" or "handwriting" or "prose" or Null
  headingColor as Color or Null
  headingSizes as List(of Num) or Null
  headingTracking as Num or Null
  headingGap as List(of Num) or Null
  titleRule as Bool or Null
  blockGap as Num or Null
  itemGap as Num or Null
  listIndent as Num or Null
  itemSpacing as Num or Null
  itemLineHeight as Num or Null
  calloutPad as List(of Num) or Null
}

record PrintOptions {
  title as String or Null
  orientation as "portrait" or "landscape" or Null
  margin as "normal" or "narrow" or "none" or Null
}

record RichTextRange {
  from as Num
  to as Num
}

record WebViewDocumentOptions {
  desktopChrome as Bool or Null
}

// A code editor: syntax colouring, bracket closing, find and replace,
// folding, bookmarks and completion, in the desktop's code face. Every field
// that edits code is one.
class CodeEditor is Widget {
  // An empty editor, in plain text.
  construct new()

  // The language it colours and folds (null: plain text).
  language as "markdown" or "html" or "wren" or "json" or "typescript" or Null

  // The language it colours and folds (null: plain text).
  language=(value as "markdown" or "html" or "wren" or "json" or "typescript" or Null)

  // Whether the text can be edited.
  readOnly as Bool

  // Whether the text can be edited.
  readOnly=(value as Bool)

  // Shows line numbers in a gutter.
  lineNumbers as Bool

  // Shows line numbers in a gutter.
  lineNumbers=(value as Bool)

  // Let a surrounding prompt row supply the editor's background.
  transparentBackground as Bool

  // Let a surrounding prompt row supply the editor's background.
  transparentBackground=(value as Bool)

  // Text shown while the document is empty; null for none.
  placeholder as String or Null

  // Text shown while the document is empty; null for none.
  placeholder=(value as String or Null)

  // Wraps long lines at the edge (off by default: they scroll sideways).
  lineWrap as Bool

  // Wraps long lines at the edge (off by default: they scroll sideways).
  lineWrap=(value as Bool)

  // Completions for one place, worked out by the app (the values an argument
  // takes: `"left"`, a record's keys). Offered while the caret is there,
  // inside a string literal too; the list opens by itself when a new place
  // arrives under the caret. Data only; null offers none.
  contextCompletions as CodeEditorContextCompletion or Null

  // Completions for one place, worked out by the app (the values an argument
  // takes: `"left"`, a record's keys). Offered while the caret is there,
  // inside a string literal too; the list opens by itself when a new place
  // arrives under the caret. Data only; null offers none.
  contextCompletions=(value as CodeEditorContextCompletion)

  // Gutter marks + squiggles, each message shown on hover. `line` is 1-based;
  // `col`/`endCol` narrow the squiggle to a span of the line. The renderer
  // clamps to the live document, so a stale marker from an earlier run cannot
  // point past the end. An empty list clears every mark and hides the lint
  // gutter.
  diagnostics as List(of CodeEditorDiagnostic)

  // Gutter marks + squiggles, each message shown on hover. `line` is 1-based;
  // `col`/`endCol` narrow the squiggle to a span of the line. The renderer
  // clamps to the live document, so a stale marker from an earlier run cannot
  // point past the end. An empty list clears every mark and hides the lint
  // gutter.
  diagnostics=(value as List(of CodeEditorDiagnostic))

  // Thin rules above these 1-based lines — a code editor's procedure
  // separators. Data only: the app decides where procedures begin.
  separators as List(of Num)

  // Thin rules above these 1-based lines — a code editor's procedure
  // separators. Data only: the app decides where procedures begin.
  separators=(value as List(of Num))

  // Show the breakpoint gutter with a mark on each 1-based line, or remove
  // the gutter with `null`. A click in the gutter reports
  // `onToggleBreakpoint`, and the app decides. Marks follow the text as it is
  // edited (a line inserted above moves them down; deleting a marked line
  // drops its mark) and `onBreakpointsMoved` reports the new set.
  breakpoints as List(of Num) or Null

  // Show the breakpoint gutter with a mark on each 1-based line, or remove
  // the gutter with `null`. A click in the gutter reports
  // `onToggleBreakpoint`, and the app decides. Marks follow the text as it is
  // edited (a line inserted above moves them down; deleting a marked line
  // drops its mark) and `onBreakpointsMoved` reports the new set.
  breakpoints=(value as List(of Num) or Null)

  // Show the run gutter with a ▶ beside each marked test line, tinted by its
  // last result, or remove the gutter with `null` (the default). An empty
  // list keeps the gutter with no marks. A click on a ▶ reports
  // `onTestMarkClick`; the app decides what runs.
  testMarks as List(of CodeEditorTestMark) or Null

  // Show the run gutter with a ▶ beside each marked test line, tinted by its
  // last result, or remove the gutter with `null` (the default). An empty
  // list keeps the gutter with no marks. A click on a ▶ reports
  // `onTestMarkClick`; the app decides what runs.
  testMarks=(value as List(of CodeEditorTestMark) or Null)

  // Highlight the 1-based line a stopped program resumes at; `null` clears
  // it. The line is also scrolled into view.
  executionLine as Num or Null

  // Highlight the 1-based line a stopped program resumes at; `null` clears
  // it. The line is also scrolled into view.
  executionLine=(value as Num or Null)

  // Report the expression the pointer rests on (`onHoverExpression`), so the
  // app can answer with `dataTip` — a debugger's data tips.
  dataTips as Bool

  // Report the expression the pointer rests on (`onHoverExpression`), so the
  // app can answer with `dataTip` — a debugger's data tips.
  dataTips=(value as Bool)

  // The tip for the last hover: shown under the expression while the pointer
  // stays on it. A tip for another place is ignored; null hides. `detail`
  // adds a paragraph under `text`; `link` adds a link at its foot that
  // reports `onDataTipLink`.
  dataTip as CodeEditorDataTip or Null

  // The tip for the last hover: shown under the expression while the pointer
  // stays on it. A tip for another place is ignored; null hides. `detail`
  // adds a paragraph under `text`; `link` adds a link at its foot that
  // reports `onDataTipLink`.
  dataTip=(value as CodeEditorDataTip)

  // The regions a fold gutter offers to fold (1-based lines; the `from` line
  // stays visible), or null for no fold gutter at all. Data only: the app
  // decides what a region is (Wrench: its classes and members). Folds already
  // made follow the text; a region that no longer exists unfolds.
  foldRanges as List(of CodeEditorFoldRange) or Null

  // The regions a fold gutter offers to fold (1-based lines; the `from` line
  // stays visible), or null for no fold gutter at all. Data only: the app
  // decides what a region is (Wrench: its classes and members). Folds already
  // made follow the text; a region that no longer exists unfolds.
  foldRanges=(value as List(of CodeEditorFoldRange) or Null)

  // Signature help: every way to call what the caret is inside, the one the
  // arguments match, and the parameter being typed — drawn in a popup over
  // the call that, like completion's list, stays inside the editor. Data
  // only: the app decides when it shows (a typed `(` or `,`) and what it
  // says; null hides it.
  signatureHelp as CodeEditorSignatureHelp or Null

  // Signature help: every way to call what the caret is inside, the one the
  // arguments match, and the parameter being typed — drawn in a popup over
  // the call that, like completion's list, stays inside the editor. Data
  // only: the app decides when it shows (a typed `(` or `,`) and what it
  // says; null hides it.
  signatureHelp=(value as CodeEditorSignatureHelp)

  // Mark every occurrence of the symbol under the caret (document highlight):
  // a declaration differently from a use. The marks follow the text as it is
  // edited until the next list replaces them; an empty list (the default)
  // draws nothing.
  highlights as List(of CodeEditorHighlight)

  // Mark every occurrence of the symbol under the caret (document highlight):
  // a declaration differently from a use. The marks follow the text as it is
  // edited until the next list replaces them; an empty list (the default)
  // draws nothing.
  highlights=(value as List(of CodeEditorHighlight))

  // Classify names (semantic colouring): each token draws over the syntax
  // colouring by what it is — a class, a field, a parameter — and how
  // (static, the library's, deprecated). The marks follow edits until the
  // next list replaces them; an empty list (the default) draws nothing.
  semanticTokens as List(of CodeEditorSemanticToken)

  // Classify names (semantic colouring): each token draws over the syntax
  // colouring by what it is — a class, a field, a parameter — and how
  // (static, the library's, deprecated). The marks follow edits until the
  // next list replaces them; an empty list (the default) draws nothing.
  semanticTokens=(value as List(of CodeEditorSemanticToken))

  // Draw inlay hints — a parameter's name before an argument, a variable's
  // class after its name — that are never part of the text. They follow edits
  // until the next list replaces them; an empty list (the default) draws
  // nothing.
  inlayHints as List(of CodeEditorInlayHint)

  // Draw inlay hints — a parameter's name before an argument, a variable's
  // class after its name — that are never part of the text. They follow edits
  // until the next list replaces them; an empty list (the default) draws
  // nothing.
  inlayHints=(value as List(of CodeEditorInlayHint))

  // Lightbulbs on these 1-based lines (code actions are offered there), or
  // null for no lightbulb gutter at all (the default). An empty list keeps
  // the gutter, so the text does not shift as lightbulbs come and go. A click
  // reports `onCodeActionClick`; the app decides what shows.
  codeActions as List(of Num) or Null

  // Lightbulbs on these 1-based lines (code actions are offered there), or
  // null for no lightbulb gutter at all (the default). An empty list keeps
  // the gutter, so the text does not shift as lightbulbs come and go. A click
  // reports `onCodeActionClick`; the app decides what shows.
  codeActions=(value as List(of Num) or Null)

  // Loads a new document (replacing the text, its history and marks).
  doc(document as String) as CodeEditor

  // The language it colours and folds (null: plain text).
  language() as CodeEditor

  // The language it colours and folds (null: plain text).
  language(language as "markdown" or "html" or "wren" or "json" or "typescript") as CodeEditor

  // The language it colours and folds (null: plain text).
  getLanguage() as "markdown" or "html" or "wren" or "json" or "typescript" or Null

  // Whether the text can be edited.
  readOnly(readOnly as Bool) as CodeEditor

  // Whether the text is read-only.
  isReadOnly() as Bool

  // Shows line numbers in a gutter.
  lineNumbers() as CodeEditor

  // Shows line numbers in a gutter.
  lineNumbers(lineNumbers as Bool) as CodeEditor

  // Whether line numbers show in a gutter.
  isLineNumbers() as Bool

  // A command line (a REPL prompt, a watch's expression): Enter reports
  // `onSubmit` (Shift+Enter breaks the line), and Up on the first line or
  // Down on the last reports `onHistoryStep`. An open completion list keeps
  // those keys. It wears the text field's face (a thin accent border, an
  // outline while focused) and is as tall as its lines, up to six.
  commandLine() as CodeEditor

  // A command line (a REPL prompt, a watch's expression): Enter reports
  // `onSubmit` (Shift+Enter breaks the line), and Up on the first line or
  // Down on the last reports `onHistoryStep`. An open completion list keeps
  // those keys. It wears the text field's face (a thin accent border, an
  // outline while focused) and is as tall as its lines, up to six.
  commandLine(on as Bool) as CodeEditor

  // Let a surrounding prompt row supply the editor's background.
  transparentBackground() as CodeEditor

  // Let a surrounding prompt row supply the editor's background.
  transparentBackground(on as Bool) as CodeEditor

  // Whether a surrounding prompt row supplies the editor's background.
  isTransparentBackground() as Bool

  // Text shown while the document is empty; null for none.
  placeholder() as CodeEditor

  // Text shown while the document is empty; null for none.
  placeholder(text as String) as CodeEditor

  // The text shown while the document is empty, or null for none.
  getPlaceholder() as String or Null

  // A code sample in a page (Help's examples): as tall as its document, in a
  // thin frame, so nothing scrolls up and down and the page's own scroll
  // carries it. The height follows the document; long lines still scroll
  // sideways. Pair it with `readOnly(true)` for a sample nobody edits.
  fitContent() as CodeEditor

  // Wraps long lines at the edge (off by default: they scroll sideways).
  lineWrap() as CodeEditor

  // Wraps long lines at the edge (off by default: they scroll sideways).
  lineWrap(on as Bool) as CodeEditor

  // Whether long lines wrap at the edge.
  isLineWrap() as Bool

  // The completion vocabulary: bare words complete from `symbols`, and
  // `<Name>.` completes from that symbol's `members`. Data, not a callback —
  // no app parsing runs inside the renderer. `null` turns completion off.
  completions(completions as CodeEditorCompletionScope) as CodeEditor

  // Completions for one place, worked out by the app (the values an argument
  // takes: `"left"`, a record's keys). Offered while the caret is there,
  // inside a string literal too; the list opens by itself when a new place
  // arrives under the caret. Data only; null offers none.
  contextCompletions(value as CodeEditorContextCompletion) as CodeEditor

  // The completions offered for one place, or null for none.
  getContextCompletions() as CodeEditorContextCompletion or Null

  // Gutter marks + squiggles, each message shown on hover. `line` is 1-based;
  // `col`/`endCol` narrow the squiggle to a span of the line. The renderer
  // clamps to the live document, so a stale marker from an earlier run cannot
  // point past the end. An empty list clears every mark and hides the lint
  // gutter.
  diagnostics(diagnostics as List(of CodeEditorDiagnostic)) as CodeEditor

  // The gutter marks and squiggles given last.
  getDiagnostics() as List(of CodeEditorDiagnostic)

  // Thin rules above these 1-based lines — a code editor's procedure
  // separators. Data only: the app decides where procedures begin.
  separators(lines as List(of Num)) as CodeEditor

  // The 1-based lines that have a rule above them.
  getSeparators() as List(of Num)

  // Show the breakpoint gutter with a mark on each 1-based line, or remove
  // the gutter with `null`. A click in the gutter reports
  // `onToggleBreakpoint`, and the app decides. Marks follow the text as it is
  // edited (a line inserted above moves them down; deleting a marked line
  // drops its mark) and `onBreakpointsMoved` reports the new set.
  breakpoints() as CodeEditor

  // Show the breakpoint gutter with a mark on each 1-based line, or remove
  // the gutter with `null`. A click in the gutter reports
  // `onToggleBreakpoint`, and the app decides. Marks follow the text as it is
  // edited (a line inserted above moves them down; deleting a marked line
  // drops its mark) and `onBreakpointsMoved` reports the new set.
  breakpoints(lines as List(of Num)) as CodeEditor

  // The 1-based lines with a breakpoint mark, or null where there is no
  // breakpoint gutter.
  getBreakpoints() as List(of Num) or Null

  // Show the run gutter with a ▶ beside each marked test line, tinted by its
  // last result, or remove the gutter with `null` (the default). An empty
  // list keeps the gutter with no marks. A click on a ▶ reports
  // `onTestMarkClick`; the app decides what runs.
  testMarks() as CodeEditor

  // Show the run gutter with a ▶ beside each marked test line, tinted by its
  // last result, or remove the gutter with `null` (the default). An empty
  // list keeps the gutter with no marks. A click on a ▶ reports
  // `onTestMarkClick`; the app decides what runs.
  testMarks(marks as List(of CodeEditorTestMark)) as CodeEditor

  // The run gutter's test marks, or null where there is no run gutter.
  getTestMarks() as List(of CodeEditorTestMark) or Null

  // Highlight the 1-based line a stopped program resumes at; `null` clears
  // it. The line is also scrolled into view.
  executionLine() as CodeEditor

  // Highlight the 1-based line a stopped program resumes at; `null` clears
  // it. The line is also scrolled into view.
  executionLine(line as Num) as CodeEditor

  // The 1-based line a stopped program resumes at, or null for none.
  getExecutionLine() as Num or Null

  // Report the expression the pointer rests on (`onHoverExpression`), so the
  // app can answer with `dataTip` — a debugger's data tips.
  dataTips(on as Bool) as CodeEditor

  // Whether the editor reports the expression the pointer rests on.
  isDataTips() as Bool

  // The tip for the last hover: shown under the expression while the pointer
  // stays on it. A tip for another place is ignored; null hides. `detail`
  // adds a paragraph under `text`; `link` adds a link at its foot that
  // reports `onDataTipLink`.
  dataTip(tip as CodeEditorDataTip) as CodeEditor

  // The tip shown for the last hover, or null for none.
  getDataTip() as CodeEditorDataTip or Null

  // The regions a fold gutter offers to fold (1-based lines; the `from` line
  // stays visible), or null for no fold gutter at all. Data only: the app
  // decides what a region is (Wrench: its classes and members). Folds already
  // made follow the text; a region that no longer exists unfolds.
  foldRanges() as CodeEditor

  // The regions a fold gutter offers to fold (1-based lines; the `from` line
  // stays visible), or null for no fold gutter at all. Data only: the app
  // decides what a region is (Wrench: its classes and members). Folds already
  // made follow the text; a region that no longer exists unfolds.
  foldRanges(ranges as List(of CodeEditorFoldRange)) as CodeEditor

  // The regions the fold gutter offers, or null where there is no fold
  // gutter.
  getFoldRanges() as List(of CodeEditorFoldRange) or Null

  // Signature help: every way to call what the caret is inside, the one the
  // arguments match, and the parameter being typed — drawn in a popup over
  // the call that, like completion's list, stays inside the editor. Data
  // only: the app decides when it shows (a typed `(` or `,`) and what it
  // says; null hides it.
  signatureHelp(help as CodeEditorSignatureHelp) as CodeEditor

  // The signature help shown, or null for none.
  getSignatureHelp() as CodeEditorSignatureHelp or Null

  // Mark every occurrence of the symbol under the caret (document highlight):
  // a declaration differently from a use. The marks follow the text as it is
  // edited until the next list replaces them; an empty list (the default)
  // draws nothing.
  highlights(highlights as List(of CodeEditorHighlight)) as CodeEditor

  // The occurrences marked by document highlight.
  getHighlights() as List(of CodeEditorHighlight)

  // Classify names (semantic colouring): each token draws over the syntax
  // colouring by what it is — a class, a field, a parameter — and how
  // (static, the library's, deprecated). The marks follow edits until the
  // next list replaces them; an empty list (the default) draws nothing.
  semanticTokens(tokens as List(of CodeEditorSemanticToken)) as CodeEditor

  // The names classified for semantic colouring.
  getSemanticTokens() as List(of CodeEditorSemanticToken)

  // Draw inlay hints — a parameter's name before an argument, a variable's
  // class after its name — that are never part of the text. They follow edits
  // until the next list replaces them; an empty list (the default) draws
  // nothing.
  inlayHints(hints as List(of CodeEditorInlayHint)) as CodeEditor

  // The inlay hints drawn.
  getInlayHints() as List(of CodeEditorInlayHint)

  // Lightbulbs on these 1-based lines (code actions are offered there), or
  // null for no lightbulb gutter at all (the default). An empty list keeps
  // the gutter, so the text does not shift as lightbulbs come and go. A click
  // reports `onCodeActionClick`; the app decides what shows.
  codeActions() as CodeEditor

  // Lightbulbs on these 1-based lines (code actions are offered there), or
  // null for no lightbulb gutter at all (the default). An empty list keeps
  // the gutter, so the text does not shift as lightbulbs come and go. A click
  // reports `onCodeActionClick`; the app decides what shows.
  codeActions(lines as List(of Num)) as CodeEditor

  // The 1-based lines with a lightbulb, or null where there is no lightbulb
  // gutter.
  getCodeActions() as List(of Num) or Null

  // Fold every innermost region `foldRanges` offers (one that holds no
  // other): members fold and the classes around them stay open, so the text
  // reads as its outline.
  foldAll() as CodeEditor

  // Unfold everything.
  unfoldAll() as CodeEditor

  // Where the caret is drawn, in the page's client coordinates (the space a
  // right-click reports and a popover anchors in), or null before the editor
  // is laid out. An inline prompt (Rename) anchors here.
  caretBounds() as ScreenBounds or Null

  // The selected text when it is on one line, else the expression at the
  // caret ("text1.text"); "" when there is none. For a Quick Watch.
  expressionAtCaret() as String

  // The text now.
  getValue() as String

  // Replaces the text (the same as `doc`).
  setValue(document as String) as CodeEditor

  // Where the caret is: its line and column, 1-based.
  getSelection() as CodeEditorSelection

  // The main selection's extent, `from` before `to`; the two are equal when
  // nothing is selected. Format Selection and Extract Method read it.
  selectionRange() as CodeEditorSelectionRange

  // Whether there is an edit to undo.
  canUndo() as Bool

  // Whether there is an undone edit to redo.
  canRedo() as Bool

  // The undo history's step names — applied events oldest first, undone
  // events next-redo first. Changes arrive with `onChange`.
  history() as CodeEditorHistory

  // Replace spans of the document (1-based, end exclusive) as ONE undo step
  // named `label` — a rename's edits. Unlike `setValue`, the caret,
  // bookmarks, folds and breakpoints follow the text, and the change is
  // reported through `onChange` as the user's edit.
  applyEdits(edits as List(of CodeEditorTextEdit)) as CodeEditor

  // Replace spans of the document (1-based, end exclusive) as ONE undo step
  // named `label` — a rename's edits. Unlike `setValue`, the caret,
  // bookmarks, folds and breakpoints follow the text, and the change is
  // reported through `onChange` as the user's edit.
  applyEdits(edits as List(of CodeEditorTextEdit), label as String) as CodeEditor

  // Name the undo step of the next document change the program makes
  // (`setValue` of a restored version, say). Typing names its own steps.
  labelNextEdit(label as String) as CodeEditor

  // Undoes the last edit.
  undo() as CodeEditor

  // Redoes the last undone edit.
  redo() as CodeEditor

  // Bookmarks — marks on lines that follow the text as it is edited
  // (replacing the whole document clears them). Toggle acts on the caret's
  // line; next/previous move the caret, wrapping around.
  toggleBookmark() as CodeEditor

  // Moves the caret to the next bookmarked line (wrapping round).
  nextBookmark() as CodeEditor

  // Moves the caret to the previous bookmarked line (wrapping round).
  previousBookmark() as CodeEditor

  // Removes every bookmark.
  clearBookmarks() as CodeEditor

  // How many lines are bookmarked.
  bookmarkCount() as Num

  // Close the completion list; true when one was open. Escape closes an open
  // completion list inside the editor before bubbling to an enclosing dialog.
  closeCompletion() as Bool

  // Open the in-editor find/replace panel (also bound to mod+f inside the
  // editor). For an app's Edit ▸ Find menu item.
  openSearch() as CodeEditor

  // Selects the next match of the find panel's text.
  findNext() as CodeEditor

  // Selects the previous match of the find panel's text.
  findPrevious() as CodeEditor

  // Move the caret to a 1-based line/column and scroll it into view.
  setSelection(selection as CodeEditorSelection) as CodeEditor

  // Types text at the caret (replacing the selection).
  insertAtCursor(text as String) as CodeEditor

  // Adds text as a line of its own at the end and puts the caret there (at
  // `cursorOffset` into it, or after it).
  insertAtEnd(text as String) as CodeEditor

  // Adds text as a line of its own at the end and puts the caret there (at
  // `cursorOffset` into it, or after it).
  insertAtEnd(text as String, cursorOffset as Num) as CodeEditor

  // Adds a line at the end.
  appendLine(text as String) as CodeEditor

  // Replaces the whole text as one edit that can be undone (`doc` loads a new
  // document instead).
  replaceAll(text as String) as CodeEditor

  // The text changed (by typing or from code): the text now.
  onChange(fn as Fn(CodeEditorChangeEvent))

  // The user changed the text (typing, pasting, undo), not code.
  onUserEdit(fn as Fn(CodeEditorUserEditEvent))

  // The caret moved.
  onSelectionChange(fn as Fn(CodeEditorSelection))

  // A click in the breakpoint gutter, with the 1-based line clicked.
  onToggleBreakpoint(fn as Fn(CodeEditorToggleBreakpointEvent))

  // An edit moved breakpoint marks; `lines` is the whole new set.
  onBreakpointsMoved(fn as Fn(CodeEditorBreakpointsMovedEvent))

  // With `dataTips(true)`: the pointer rests on an expression, or left it
  // (null). Answer with `dataTip`.
  onHoverExpression(fn as Fn(CodeEditorHover or Null))

  // With `commandLine()`: Enter submitted this document.
  onSubmit(fn as Fn(CodeEditorSubmitEvent))

  // With `commandLine()`: Up on the first line (previous) or Down on the last
  // (next) asked for a history step.
  onHistoryStep(fn as Fn(CodeEditorHistoryStepEvent))

  // The completion list opened (true) or closed (false).
  onCompletionChange(fn as Fn(CodeEditorCompletionChangeEvent))

  // A lightbulb was clicked: its 1-based line and where it is drawn (a menu
  // of the line's code actions opens under it).
  onCodeActionClick(fn as Fn(CodeEditorCodeActionClickEvent))

  // A test's ▶ was clicked: its 1-based line and where it is drawn.
  onTestMarkClick(fn as Fn(CodeEditorTestMarkClickEvent))

  // The link of the data tip shown for this place was clicked.
  onDataTipLink(fn as Fn(CodeEditorSelection))
}

// The card the program owning a letter's kind draws for it: a Calendar invite
// with its Accept and Decline buttons, or Atlas's directions.
class Preview is Widget {
  // An empty preview.
  construct new()

  // Shows the card for the letter with mailbox id `id` (null: nothing). The
  // same id again changes nothing.
  letter as String or Null

  // Shows the card for the letter with mailbox id `id` (null: nothing). The
  // same id again changes nothing.
  letter=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // The text shown while the card is on its way, and when there is no card
  // for the letter.
  fallback as String

  // The text shown while the card is on its way, and when there is no card
  // for the letter.
  fallback=(value as String)

  // Shows the card for the letter with mailbox id `id` (null: nothing). The
  // same id again changes nothing.
  letter() as Preview

  // Shows the card for the letter with mailbox id `id` (null: nothing). The
  // same id again changes nothing.
  letter(id as String) as Preview

  // The mailbox id of the letter it shows, as last given.
  getLetter() as String or Null

  // `letter()` that follows a signal (the letter picked in a list).
  bindLetter(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as Preview

  // The text shown while the card is on its way, and when there is no card
  // for the letter.
  fallback(text as String) as Preview

  // The text shown while there is no card.
  getFallback() as String
}

// An output transcript and an optional command line. Evaluation, continuation
// parsing, and persistence belong to the caller. The command line is a code
// editor, so Tab indents (and accepts an open completion), as in any.
class Console is Widget {
  // A transcript with a prompt, unless `prompt` is null (a print sink).
  construct new()

  // A transcript with a prompt, unless `prompt` is null (a print sink).
  construct new(options as ConsoleOptions)

  // Whether entered lines join the history (a busy evaluator can still
  // receive and echo submissions without saving them).
  recordHistory as Bool

  // Whether entered lines join the history (a busy evaluator can still
  // receive and echo submissions without saving them).
  recordHistory=(value as Bool)

  // Marks the prompt as continuing an unfinished entry.
  continuation as Bool

  // Marks the prompt as continuing an unfinished entry.
  continuation=(value as Bool)

  // Adds a line, or several, to the transcript (shown in batches, so a flood
  // of output does not stall the desktop).
  appendEntries(entry as List(of ConsoleEntry) or ConsoleEntry) as Console

  // Copy the entire transcript, including queued and offscreen entries.
  copyOutput() as Console

  // Whether entered lines join the history (a busy evaluator can still
  // receive and echo submissions without saving them).
  recordHistory(enabled as Bool) as Console

  // Whether entered lines join the history.
  isRecordHistory() as Bool

  // The lines entered so far, oldest first (what Up recalls).
  getHistory() as List(of String)

  // Replaces the history (a saved session's, say).
  setHistory(history as List(of String)) as Console

  // The prompt's editor, for a language service to wire (completion, hover,
  // signature help); null for a print sink.
  promptEditor() as CodeEditor or Null

  // Puts the keyboard in the prompt.
  focusPrompt() as Console

  // Marks the prompt as continuing an unfinished entry.
  continuation(value as Bool) as Console

  // Whether the prompt is marked as continuing an unfinished entry.
  isContinuation() as Bool

  // Empties the transcript.
  clear() as Console

  // The user entered a line at the prompt.
  onSubmit(fn as Fn(ConsoleSubmission))

  // A linked entry (`ConsoleEntry.link`) was clicked.
  onLinkActivate(fn as Fn(ConsoleEntry))

  // The history changed: a line was entered, or it was replaced.
  onHistoryChange(fn as Fn(ConsoleHistoryChangeEvent))

  // The prompt's text changed: typed (`replaced` false), or put there by the
  // Console — a submit's clear, a history recall — which the editor reports
  // as no edit of its own.
  onPromptChange(fn as Fn(ConsolePromptChangeEvent))
}

// A styled document, rendered: headings, lists, tables, code, quotes and
// images, in a readable look (Help's by default).
class MarkdownView is Widget {
  // A view of a document (none: empty until `document`).
  construct new()

  // A view of a document (none: empty until `document`).
  construct new(document as StyledDocument)

  // The document to show.
  document as StyledDocument

  // The document to show.
  document=(value as StyledDocument or Signal(of StyledDocument) or Computed(of StyledDocument) or (Fn() as StyledDocument))

  // Shows Markdown text — headings, lists, emphasis, code, links, tables — as
  // the document.
  markdown as String

  // Shows Markdown text — headings, lists, emphasis, code, links, tables — as
  // the document.
  markdown=(value as String)

  // Resolve resource-keyed images: a ready source shows, loading and hidden
  // images take no space, a missing one says so.
  resources as List(of DocumentResource)

  // Resolve resource-keyed images: a ready source shows, loading and hidden
  // images take no space, a missing one says so.
  resources=(value as List(of DocumentResource))

  // Window top-level blocks in an owning scroll viewport. The scroller must
  // wrap this view and be the only vertical scroller between them. Pass null
  // to detach; a detached view returns to full document layout. Offscreen
  // blocks are absent from native selection/copy and browser Find. Short
  // documents and float/embed layouts retain the full document tree.
  virtualizeIn() as MarkdownView

  // Window top-level blocks in an owning scroll viewport. The scroller must
  // wrap this view and be the only vertical scroller between them. Pass null
  // to detach; a detached view returns to full document layout. Offscreen
  // blocks are absent from native selection/copy and browser Find. Short
  // documents and float/embed layouts retain the full document tree.
  virtualizeIn(scroller as Widget) as MarkdownView

  // The document to show.
  document(document as StyledDocument) as MarkdownView

  // The document shown.
  getDocument() as StyledDocument

  // Shows Markdown text — headings, lists, emphasis, code, links, tables — as
  // the document.
  markdown(text as String) as MarkdownView

  // The Markdown text given to `markdown` ("" once a document is given
  // instead).
  getMarkdown() as String

  // `document()` that follows a signal.
  bindDocument(signal as Signal(of StyledDocument) or Computed(of StyledDocument) or (Fn() as StyledDocument)) as MarkdownView

  // Change the look; unspecified fields keep the default document look.
  look(look as DocumentLookOverrides) as MarkdownView

  // Resolve resource-keyed images: a ready source shows, loading and hidden
  // images take no space, a missing one says so.
  resources(resources as List(of DocumentResource)) as MarkdownView

  // The resources the document's resource-keyed images resolve to.
  getResources() as List(of DocumentResource)

  // For a document somebody else wrote: from now on its pictures from the web
  // are not loaded, and this is the bar that says so. It shows only while the
  // document has some; its Show Pictures loads them in this view from then on
  // (`documentFrom`: whose). Place it above the view.
  pictureBar() as Notice

  // Whose the documents given from now on are, for the picture bar: `key`
  // tells people apart and `name` is shown. A yes there covers the documents
  // of that one only. Say it before the document.
  documentFrom(key as String, name as String) as MarkdownView

  // Fills the `embed` blocks with `key` with a widget (null leaves them
  // empty). The view owns the widget from then on: it disposes the one a key
  // held before, and every one when it is itself disposed.
  embed(key as String) as MarkdownView

  // Fills the `embed` blocks with `key` with a widget (null leaves them
  // empty). The view owns the widget from then on: it disposes the one a key
  // held before, and every one when it is itself disposed.
  embed(key as String, widget as Widget) as MarkdownView

  // Disposes every embedded widget (a new page brings its own).
  clearEmbeds() as MarkdownView
}

// A word processor's page: styled text with headings, lists, links, colours
// and floating embeds, shared as HTML with existing peers. Formatting
// commands act on the selection. The browser's editing surface stays in the
// renderer.
class RichTextEditor is Widget {
  // An empty editor with a profile's look and commands (`word-processor`, the
  // one there is, when none is given: a Wrench form's editor).
  construct new()

  // An empty editor with a profile's look and commands (`word-processor`, the
  // one there is, when none is given: a Wrench form's editor).
  construct new(profile as "word-processor" or "text-box")

  // Allow links whose URL scheme is in `schemes` (lowercase scheme names).
  // Evaluated synchronously by the host without blocking on the program's
  // thread.
  allowedLinkSchemes as List(of String)

  // Allow links whose URL scheme is in `schemes` (lowercase scheme names).
  // Evaluated synchronously by the host without blocking on the program's
  // thread.
  allowedLinkSchemes=(value as List(of String))

  // Schemes whose link clicks the program intercepts synchronously
  // (preventing the editor's default navigation) and handles asynchronously
  // in `onLinkClick`.
  handledLinkSchemes as List(of String)

  // Schemes whose link clicks the program intercepts synchronously
  // (preventing the editor's default navigation) and handles asynchronously
  // in `onLinkClick`.
  handledLinkSchemes=(value as List(of String))

  // Declared synchronous paste policy evaluated during keyboard paste so the
  // host can answer without blocking on the program's thread. Pass `null` to
  // clear it.
  pastePolicy as RichTextPastePolicy or Null

  // Declared synchronous paste policy evaluated during keyboard paste so the
  // host can answer without blocking on the program's thread. Pass `null` to
  // clear it.
  pastePolicy=(value as RichTextPastePolicy)

  // Declared synchronous keydown verdict rules evaluated on the host before
  // relaying the key to `onKeys`.
  keyPolicy as List(of RichTextKeyPolicyRule)

  // Declared synchronous keydown verdict rules evaluated on the host before
  // relaying the key to `onKeys`.
  keyPolicy=(value as List(of RichTextKeyPolicyRule))

  // Capture accepted editing work for persistence. Later input belongs to a
  // later checkpoint; callers must retain request order when writing
  // snapshots.
  checkpointHtml() as String

  // Resolve after the editor's initial document has been admitted and
  // presented.
  whenPresented()

  // Await the accepted export snapshot, resolving live theme colors in the
  // host.
  checkpointStandaloneHtml() as String

  // Capture the accepted shared document tree for renderer-neutral export.
  checkpointTree() as RichTextTreeNode

  // One accepted revision for both the interoperable HTML channel and tree.
  checkpointDocument() as RichTextDocumentSnapshot

  // The content as HTML for collaboration; theme colours stay theme colours.
  getHtml() as String

  // The markup for a file that leaves the desktop: every theme colour is
  // written as the colour it paints now.
  getStandaloneHtml() as String

  // Await document admission and presentation before establishing a save
  // baseline.
  loadHtml(html as String) as String

  // Await remote document admission without resetting an equivalent baseline.
  receiveHtml(html as String) as String

  // Undo or redo one accepted edit and await its presentation.
  historyAction(action as "undo" or "redo") as String

  // Null identifies the legacy browser owner, which does not expose its
  // stack.
  history() as RichTextHistory or Null

  // Replaces the content with HTML. Before the editor is on screen (a form's
  // Load), it is kept and loaded when the editor is.
  setHtml(html as String) as RichTextEditor

  // The content as a styled document (runs, headings, lists, quotes, code,
  // tables). Images and embeds have no styled-document form yet.
  getDocument() as StyledDocument

  // Replace the content with a styled document (markdownDocument(src)…).
  setDocument(document as StyledDocument) as RichTextEditor

  // The content's text, without formatting.
  plainText() as String

  // How many characters the text has (the positions a range counts in).
  length() as Num

  // The selection now, or null when the editor has none.
  selection() as RichTextSelection or Null

  // Selects a range of the text.
  select(selection as RichTextRange) as RichTextEditor

  // The selected text.
  selectedText() as String

  // Applies a formatting command to the selection (`bold`, `justifyCenter`,
  // `formatBlock` with `h1`, `fontSize` with a size…).
  format(command as "bold" or "italic" or "underline" or "strikeThrough" or "subscript" or "superscript" or "justifyLeft" or "justifyCenter" or "justifyRight" or "insertUnorderedList" or "insertOrderedList" or "outdent" or "indent" or "undo" or "redo" or "cut" or "copy" or "formatBlock" or "fontName" or "fontSize" or "foreColor") as RichTextEditor

  // Applies a formatting command to the selection (`bold`, `justifyCenter`,
  // `formatBlock` with `h1`, `fontSize` with a size…).
  format(command as "bold" or "italic" or "underline" or "strikeThrough" or "subscript" or "superscript" or "justifyLeft" or "justifyCenter" or "justifyRight" or "insertUnorderedList" or "insertOrderedList" or "outdent" or "indent" or "undo" or "redo" or "cut" or "copy" or "formatBlock" or "fontName" or "fontSize" or "foreColor", value as String) as RichTextEditor

  // Colour the selection. Pass `colorPaint(color)`: a theme colour or a
  // light/dark pair stays live in the document, following the accent and the
  // mode; a fixed colour is stored as itself.
  textColor(color as ThemeColor) as RichTextEditor

  // Which of `commands` are on at the selection, and its block style (`P`,
  // `H1`…).
  formatState(commands as List(of "bold" or "italic" or "underline" or "strikeThrough" or "subscript" or "superscript" or "justifyLeft" or "justifyCenter" or "justifyRight" or "insertUnorderedList" or "insertOrderedList" or "outdent" or "indent" or "undo" or "redo" or "cut" or "copy" or "formatBlock" or "fontName" or "fontSize" or "foreColor")) as RichTextFormatState

  // Insert inline HTML at the selection (or over `at`) and await
  // presentation.
  insertInline(html as String) as String

  // Insert inline HTML at the selection (or over `at`) and await
  // presentation.
  insertInline(html as String, at as RichTextRange) as String

  // The text position at a point in the editor, in pixels from its left and
  // top edges (a drop's place, as `onDrop` reports it), or null when the
  // point is not over its text.
  offsetAt(x as Num, y as Num) as Num or Null

  // The link at a text position, or null.
  linkAt(at as Num) as RichTextLinkInfo or Null

  // Link a range to an address (null unlinks it), optionally replacing its
  // text.
  setLink(range as RichTextRange) as String

  // Link a range to an address (null unlinks it), optionally replacing its
  // text.
  setLink(range as RichTextRange, href as String) as String

  // Link a range to an address (null unlinks it), optionally replacing its
  // text.
  setLink(range as RichTextRange, href as String, text as String) as String

  // Marks ranges (a find's matches), one of them as the current.
  setHighlights(ranges as List(of RichTextRange), activeIndex as Num) as RichTextEditor

  // Removes the marks `setHighlights` made.
  clearHighlights() as RichTextEditor

  // Scrolls a marked range into view and makes it the current.
  revealHighlight(index as Num) as RichTextEditor

  // Await one replacement batch before refreshing search or persisting it.
  replaceRanges(ranges as List(of RichTextRange), text as String) as String

  // Replaces a range with plain text.
  replaceRange(range as RichTextRange, text as String) as RichTextEditor

  // Paste plain text over `range`, line breaks included, leaving the caret
  // after it. Fires no input event: the caller records the edit.
  pasteText(range as RichTextRange, text as String) as String

  // The embed that is selected, or null.
  selectedEmbed() as RichTextEmbedInfo or Null

  // Where an embed is on screen, or null when it is gone.
  embedRect(embedId as String) as Rect or Null

  // How an embed sits: floated left or right, or inline in the text.
  embedLayout(embedId as String) as "left" or "right" or "inline"

  // An embed's stored text or style (a FancyText's), or null.
  embedAttr(embedId as String, name as "data-text" or "data-style") as String or Null

  // Replace an embed, returning its new id or null when the original is gone.
  replaceEmbed(embedId as String, html as String) as String or Null

  // Delete an embed and await the resulting document.
  removeEmbed(embedId as String) as String

  // Selects an embed (null: none).
  setEmbedSelected() as RichTextEditor

  // Selects an embed (null: none).
  setEmbedSelected(embedId as String) as RichTextEditor

  // Float an embed left or right, or put it inline, then await presentation.
  setEmbedLayout(embedId as String, layout as "left" or "right" or "inline") as String

  // Allow links whose URL scheme is in `schemes` (lowercase scheme names).
  // Evaluated synchronously by the host without blocking on the program's
  // thread.
  allowedLinkSchemes(schemes as List(of String)) as RichTextEditor

  // The custom link schemes allowed by `allowedLinkSchemes`.
  getAllowedLinkSchemes() as List(of String)

  // Schemes whose link clicks the program intercepts synchronously
  // (preventing the editor's default navigation) and handles asynchronously
  // in `onLinkClick`.
  handledLinkSchemes(schemes as List(of String)) as RichTextEditor

  // The link schemes intercepted by `handledLinkSchemes`.
  getHandledLinkSchemes() as List(of String)

  // Declared synchronous paste policy evaluated during keyboard paste so the
  // host can answer without blocking on the program's thread. Pass `null` to
  // clear it.
  pastePolicy(policy as RichTextPastePolicy) as RichTextEditor

  // The declared paste policy (`pastePolicy`), or null when none is set.
  getPastePolicy() as RichTextPastePolicy or Null

  // Declared synchronous keydown verdict rules evaluated on the host before
  // relaying the key to `onKeys`.
  keyPolicy(rules as List(of RichTextKeyPolicyRule)) as RichTextEditor

  // The declared keydown verdict rules (`keyPolicy`).
  getKeyPolicy() as List(of RichTextKeyPolicyRule)

  // Whether the text can be edited.
  setEditable(editable as Bool) as RichTextEditor

  // Whether the text can be edited (setEditable's value).
  isEditable() as Bool

  // Where the editor's page is on screen.
  hostRect() as Rect

  // The content as a PDF file's bytes.
  exportPdf() as Bytes

  // The user typed or deleted: the kind of input, its text, and whether an
  // input method is composing.
  onInput(fn as Fn(RichTextInputSample))

  // Failed host input retains the original rejection value.
  onError(fn as Fn(RichTextEditorErrorEvent))

  // The selection changed.
  onSelectionChange(fn as Fn(RichTextSelection or Null))

  // Show the program's own menu for a right-click (or the menu key) in the
  // editor; the browser's native menu is suppressed while a handler is set.
  // Open it with `openContextMenu(request.x, request.y, …)`.
  onContextMenu(fn as Fn(RichTextContextMenuRequest))

  // An embed was clicked or double-clicked (null: a click outside every
  // embed).
  onEmbedClick(fn as Fn(RichTextEmbedClick or Null))

  // The selected embed moved or resized: its id and where it is now (null:
  // none selected).
  onEmbedGeometry(fn as Fn(RichTextEmbedGeometry or Null))

  // A key went down in the editor.
  onKeys(fn as Fn(RichTextEditorKeysEvent))
}

// A web page in a box: an address or an HTML document. Links and form
// submissions come back as events instead of navigating the desktop; a link
// nobody listens for opens as one in a text does.
class WebView is Widget {
  // An empty view.
  construct new()

  // Shows the page at an address (null: nothing).
  source as String or Null

  // Shows the page at an address (null: nothing).
  source=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Sandboxes the page: it may do only what `permits` allows (`{}` allows
  // nothing — no scripts, a unique origin, no forms). A view never sandboxed
  // lets the page run scripts and submit forms.
  sandbox as WebViewSandbox or Null

  // Sandboxes the page: it may do only what `permits` allows (`{}` allows
  // nothing — no scripts, a unique origin, no forms). A view never sandboxed
  // lets the page run scripts and submit forms.
  sandbox=(value as WebViewSandbox)

  // Draws the frame around the page (true, the default) or none, for a page
  // that sits flush in its pane.
  bordered as Bool

  // Draws the frame around the page (true, the default) or none, for a page
  // that sits flush in its pane.
  bordered=(value as Bool)

  // For documents somebody else wrote (`document`): from now on nothing in
  // them is loaded from the web, and this is the bar that says so. It shows
  // only while the document has something there; its Show Pictures loads it
  // in this view from then on. Place it above the view. A page shown by its
  // address (`source`) is not held.
  pictureBar() as Notice

  // Whose the documents given from now on are, for the picture bar: `key`
  // tells people apart and `name` is shown. A yes there covers the documents
  // of that one only. Say it before the document.
  documentFrom(key as String, name as String) as WebView

  // Shows the page at an address (null: nothing).
  source() as WebView

  // Shows the page at an address (null: nothing).
  source(value as String) as WebView

  // The address shown, or null where it shows none (or HTML text).
  getSource() as String or Null

  // Follows a signal with the address.
  bindSource(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as WebView

  // Shows HTML text; desktopChrome asks the host to style its embedded page.
  document(value as String) as WebView

  // Shows HTML text; desktopChrome asks the host to style its embedded page.
  document(value as String, options as WebViewDocumentOptions) as WebView

  // Follows a signal with the HTML text shown (see `document`); give the view
  // its sandbox first.
  bindDocument(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as WebView

  // Sandboxes the page: it may do only what `permits` allows (`{}` allows
  // nothing — no scripts, a unique origin, no forms). A view never sandboxed
  // lets the page run scripts and submit forms.
  sandbox(permits as WebViewSandbox) as WebView

  // What the page may do, or null where the view was never sandboxed (it may
  // run scripts and submit forms).
  getSandbox() as WebViewSandbox or Null

  // Draws the frame around the page (true, the default) or none, for a page
  // that sits flush in its pane.
  bordered() as WebView

  // Draws the frame around the page (true, the default) or none, for a page
  // that sits flush in its pane.
  bordered(value as Bool) as WebView

  // Whether the page has a frame around it.
  isBordered() as Bool

  // Posts a value (a String, Num, Bool, null, List or Map) to the page's own
  // document.
  postMessage(message as Any) as WebView

  // A form in the page was submitted: its method, fields and action address.
  onForm(fn as Fn(WebViewFormEvent))

  // The page finished loading.
  onLoad(fn as Fn(WebViewLoadEvent))

  // A message from the page (`parent.postMessage(value, "*")`): a String,
  // Num, Bool, null, List or Map. A message carrying binary data is not
  // reported here.
  onMessage(fn as Fn(WebViewMessageEvent))
}

// Shared transport chrome for an AudioPlayer or VideoPlayer. The player owns
// playback; disposing the controls releases only their subscriptions. Space
// toggles playback, Left/Right seek five seconds, Up/Down adjust volume. The
// volume slider keeps its own standard slider keyboard behavior.
class MediaControls is Widget {
  // Controls a player without taking ownership of its lifetime.
  construct new()

  // Controls a player without taking ownership of its lifetime.
  construct new(player as MediaPlayer)

  // Pair these controls with a player. Neither widget owns the other's
  // lifetime.
  player as MediaPlayer or Null

  // Pair these controls with a player. Neither widget owns the other's
  // lifetime.
  player=(value as MediaPlayer or Null or Signal(of MediaPlayer or Null) or Computed(of MediaPlayer or Null) or (Fn() as MediaPlayer or Null))

  // Pair these controls with a player. Neither widget owns the other's
  // lifetime.
  player() as MediaControls

  // Pair these controls with a player. Neither widget owns the other's
  // lifetime.
  player(value as MediaPlayer) as MediaControls

  // Follows a signal of the player these controls are paired with (see
  // `player`).
  bindPlayer(signal as Signal(of MediaPlayer) or Computed(of MediaPlayer) or (Fn() as MediaPlayer)) as MediaControls

  // The player these controls are paired with, or null where there is none.
  getPlayer() as MediaPlayer or Null

  // Offers a save action for the current media. The app supplies file policy.
  onDownload(fn as Fn(MediaControlsDownloadEvent))
}

// What `AudioPlayer` and `VideoPlayer` share: a source, the transport (play,
// pause, seek), and the playback clock as events.
class MediaPlayer is Widget {
  // Plays from this address (null: nothing loaded).
  source as String or Null

  // Plays from this address (null: nothing loaded).
  source=(value as String or Null or Signal(of String or Null) or Computed(of String or Null) or (Fn() as String or Null))

  // Playback volume, from silent (0) to full (1).
  volume as Num

  // Playback volume, from silent (0) to full (1).
  volume=(value as Num)

  // Playback speed, from one quarter to four times normal.
  playbackRate as Num

  // Playback speed, from one quarter to four times normal.
  playbackRate=(value as Num)

  // Silence playback without changing its volume.
  muted as Bool

  // Silence playback without changing its volume.
  muted=(value as Bool)

  // Plays from this address (null: nothing loaded).
  source() as MediaPlayer

  // Plays from this address (null: nothing loaded).
  source(value as String) as MediaPlayer

  // Current source address; reactive when read inside an effect.
  getSource() as String or Null

  // Follows a signal with the source address.
  bindSource(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as MediaPlayer

  // Playback volume, from silent (0) to full (1).
  volume(value as Num) as MediaPlayer

  // Current volume; reactive when read inside an effect.
  getVolume() as Num

  // Playback speed, from one quarter to four times normal.
  playbackRate(value as Num) as MediaPlayer

  // Current playback speed; reactive when read inside an effect.
  getPlaybackRate() as Num

  // Silence playback without changing its volume.
  muted(value as Bool) as MediaPlayer

  // Whether playback is muted; reactive when read inside an effect.
  isMuted() as Bool

  // Loads an address (the same as `source`), finishing once it is set.
  load(url as String)

  // Starts playing; finishes when playback has started, or fails with why it
  // could not (the player is not on screen, the media will not play).
  play()

  // Pauses playback.
  pause() as MediaPlayer

  // Moves the playhead to a time, in seconds from the start.
  seek(seconds as Num) as MediaPlayer

  // Whether it is playing now.
  isPlaying() as Bool

  // The playhead's time, in seconds.
  currentTime() as Num

  // The media's length in seconds (0 until it is known).
  duration() as Num

  // The media loaded and can play.
  onLoaded(fn as Fn(MediaPlayerLoadedEvent))

  // The playhead moved: its time and the media's length, in seconds.
  onTime(fn as Fn(MediaPlayerTimeEvent))

  // Playback started or stopped.
  onPlayingChange(fn as Fn(MediaPlayerPlayingChangeEvent))
}

// Plays a sound file, with playback controls supplied separately by
// `MediaControls`.
class AudioPlayer is MediaPlayer {
  // A player with nothing loaded.
  construct new()
}

// Plays a video, scaled to fit its box, with playback controls supplied
// separately by `MediaControls`.
class VideoPlayer is MediaPlayer {
  // A player with nothing loaded; the picture fits inside its box.
  construct new()

  // How the picture fills the box: all of it inside (`contain`), the box
  // covered (`cover`, cropping), or stretched (`fill`).
  fit as "contain" or "cover" or "fill"

  // How the picture fills the box: all of it inside (`contain`), the box
  // covered (`cover`, cropping), or stretched (`fill`).
  fit=(value as "contain" or "cover" or "fill")

  // How the picture fills the box: all of it inside (`contain`), the box
  // covered (`cover`, cropping), or stretched (`fill`).
  fit(value as "contain" or "cover" or "fill") as VideoPlayer

  // How the picture fills the box ("contain" where none was set).
  getFit() as "contain" or "cover" or "fill"

  // Whether the picture scales up without smoothing (it does unless
  // `pixelated(false)`).
  isPixelated() as Bool
}

// A PDF document's pages, one under another on a grey desk, each drawn as it
// scrolls into view. Give it a file's bytes with `open`; it reports the
// document (`onLoad`: its pages and table of contents), the page in view
// (`onPageChange`), the zoom in effect (`onZoomChange`) and what `find` finds
// (`onFindResults`). `pageSizes` and `pagePreview` let an app build its own
// page navigation without access to the PDF engine's document handle.
class PdfPages is Widget {
  // Pages with no document, fitted to their width.
  construct new()

  // The note shown while it has no document ("" shows none).
  empty as String

  // The note shown while it has no document ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Fits the pages to the view: `"width"` (a page's width) or `"page"` (all
  // of a page). The scale follows the view's size.
  fit as "width" or "page" or Null

  // Fits the pages to the view: `"width"` (a page's width) or `"page"` (all
  // of a page). The scale follows the view's size.
  fit=(value as "width" or "page")

  // Shows the pages at a zoom (1 is 100%; 0.1 to 10).
  zoom as Num

  // Shows the pages at a zoom (1 is 100%; 0.1 to 10).
  zoom=(value as Num)

  // Scrolls smoothly to a page (0 is the first).
  page as Num

  // Scrolls smoothly to a page (0 is the first).
  page=(value as Num)

  // Opens a document: a `.pdf` file's bytes. A view not on a host yet (an app
  // opens a file while it builds its window) opens it when it joins one.
  open(bytes as Bytes) as PdfPages

  // Shows another version of the open document, as when its file has changed:
  // the place in it, the zoom and what `find` looks for stay, and `onLoad`
  // reports it. Answers false, and goes on showing the version there was,
  // when the bytes are no PDF it can read (a file that is still being
  // written). With no document open it does what `open` does.
  reopen(bytes as Bytes) as Bool

  // Closes the document.
  close() as PdfPages

  // Whether a document is open (from `open` until `close`).
  hasDocument() as Bool

  // The note shown while it has no document ("" shows none).
  empty(text as String) as PdfPages

  // The note shown while it has no document.
  getEmpty() as String

  // Follows a signal of the note shown while it has no document (see
  // `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as PdfPages

  // Answers `onPasswordRequest` with the document's password.
  password(value as String) as PdfPages

  // Answers `onPasswordRequest` with no password: the document does not open,
  // and `onLoadError` says why (`reason` "password").
  cancelPassword() as PdfPages

  // Fits the pages to the view: `"width"` (a page's width) or `"page"` (all
  // of a page). The scale follows the view's size.
  fit(mode as "width" or "page") as PdfPages

  // How the zoom fits the pages to the view, or null for a fixed scale.
  getFit() as "width" or "page" or Null

  // Shows the pages at a zoom (1 is 100%; 0.1 to 10).
  zoom(value as Num) as PdfPages

  // The zoom the pages show at (a fit's, for a fit; 1 is 100%).
  getZoom() as Num

  // Scrolls smoothly to a page (0 is the first).
  page(index as Num) as PdfPages

  // The page in view (0 is the first).
  getPage() as Num

  // Shows a page at once (0 is the first), without scrolling to it.
  jumpToPage(index as Num) as PdfPages

  // How many pages the open document has (0 before it opens).
  pageCount() as Num

  // Page dimensions of the loaded document, or null while none is ready. A
  // reactive caller follows document changes by reading this in an effect.
  pageSizes() as List(of PdfPageSize) or Null

  // A page picture at `width` pixels, without selectable text. It goes blank
  // when this document closes. The caller owns the returned widget.
  pagePreview(page as Num, width as Num) as Widget

  // Finds text in every page and marks it (case ignored; "" finds nothing).
  // `onFindResults` lists what it found, and the first is shown.
  find(query as String) as PdfPages

  // Shows a match `onFindResults` listed (its index) and marks it current.
  showMatch(index as Num) as PdfPages

  // The document opened: how many pages it has and its table of contents.
  onLoad(fn as Fn(PdfDocumentInfo))

  // The document did not open.
  onLoadError(fn as Fn(PdfLoadError))

  // The document wants a password: answer with `password` or
  // `cancelPassword`.
  onPasswordRequest(fn as Fn(PdfPasswordRequest))

  // Another page came into view (0 is the first).
  onPageChange(fn as Fn(PdfPagesPageChangeEvent))

  // The zoom changed (1 is 100%): a new fit or zoom, or a fit's zoom after
  // the view changed size. `fit` is null for a fixed zoom.
  onZoomChange(fn as Fn(PdfPagesZoomChangeEvent))

  // `find` finished looking.
  onFindResults(fn as Fn(PdfFindResults))
}

// A card stack's player: shows a `SlideDocument`'s cards, plays it in the
// window (`mode("present")`: buttons follow their links and
// `onPlayLink`/`onPlayNavigation` report them), presents it full screen and
// prints it. Authoring a stack is Slide's own designer, not this player.
class Slide is Widget {
  // A player showing `document` (an empty 640×400 stack when none).
  construct new()

  // A player showing `document` (an empty 640×400 stack when none).
  construct new(document as SlideDocument)

  // Shows a stack: its size, backgrounds and cards.
  document as SlideDocument

  // Shows a stack: its size, backgrounds and cards.
  document=(value as SlideDocument)

  // Shows a card (0 is the first; kept within the stack).
  activeCard as Num

  // Shows a card (0 is the first; kept within the stack).
  activeCard=(value as Num)

  // `"present"` plays the stack in the window (buttons follow their links);
  // `"author"` shows the card still.
  mode as "author" or "present"

  // `"present"` plays the stack in the window (buttons follow their links);
  // `"author"` shows the card still.
  mode=(value as "author" or "present")

  // Shows a stack: its size, backgrounds and cards.
  document(document as SlideDocument) as Slide

  // The stack it shows.
  getDocument() as SlideDocument

  // Shows a card (0 is the first; kept within the stack).
  activeCard(card as Num) as Slide

  // The card it shows (0 is the first).
  getActiveCard() as Num

  // `"present"` plays the stack in the window (buttons follow their links);
  // `"author"` shows the card still.
  mode(mode as "author" or "present") as Slide

  // Whether it plays the stack or shows a card still.
  getMode() as "author" or "present"

  // Presents a stack full screen, from a card (0 is the first): the arrow
  // keys, Space, Home and End move through it, a linked button follows its
  // link (`onPlayLink`), and Escape or a press outside the card ends it
  // (`onPlayStop`).
  startPresentation(document as SlideDocument) as Slide

  // Presents a stack full screen, from a card (0 is the first): the arrow
  // keys, Space, Home and End move through it, a linked button follows its
  // link (`onPlayLink`), and Escape or a press outside the card ends it
  // (`onPlayStop`).
  startPresentation(document as SlideDocument, card as Num) as Slide

  // Moves the presentation to a card (0 is the first).
  navigatePresentation(card as Num) as Slide

  // Ends the presentation.
  stopPresentation() as Slide

  // Prints a stack, one card to a page (landscape when its cards are wider
  // than tall), from the program's window. A stack with no cards prints
  // nothing.
  printCards(document as SlideDocument) as Slide

  // Prints a stack, one card to a page (landscape when its cards are wider
  // than tall), from the program's window. A stack with no cards prints
  // nothing.
  printCards(document as SlideDocument, options as PrintOptions) as Slide

  // A button with a link was pressed while the stack plays or presents: which
  // object (its id and layer). The program decides where it goes.
  onPlayLink(fn as Fn(SlidePlayLink))

  // The presentation moved to another card (the arrow keys, Space, Home or
  // End).
  onPlayNavigation(fn as Fn(SlidePlayNavigation))

  // The presentation or play asked to end (Escape).
  onPlayStop(fn as Fn(SlidePlayStopEvent))
}

// An editor operation's failure, with a readable message and its original
// rejection.
class RichTextFailure {
  // The failure's message for display.
  message as String // read-only

  // Throw the exact original rejection, including non-Error values.
  raise()
}

// Completions the app worked out for ONE place: the values an argument takes
// where the caret is. They are offered from 1-based `line`/`col` (where the
// word being completed starts: after the quote, inside a string) while the
// caret stays on that line past it with only a word typed — inside a string
// literal too, where the vocabulary scope offers nothing. The app pushes a
// new value as the caret moves; null offers none.
class CodeEditorContextCompletion {
  // The 1-based line the completed word starts on.
  line as Num

  // The 1-based column the completed word starts at.
  col as Num

  // The place is inside a string literal: the typed word has no quote.
  inString as Bool

  // Only these; otherwise they lead the scope's own names.
  exclusive as Bool

  // The values offered.
  options as List(of CodeEditorContextOption)
}

// A marker in the gutter plus a squiggle under a span of one line, its
// message shown when the pointer rests on either. `line` is 1-BASED (Wren's
// convention, and every compiler's); `col`/`endCol` (1-based, end exclusive)
// narrow the squiggle to a span of it — absent, it underlines the line's
// text. The renderer converts to character offsets and CLAMPS to the live
// document, so a diagnostic left over from a run against longer source can
// never address past the end.
class CodeEditorDiagnostic {
  // The 1-based line it marks.
  line as Num

  // The 1-based column its squiggle starts at (absent: the line's text).
  col as Num or Null

  // The 1-based column its squiggle ends before.
  endCol as Num or Null

  // What is wrong, shown when the pointer rests on it.
  message as String

  // How bad it is: "error", "warning" or "info".
  severity as "error" or "warning" or "info"
}

// A ▶ in the run gutter beside a test, tinted by its last result.
class CodeEditorTestMark {
  // The 1-based line the ▶ sits on.
  line as Num

  // The test's last result: not run, passed, failed, skipped, or a new
  // snapshot.
  status as "none" or "pass" or "fail" or "skip" or "new"
}

// A value shown beside an expression the pointer rests on (a debugger's data
// tip). `line`/`col` are the 1-based start of the expression the editor
// reported in its hover; a tip for any other place is not shown.
class CodeEditorDataTip {
  // The 1-based line of the expression it describes.
  line as Num

  // The 1-based column the expression starts at.
  col as Num

  // The value shown.
  text as String

  // A second paragraph under `text` (documentation under a signature).
  detail as String or Null

  // A link at the foot of the tip, by its label ("Open in Help"). A click
  // reports a data-tip-link event; the app knows which tip it showed.
  link as String or Null
}

// A foldable region: `from` is the line that stays visible (a member's
// header), `to` its last line, both 1-BASED. A last line that ends in a
// closing bracket keeps that bracket visible (`foo() {…}`).
class CodeEditorFoldRange {
  // The 1-based line that stays visible (the header).
  from as Num

  // The 1-based last line it folds.
  to as Num
}

// Signature help: the ways to call what the caret is inside (every overload),
// which one the arguments written so far match, and the parameter being
// typed. The app decides all three; the renderer only draws them, in a popup
// that hangs from `line`/`col` (1-based — the call's opening parenthesis)
// and, like completion's list, stays inside the editor's box.
class CodeEditorSignatureHelp {
  // The 1-based line of the call's opening parenthesis.
  line as Num

  // The 1-based column of the call's opening parenthesis.
  col as Num

  // Every way to call it.
  signatures as List(of CodeEditorSignature)

  // Which signature the arguments written so far match.
  active as Num

  // In the active signature; -1 when the argument is past its last.
  activeParameter as Num
}

// One occurrence of the symbol under the caret (document highlight): 1-based
// line and columns, the end exclusive. A `declaration` is drawn differently
// from a use; a `write` is an assignment.
class CodeEditorHighlight {
  // The 1-based line of the occurrence.
  line as Num

  // The 1-based column it starts at.
  col as Num

  // The 1-based column it ends before.
  endCol as Num

  // Whether it is the declaration, a write or a read.
  kind as "declaration" or "write" or "read"
}

// One classified name: 1-based line and columns, the end exclusive. The
// renderer draws it over the syntax colouring; the app decides what it is.
class CodeEditorSemanticToken {
  // The 1-based line of the name.
  line as Num

  // The 1-based column it starts at.
  col as Num

  // The 1-based column it ends before.
  endCol as Num

  // What the name is (a class, a method, a field…).
  type as "class" or "method" or "property" or "field" or "parameter" or "variable" or "object" or "module" or "type"

  // How it is drawn beyond its type (declaration, static, library…).
  modifiers as List(of "declaration" or "static" or "library" or "binding" or "imported" or "deprecated")
}

// A label drawn in the text that is not part of it, at a 1-based place: a
// parameter's name before an argument (`parameter`, `path:`), a variable's
// class after its name (`type`, `: Date`). It never becomes text: copying,
// the caret and the document skip it.
class CodeEditorInlayHint {
  // The 1-based line it is drawn on.
  line as Num

  // The 1-based column it is drawn before.
  col as Num

  // A parameter's name before an argument, or a variable's type after it.
  kind as "parameter" or "type"

  // The text drawn.
  label as String

  // Double-clicking the hint writes this into the text at its place, as one
  // ordinary edit (a type hint's annotation); absent, the hint is only drawn.
  insert as String or Null
}

// A place in the text: a line and column, 1-based.
class CodeEditorSelection(of T as CodeEditor) {
  // The line, from 1.
  line as Num

  // The column, from 1.
  col as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The main selection's extent, 1-based, `from` before `to` whichever way it
// was made; equal when nothing is selected (the caret).
class CodeEditorSelectionRange {
  // Where it starts.
  from as CodeEditorSelection

  // Where it ends (the same place for a caret).
  to as CodeEditorSelection
}

// An editor's undo history: the steps it can undo and redo.
class CodeEditorHistory {
  // Applied events, oldest first.
  undo as List(of CodeEditorHistoryStep)

  // Undone events, the next redo first.
  redo as List(of CodeEditorHistoryStep)
}

// The expression under the pointer: a name or a dotted chain of names up to
// the word the pointer is on (`text1.text`, `this.count`, `_total`), with the
// 1-based line and column it starts at.
class CodeEditorHover(of T as CodeEditor) {
  // The expression under the pointer (a dotted chain up to the word).
  expression as String

  // Its line, from 1.
  line as Num

  // Its column, from 1.
  col as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A box in the page's client coordinates.
class CodeEditorBounds {
  // The left edge, in desktop pixels.
  left as Num

  // The top edge.
  top as Num

  // The right edge.
  right as Num

  // The bottom edge.
  bottom as Num
}

// A line the user entered at the prompt.
class ConsoleSubmission(of T as Console) {
  // The text entered.
  line as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One line of a console's transcript.
class ConsoleEntry(of T as Console) {
  // What the line is: `stdout`, `result`, `error`, `input` or `info`.
  kind as "stdout" or "result" or "error" or "input" or "info"

  // The line's text.
  text as String

  // An app-defined target (an error's source line, say). A linked entry is
  // clickable, and `onLinkActivate` reports the entry back.
  link as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A resource-keyed image's state (`MarkdownView.resources`): ready with its
// source, still loading, missing, or hidden.
class DocumentResource {
  // The key an image block names as its source.
  key as String

  // Whether the image is ready, still loading, missing or hidden.
  state as "ready" or "loading" or "missing" or "hidden"

  // The address to show once `ready`.
  source as String or Null
}

// Admitted document tree shared by editing workers and host projections. HTML
// source is parsed/sanitized at ingress; a host realizes these nodes directly
// rather than re-importing their serialized markup.
class RichTextTreeNode {
  // The element's namespace URI, or null for text and document fragments.
  namespace as String or Null

  // Element attributes by qualified name.
  attributes as Map(of String, String)

  // Child nodes in document order, including text nodes.
  childNodes as List(of RichTextTreeNode)

  // Namespace URI for each namespaced attribute.
  attributeNamespaces as Map(of String, String) or Null

  // The content of an HTML template element, when present.
  templateContent as RichTextTreeNode or Null

  // 1 = element, 3 = text. Anything else is skipped (comments, etc.).
  nodeType as Num

  // Text nodes only — the character data.
  data as String or Null

  // Elements only — UPPERCASE for HTML elements, as the DOM reports it.
  tagName as String or Null
}

// HTML and structural tree captured from one accepted editor revision.
class RichTextDocumentSnapshot {
  // HTML projection for interoperability with existing Page peers.
  html as String

  // Renderer-neutral admitted document tree.
  tree as RichTextTreeNode
}

// Accepted edit history, ordered for undo and redo.
class RichTextHistory {
  // Accepted undo steps, oldest first.
  undo as List(of RichTextHistoryStep)

  // Next redo first.
  redo as List(of RichTextHistoryStep)
}

// A selection: a range of the text, and which way it was made.
class RichTextSelection(of T as RichTextEditor) {
  // Which way it was made: `forward`, `backward`, or `none`.
  direction as "forward" or "backward" or "none"

  // The first position (characters from the start).
  from as Num

  // The position after the last (the same as `from` for a caret).
  to as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Which formatting commands are on at the selection, and its block style.
class RichTextFormatState {
  // The commands that are on at the selection.
  active as List(of "bold" or "italic" or "underline" or "strikeThrough" or "subscript" or "superscript" or "justifyLeft" or "justifyCenter" or "justifyRight" or "insertUnorderedList" or "insertOrderedList" or "outdent" or "indent" or "undo" or "redo" or "cut" or "copy" or "formatBlock" or "fontName" or "fontSize" or "foreColor")

  // The selection's block style (`P`, `H1`, `BLOCKQUOTE`…).
  block as String
}

// A link in the text: its range, address and text.
class RichTextLinkInfo {
  // Where the link starts.
  from as Num

  // Where it ends.
  to as Num

  // Its address.
  href as String

  // Its text.
  text as String
}

// An embed in the text: its id, what it is, its position and where it is on
// screen.
class RichTextEmbedInfo {
  // The embed's id.
  id as String

  // What it is: a `fancytext` or `clipart`.
  kind as "fancytext" or "clipart" or "picture"

  // Its position in the text.
  from as Num

  // Where it is on screen.
  rect as Rect
}

// Declared paste policy evaluated synchronously during keyboard paste.
class RichTextPastePolicy {
  // How non-Shift paste handles clipboard content: - `"default"`: let the
  // editor apply its built-in default - `"html"`: insert `sample.html` when
  // present - `"plain"`: always insert `sample.text` as plain text
  mode as "default" or "html" or "plain"

  // When Shift is held, insert `sample.text` as plain text.
  plainTextOnShift as Bool or Null

  // When plain text (without HTML or Shift) is a portable link wrapper
  // (`…#link=<encoded>`), unwrap it to the inner URL if its scheme is in this
  // lowercase list.
  unwrapLinkSchemes as List(of String) or Null

  // When true, return `"default"` while the editor is read-only.
  requireEditable as Bool or Null
}

// One declared synchronous key verdict rule for a RichTextEditor.
class RichTextKeyPolicyRule {
  // Key name (`KeyboardEvent.key`, e.g. `"Backspace"`, `"Delete"`).
  key as String

  // Condition evaluated synchronously against the editor's live state.
  when as "always" or "embed-selected" or Null

  // Synchronous verdict returned before the key event is relayed.
  response as "consume" or "prevent-default"
}

// An edit the user made: its kind (`insertText`, `deleteContentBackward`…),
// its text, and whether an input method is composing.
class RichTextInputSample(of T as RichTextEditor) {
  // What kind of input it was (`insertText`, `deleteContentBackward`,
  // `insertParagraph`…).
  inputType as String

  // The text it typed, or null.
  data as String or Null

  // Whether an input method is still composing.
  composing as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A context-menu request over a `RichTextEditor`: where (the same position
// and bounds fields as `Widget.onRightClick`'s sample, so a menu opens the
// same way over any widget) plus the editing state the menu acts on. The
// caret has already moved to the pressed place when it was outside the
// selection.
class RichTextContextMenuRequest(of T as RichTextEditor) {
  // The selection when it was pressed, or null.
  selection as RichTextSelection or Null

  // The selected text.
  selectedText as String

  // The link under the pressed place, or null.
  link as RichTextLinkInfo or Null

  // The embed under the pressed place, or null.
  embed as RichTextEmbedInfo or Null

  // Whether the text can be edited.
  editable as Bool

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

// A click on an embed: which one, and whether it was a double click.
class RichTextEmbedClick(of T as RichTextEditor) {
  // Whether it was a double click.
  double as Bool

  // The embed's id.
  id as String

  // What it is: a `fancytext` or `clipart`.
  kind as "fancytext" or "clipart" or "picture"

  // Its position in the text.
  from as Num

  // Where it is on screen.
  rect as Rect

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where an embed is now (`onEmbedGeometry`).
class RichTextEmbedGeometry(of T as RichTextEditor) {
  // The embed's id.
  id as String

  // Where it is on screen.
  rect as Rect

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a sandboxed page may do. Every permission is off unless given.
class WebViewSandbox {
  // The page may run scripts, in an origin of its own.
  scripts as Bool or Null

  // A page that runs no scripts has the desktop's origin, so its links are
  // reported (`onLink`). With `scripts` it does nothing: a page that runs
  // scripts always has an origin of its own.
  sameOrigin as Bool or Null

  // The page may submit forms (reported through `onForm`).
  forms as Bool or Null
}

// A PDF page's dimensions at 100% zoom, in PDF points.
class PdfPageSize {
  // The page's width at 100% zoom, in PDF points.
  width as Num

  // The page's height at 100% zoom, in PDF points.
  height as Num
}

// A document that opened.
class PdfDocumentInfo(of T as PdfPages) {
  // How many pages it has.
  pages as Num

  // Its table of contents (empty when it has none).
  outline as List(of PdfOutlineEntry)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Why a document did not open: it wanted a password nobody gave, or it could
// not be read (`message` says what the engine found wrong).
class PdfLoadError(of T as PdfPages) {
  // "password": no password was given; "invalid": the file is not a PDF it
  // can read.
  reason as "password" or "invalid"

  // What went wrong, when it was "invalid" ("" otherwise).
  message as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The document asked for its password.
class PdfPasswordRequest(of T as PdfPages) {
  // The last password given was wrong.
  retry as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What Find found, in page order.
class PdfFindResults(of T as PdfPages) {
  // What was looked for.
  query as String

  // Every place it was found.
  matches as List(of PdfFindMatch)

  // The match shown as current (-1 when there are none).
  current as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A stack of cards: what a Slide shows.
class SlideDocument {
  // The format's version (1).
  version as Num

  // A card's width, px.
  width as Num

  // A card's height, px.
  height as Num

  // The backgrounds cards are drawn over.
  backgrounds as List(of SlideBackground)

  // The cards, in order.
  cards as List(of SlideCard)
}

// A linked object pressed while the stack plays.
class SlidePlayLink(of T as Slide) {
  // The object's id.
  id as String

  // Whether it is on the card or its background.
  layer as "card" or "background"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The presentation moved.
class SlidePlayNavigation(of T as Slide) {
  // The card it shows now (0 is the first).
  card as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One value a place in the text takes: an argument's literal (`"left"`), a
// record's key.
class CodeEditorContextOption {
  // The value as the list shows it.
  label as String

  // What accepting it writes, when not the label (`"title": `).
  apply as String or Null

  // Whether it is a value an argument takes or a record key.
  kind as "value" or "key"

  // A dim note beside the label (its type).
  detail as String or Null
}

// One way to call something: `every(ms: num, fn: Fn) → TimerHandle`.
class CodeEditorSignature {
  // The signature as written (`every(ms: num, fn: Fn) → TimerHandle`).
  label as String

  // Where each parameter is written in the label.
  parameters as List(of CodeEditorSignatureParameter)

  // A paragraph under the list while this signature is the active one.
  documentation as String or Null
}

// One named step of the editor's undo history (the History panel).
class CodeEditorHistoryStep {
  // The step's id (what `jumpTo` names).
  id as Num

  // What the step did ("Typing", "Paste", a rename).
  label as String
}

// One accepted edit in the rich-text history.
class RichTextHistoryStep {
  // Stable edit identifier.
  id as Num

  // Human-readable operation label.
  label as String
}

// One entry of a document's table of contents.
class PdfOutlineEntry {
  // What the entry says.
  title as String

  // The page it goes to (0-based), or null when it names none.
  page as Num or Null

  // The entries under it.
  children as List(of PdfOutlineEntry)
}

// One place Find found the query.
class PdfFindMatch {
  // The page (0-based).
  page as Num

  // The text just before it ("…" first when it goes on).
  before as String

  // The text found, as the page spells it.
  match as String

  // The text just after it ("…" last when it goes on).
  after as String
}

// What several cards share, drawn under them.
class SlideBackground {
  // What cards name it by.
  id as String

  // Its painting, as a PNG data URL (none: blank).
  paint as String or Null

  // Its objects, back to front.
  objects as List(of SlideObject)
}

// One card of a stack.
class SlideCard {
  // Unique in the stack.
  id as String

  // The background it is drawn over.
  backgroundId as String

  // Its painting, as a PNG data URL (none: blank).
  paint as String or Null

  // How it comes in when played ("none", "dissolve", "wipe-left"…).
  transition as String

  // Its objects, back to front.
  objects as List(of SlideObject)
}

// One parameter of a signature: where it is written in the label (`[start,
// end)` string offsets), so the one being typed can be marked.
class CodeEditorSignatureParameter {
  // Where the parameter starts in the signature's label (a string offset).
  start as Num

  // Where the parameter ends in the label (exclusive).
  end as Num
}

// One thing on a card or background: text, a button, an image or a shape
// (`kind` says which).
class SlideObject {
  // Unique on its card or background.
  id as String

  // Its left edge on the card, px.
  x as Num

  // Its top edge on the card, px.
  y as Num

  // Its width, px.
  width as Num

  // Its height, px.
  height as Num

  // What it is: "text", "button", "image" or "shape".
  kind as String

  // Its text, plain.
  text as String or Null

  // Its text in styled stretches (none: all plain).
  runs as List(of SlideTextRun) or Null

  // What the button says.
  label as String or Null

  // The picture's URL (a data URL or a file's).
  src as String or Null

  // What the picture shows, for whoever cannot see it.
  alt as String or Null

  // Which shape.
  shape as "rect" or "ellipse" or "line" or Null

  // `Color` text (`accent`, `#336699`, `#336699/#88aadd`); a theme colour or
  // a pair stays live, following the accent and mode.
  stroke as String or Null

  // The outline's width, px.
  strokeWidth as Num or Null

  // `Color` text, or `none`.
  fill as String or Null
}

// A stretch of a text object's text in one style.
class SlideTextRun {
  // The characters.
  text as String

  // Bold.
  bold as Bool or Null

  // Italic.
  italic as Bool or Null

  // Underlined.
  underline as Bool or Null
}

// What a CodeEditor's Change event carries.
class CodeEditorChangeEvent(of T as CodeEditor) {
  // The text changed (by typing or from code): the text now.
  document as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's UserEdit event carries.
class CodeEditorUserEditEvent(of T as CodeEditor) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's ToggleBreakpoint event carries.
class CodeEditorToggleBreakpointEvent(of T as CodeEditor) {
  // A click in the breakpoint gutter, with the 1-based line clicked.
  line as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's BreakpointsMoved event carries.
class CodeEditorBreakpointsMovedEvent(of T as CodeEditor) {
  // An edit moved breakpoint marks; `lines` is the whole new set.
  lines as List(of Num)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's Submit event carries.
class CodeEditorSubmitEvent(of T as CodeEditor) {
  // With `commandLine()`: Enter submitted this document.
  document as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's HistoryStep event carries.
class CodeEditorHistoryStepEvent(of T as CodeEditor) {
  // With `commandLine()`: Up on the first line (previous) or Down on the last
  // (next) asked for a history step.
  direction as "previous" or "next"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's CompletionChange event carries.
class CodeEditorCompletionChangeEvent(of T as CodeEditor) {
  // The completion list opened (true) or closed (false).
  open as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's CodeActionClick event carries.
class CodeEditorCodeActionClickEvent(of T as CodeEditor) {
  // A lightbulb was clicked: its 1-based line and where it is drawn (a menu
  // of the line's code actions opens under it).
  line as Num

  // A lightbulb was clicked: its 1-based line and where it is drawn (a menu
  // of the line's code actions opens under it).
  bounds as CodeEditorBounds

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CodeEditor's TestMarkClick event carries.
class CodeEditorTestMarkClickEvent(of T as CodeEditor) {
  // A test's ▶ was clicked: its 1-based line and where it is drawn.
  line as Num

  // A test's ▶ was clicked: its 1-based line and where it is drawn.
  bounds as CodeEditorBounds

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Console's HistoryChange event carries.
class ConsoleHistoryChangeEvent(of T as Console) {
  // The history changed: a line was entered, or it was replaced.
  history as List(of String)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Console's PromptChange event carries.
class ConsolePromptChangeEvent(of T as Console) {
  // The prompt's text changed: typed (`replaced` false), or put there by the
  // Console — a submit's clear, a history recall — which the editor reports
  // as no edit of its own.
  text as String

  // The prompt's text changed: typed (`replaced` false), or put there by the
  // Console — a submit's clear, a history recall — which the editor reports
  // as no edit of its own.
  replaced as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a RichTextEditor's Error event carries.
class RichTextEditorErrorEvent(of T as RichTextEditor) {
  // Failed host input retains the original rejection value.
  error as RichTextFailure

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a RichTextEditor's Keys event carries.
class RichTextEditorKeysEvent(of T as RichTextEditor) {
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
  keyCode as Num or Null

  // Which of a pair of keys (left or right Shift): 0 standard, 1 left, 2
  // right, 3 keypad.
  location as Num or Null

  // Whether the focus is in a text field.
  inText as Bool or Null

  // Whether the focus is in a control that uses the key itself (a slider's
  // arrows).
  inLocalControl as Bool or Null

  // Whether the key is repeating because it is held down.
  repeat as Bool

  // Whether an input method is composing text.
  composing as Bool

  // The modifier keys held.
  modifiers as EventModifiers

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a WebView's Form event carries.
class WebViewFormEvent(of T as WebView) {
  // A form in the page was submitted: its method, fields and action address.
  method as "GET" or "POST"

  // A form in the page was submitted: its method, fields and action address.
  fields as Map(of String, String)

  // A form in the page was submitted: its method, fields and action address.
  action as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a WebView's Load event carries.
class WebViewLoadEvent(of T as WebView) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a WebView's Message event carries.
class WebViewMessageEvent(of T as WebView) {
  // A message from the page (`parent.postMessage(value, "*")`): a String,
  // Num, Bool, null, List or Map. A message carrying binary data is not
  // reported here.
  message as Any

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a MediaControls's Download event carries.
class MediaControlsDownloadEvent(of T as MediaControls) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a MediaPlayer's Loaded event carries.
class MediaPlayerLoadedEvent(of T as MediaPlayer) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a MediaPlayer's Time event carries.
class MediaPlayerTimeEvent(of T as MediaPlayer) {
  // The playhead moved: its time and the media's length, in seconds.
  currentTime as Num

  // The playhead moved: its time and the media's length, in seconds.
  duration as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a MediaPlayer's PlayingChange event carries.
class MediaPlayerPlayingChangeEvent(of T as MediaPlayer) {
  // Playback started or stopped.
  playing as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a PdfPages's PageChange event carries.
class PdfPagesPageChangeEvent(of T as PdfPages) {
  // Another page came into view (0 is the first).
  page as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a PdfPages's ZoomChange event carries.
class PdfPagesZoomChangeEvent(of T as PdfPages) {
  // The zoom changed (1 is 100%): a new fit or zoom, or a fit's zoom after
  // the view changed size. `fit` is null for a fixed zoom.
  zoom as Num

  // The zoom changed (1 is 100%): a new fit or zoom, or a fit's zoom after
  // the view changed size. `fit` is null for a fixed zoom.
  fit as "width" or "page" or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Slide's PlayStop event carries.
class SlidePlayStopEvent(of T as Slide) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
