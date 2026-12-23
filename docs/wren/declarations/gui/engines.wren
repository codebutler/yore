// import "gui/engines" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record EngineFile {
  path as String
  bytes as Bytes
}

record EngineSurfaceLoad {
  url as String
  opened as Num or Null
  pubkey as String or Null
  zone as String or Null
  arguments as List(of String) or Null
  files as List(of EngineFile) or Null
}

record TerminalSurfaceOptions {
  fontSize as Num or Null
  cursorBlink as Bool or Null
  convertEol as Bool or Null
  scrollback as Num or Null
  mode as "interactive" or Null
}

// A registered game or browser engine running in a box. Choose its identity
// with `engine`, then `load` an address. The desktop supplies each engine and
// its services; the engine draws on an ordinary Canvas inside the box.
class EngineSurface is Widget {
  // A surface for a registered engine; an unselected surface cannot load.
  construct new()

  // A surface for a registered engine; an unselected surface cannot load.
  construct new(kind as String)

  // The registered engine identity. It can change only until the first
  // `load`.
  engine as String

  // The registered engine identity. It can change only until the first
  // `load`.
  engine=(value as String)

  // The note shown while it has no program ("" shows none).
  empty as String

  // The note shown while it has no program ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The registered engine identity. It can change only until the first
  // `load`.
  engine(value as String) as EngineSurface

  // Which engine runs.
  getEngine() as String

  // Loads an address: `doom://sp`, `classicube://game`, `tuxracer://game`, or
  // a web or YoreNet page for a browser engine. The first load starts the
  // engine. DOOM runs once: a later load is ignored.
  load(options as EngineSurfaceLoad) as EngineSurface

  // The note shown while it has no program ("" shows none).
  empty(text as String) as EngineSurface

  // The note shown while it has no program.
  getEmpty() as String

  // Follows a signal of the note shown while it has no program (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as EngineSurface

  // Loads the current address again.
  reload() as EngineSurface

  // Goes back a page (a browser engine).
  back() as EngineSurface

  // Goes forward a page (a browser engine).
  forward() as EngineSurface

  // Evaluate JavaScript in the current page (a browser engine).
  evaluate(js as String) as String

  // Hides the surface and pauses its drawing; the engine keeps its state.
  park() as EngineSurface

  // Shows a parked surface again.
  unpark() as EngineSurface

  // The engine reports what it is doing ("Loading…", "Ready", "Idle", "Error:
  // …").
  onStatus(fn as Fn(EngineSurfaceStatusEvent))

  // The engine could not start: another engine is running. Today's engines
  // each run in a worker of their own, so none reports it.
  onBusy(fn as Fn(EngineSurfaceBusySample))

  // The page's location changed (a browser engine).
  onLocation(fn as Fn(EngineSurfaceLocationSample))

  // The page's title changed (a browser engine).
  onTitle(fn as Fn(EngineSurfaceTitleEvent))

  // The page asked for a new window with this address (a browser engine).
  // `opened`, where it is not null, is the page the engine made for it
  // already: another surface's `load` with it shows that page, which can talk
  // to the one that opened it (a sign-in window).
  onNewWindow(fn as Fn(EngineSurfaceNewWindowEvent))

  // The page closed itself, as a sign-in window does when it is done (a
  // browser engine).
  onPageClose(fn as Fn(EngineSurfacePageCloseEvent))

  // Page console messages and engine diagnostics (a browser engine).
  onConsole(fn as Fn(EngineSurfaceConsoleEvent))
}

// A terminal: bytes in, bytes out. `write` shows a program's output (escape
// sequences and all); what the user types arrives as `onData`. Connect the
// two to a shell, a serial line or a guest machine's console.
class TerminalSurface is Widget {
  // A terminal; an interactive one if no options are given.
  construct new()

  // A terminal; an interactive one if no options are given.
  construct new(options as TerminalSurfaceOptions)

  // Shows a program's output: text and escape sequences.
  write(bytes as Bytes) as TerminalSurface

  // Fits the rows and columns to the surface's size and returns them.
  fit() as TerminalSurfaceSize

  // Puts the keyboard focus in the terminal.
  focusTerminal() as TerminalSurface

  // The shell prompts the terminal has marked, oldest first.
  marks() as List(of TerminalMark)

  // Which buffer lines show.
  viewport() as TerminalViewport

  // Scrolls so a buffer line is at the top.
  scrollToLine(line as Num) as TerminalSurface

  // Finds `query` in the scrollback: a positive `direction` moves to the next
  // match, a negative one to the previous, 0 searches again from the current
  // match. An empty query clears the search.
  search(query as String) as TerminalSurface

  // Finds `query` in the scrollback: a positive `direction` moves to the next
  // match, a negative one to the previous, 0 searches again from the current
  // match. An empty query clears the search.
  search(query as String, direction as Num) as TerminalSurface

  // The scrollback search's matches changed: how many, and which is current.
  onSearchChange(fn as Fn(TerminalSearchResult))

  // The user typed (or pasted): the bytes to send to the program.
  onData(fn as Fn(TerminalSurfaceDataEvent))

  // The terminal's rows and columns changed.
  onTerminalResize(fn as Fn(TerminalSurfaceSize))

  // The terminal is ready, at this size.
  onReady(fn as Fn(TerminalSurfaceReady))

  // The terminal could not start.
  onError(fn as Fn(TerminalSurfaceErrorEvent))

  // The program set the window title.
  onTitle(fn as Fn(TerminalSurfaceTitleEvent))

  // The program rang the bell.
  onBell(fn as Fn(TerminalSurfaceBellEvent))

  // The program reported its working directory.
  onCwd(fn as Fn(TerminalSurfaceCwdEvent))

  // The program asked to copy text to the clipboard.
  onClipboardRequest(fn as Fn(TerminalSurfaceClipboardRequestEvent))

  // The program asked for a desktop notification.
  onNotification(fn as Fn(TerminalNotification))

  // The marked prompts changed.
  onMarksChange(fn as Fn(TerminalSurfaceMarksChangeEvent))

  // The terminal scrolled or resized.
  onViewportChange(fn as Fn(TerminalViewport))

  // A key was pressed or released; `consume()` keeps it from the program.
  onKey(fn as Fn(TerminalKeySample))
}

// An engine could not start because another one is running.
class EngineSurfaceBusySample(of T as EngineSurface) {
  // The engine that could not start ("DOOM").
  engine as String

  // The engine that is running ("ClassiCube").
  holder as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where an engine's page went, and how it got there.
class EngineSurfaceLocationSample(of T as EngineSurface) {
  // The page's location.
  location as EngineSurfaceLocation

  // How the engine got there: "same", "redirect", "navigate" or "seed".
  change as "same" or "redirect" or "navigate" or "seed"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A terminal's size in character cells.
class TerminalSurfaceSize(of T as TerminalSurface) {
  // The number of columns.
  cols as Num

  // The number of rows.
  rows as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A shell prompt the terminal marked (OSC 133): where a command started and
// how it ended.
class TerminalMark {
  // The buffer line the prompt is on.
  line as Num

  // The command's exit status, once it has finished.
  exit as Num or Null

  // The command is still running.
  running as Bool or Null
}

// Which buffer lines show.
class TerminalViewport(of T as TerminalSurface) {
  // The first buffer line on screen.
  top as Num

  // The number of rows on screen.
  rows as Num

  // The height of one row, in pixels.
  cellHeight as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where a terminal's scrollback search stands.
class TerminalSearchResult(of T as TerminalSurface) {
  // The text searched for.
  query as String

  // The current match, counting from 1 (0 when there is none).
  current as Num

  // How many matches the scrollback holds.
  total as Num

  // Whether the search is still running.
  searching as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A ready terminal's geometry and supported image transport. These describe
// the byte protocol a program can use, not the engine that implements it.
class TerminalSurfaceReady(of T as TerminalSurface) {
  // Direct Kitty graphics transfers, or text-only output.
  imageProtocol as "kitty" or "none"

  // The number of columns.
  cols as Num

  // The number of rows.
  rows as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A desktop notification the program in the terminal asked for (OSC 9 / 777).
class TerminalNotification(of T as TerminalSurface) {
  // The notification's title.
  title as String or Null

  // The notification's text.
  body as String or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A key pressed or released in a terminal.
class TerminalKeySample(of T as TerminalSurface) {
  // "down" when the key is pressed, "up" when it is released.
  kind as "up" or "down"

  // The key's value ("a", "Enter", "ArrowUp"…).
  key as String

  // The physical key ("KeyA", "Enter"…).
  code as String

  // The key's legacy numeric code (0 when the platform has none).
  keyCode as Num

  // Where the key is on the keyboard: 0 standard, 1 left, 2 right, 3 numeric
  // keypad.
  location as Num

  // The key is repeating because it is held down.
  repeat as Bool

  // Shift is held.
  shift as Bool

  // Alt (Option) is held.
  alt as Bool

  // Control is held.
  ctrl as Bool

  // Command (or the Windows key) is held.
  meta as Bool

  // Focus is in a text field.
  inText as Bool

  // The key is part of an input-method composition.
  composing as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null

  // Takes the key: the terminal does not send it to its program.
  consume()
}

// Where an engine's page is: a YoreNet site (`yore`), a desktop file
// (`file`), the web (`http`), something else, shown as it is (`other`:
// about:, blob:), or a place the engine cannot name yet (`unknown`).
class EngineSurfaceLocation {
  // What kind of place it is: "yore", "file", "http", "other" or "unknown".
  kind as String

  // The address as the desktop writes it.
  url as String

  // A YoreNet site's name.
  hostname as String or Null

  // The path within the site, or the desktop file's path.
  path as String or Null

  // A YoreNet site's owner.
  pubkey as String or Null
}

// What a EngineSurface's Status event carries.
class EngineSurfaceStatusEvent(of T as EngineSurface) {
  // The engine reports what it is doing ("Loading…", "Ready", "Idle", "Error:
  // …").
  message as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a EngineSurface's Title event carries.
class EngineSurfaceTitleEvent(of T as EngineSurface) {
  // The page's title changed (a browser engine).
  title as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a EngineSurface's NewWindow event carries.
class EngineSurfaceNewWindowEvent(of T as EngineSurface) {
  // The page asked for a new window with this address (a browser engine).
  // `opened`, where it is not null, is the page the engine made for it
  // already: another surface's `load` with it shows that page, which can talk
  // to the one that opened it (a sign-in window).
  url as String

  // The page asked for a new window with this address (a browser engine).
  // `opened`, where it is not null, is the page the engine made for it
  // already: another surface's `load` with it shows that page, which can talk
  // to the one that opened it (a sign-in window).
  opened as Num or Null

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a EngineSurface's PageClose event carries.
class EngineSurfacePageCloseEvent(of T as EngineSurface) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a EngineSurface's Console event carries.
class EngineSurfaceConsoleEvent(of T as EngineSurface) {
  // Page console messages and engine diagnostics (a browser engine).
  level as "log" or "error"

  // Page console messages and engine diagnostics (a browser engine).
  text as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's Data event carries.
class TerminalSurfaceDataEvent(of T as TerminalSurface) {
  // The user typed (or pasted): the bytes to send to the program.
  bytes as Bytes

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's Error event carries.
class TerminalSurfaceErrorEvent(of T as TerminalSurface) {
  // The terminal could not start.
  message as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's Title event carries.
class TerminalSurfaceTitleEvent(of T as TerminalSurface) {
  // The program set the window title.
  title as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's Bell event carries.
class TerminalSurfaceBellEvent(of T as TerminalSurface) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's Cwd event carries.
class TerminalSurfaceCwdEvent(of T as TerminalSurface) {
  // The program reported its working directory.
  path as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's ClipboardRequest event carries.
class TerminalSurfaceClipboardRequestEvent(of T as TerminalSurface) {
  // The program asked to copy text to the clipboard.
  text as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a TerminalSurface's MarksChange event carries.
class TerminalSurfaceMarksChangeEvent(of T as TerminalSurface) {
  // The marked prompts changed.
  marks as List(of TerminalMark)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
