// import "gui/engines" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record CameraConstraints {
  idealWidth as Num or Null
  idealHeight as Num or Null
  audio as Bool or Null
}

record DoomBootPolicy {
  extraArgs as List(of String) or Null
  useUserWads as Bool or Null
  userWads as List(of DoomWad) or Null
}

record DoomWad {
  path as String
  bytes as Bytes
}

record EngineSurfaceLoad {
  url as String
  pubkey as String or Null
  zone as String or Null
  doom as DoomBootPolicy or Null
}

record TerminalSurfaceOptions {
  fontSize as Num or Null
  cursorBlink as Bool or Null
  convertEol as Bool or Null
  scrollback as Num or Null
  mode as "interactive" or Null
}

// A game or browser engine running in a box: DOOM, ClassiCube, Tux Racer, or
// the Gecko web browser. Choose it with `engine`, then `load` an address; the
// engine starts on the first load and runs until the surface is disposed.
// DOOM and ClassiCube cannot run beside another such engine (theirs share the
// browser's globals): a load while one runs tells the user to quit it first
// and reports `onBusy`.
class EngineSurface is Widget {
  // A surface for an engine (Tux Racer if none is given).
  construct new()

  // A surface for an engine (Tux Racer if none is given).
  construct new(kind as "doom" or "classicube" or "tuxracer" or "gecko")

  // Which engine runs: "doom", "classicube", "tuxracer" or "gecko". It can
  // change only until the first `load`.
  engine as "doom" or "classicube" or "tuxracer" or "gecko"

  // Which engine runs: "doom", "classicube", "tuxracer" or "gecko". It can
  // change only until the first `load`.
  engine=(value as "doom" or "classicube" or "tuxracer" or "gecko")

  // The note shown while it has no program ("" shows none).
  empty as String

  // The note shown while it has no program ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Which engine runs: "doom", "classicube", "tuxracer" or "gecko". It can
  // change only until the first `load`.
  engine(value as "doom" or "classicube" or "tuxracer" or "gecko") as EngineSurface

  // Which engine runs.
  getEngine() as "doom" or "classicube" or "tuxracer" or "gecko"

  // Loads an address: `doom://sp`, `classicube://game`, `tuxracer://game`, or
  // a web or YoreNet page for Gecko. The first load starts the engine. DOOM
  // runs once: a later load is ignored.
  load(options as EngineSurfaceLoad) as EngineSurface

  // The note shown while it has no program ("" shows none).
  empty(text as String) as EngineSurface

  // The note shown while it has no program.
  getEmpty() as String

  // Follows a signal of the note shown while it has no program (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as EngineSurface

  // Loads the current address again.
  reload() as EngineSurface

  // Goes back a page (Gecko).
  back() as EngineSurface

  // Goes forward a page (Gecko).
  forward() as EngineSurface

  // Hides the surface and pauses its drawing; the engine keeps its state.
  park() as EngineSurface

  // Shows a parked surface again.
  unpark() as EngineSurface

  // The engine reports what it is doing ("Loading…", "Ready", "Idle", "Error:
  // …").
  onStatus(fn as Fn(EngineSurfaceStatusEvent))

  // The engine could not start: another engine is running (the user is told
  // to quit it).
  onBusy(fn as Fn(EngineSurfaceBusySample))

  // The page's location changed (Gecko).
  onLocation(fn as Fn(EngineSurfaceLocationSample))

  // The page's title changed (Gecko).
  onTitle(fn as Fn(EngineSurfaceTitleEvent))

  // The page asked for a new window with this address (Gecko).
  onNewWindow(fn as Fn(EngineSurfaceNewWindowEvent))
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

// The computer's camera, live. `start()` asks the user for the camera and
// shows what it sees; `stop()` lets it go. Until it runs it can show a note
// (`empty`).
class CameraSource is Box {
  // A camera view, not started.
  construct new()

  // The note shown while the camera is not running ("" shows none).
  empty as String

  // The note shown while the camera is not running ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Starts the camera, asking the user first. Fails with the browser's reason
  // (`NotAllowedError`, `NotFoundError`, `MediaUnsupportedError`…).
  start()

  // Starts the camera, asking the user first. Fails with the browser's reason
  // (`NotAllowedError`, `NotFoundError`, `MediaUnsupportedError`…).
  start(constraints as CameraConstraints)

  // Stops the camera.
  stop() as CameraSource

  // The note shown while the camera is not running ("" shows none).
  empty(text as String) as CameraSource

  // The note shown while the camera is not running.
  getEmpty() as String

  // Follows a signal of the note shown while the camera is not running (see
  // `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as CameraSource
}

// A WASM-4 fantasy console: its cartridge launcher, then the game. Give it a
// cart's bytes with `openCart`; its launcher's Open button asks with
// `onOpenFileRequested`.
class Wasm4Console is Widget {
  // The console, showing its launcher.
  construct new()

  // Runs a cartridge (a `.wasm` file's bytes); `diskName` is its save disk's
  // name.
  openCart(bytes as Bytes, diskName as String) as Wasm4Console

  // Shows an error in the launcher.
  showError(message as String) as Wasm4Console

  // The launcher's Open button was pressed: pick a cart and `openCart` it.
  onOpenFileRequested(fn as Fn(Wasm4ConsoleOpenFileRequestedEvent))
}

// A Flash player: its catalog of movies, then the movie. Give it a `.swf`
// file's bytes with `loadMovie`; its Open button asks with
// `onOpenFileRequested`.
class FlashConsole is Widget {
  // The player, showing its catalog.
  construct new()

  // Plays a movie (a `.swf` file's bytes) called `name`.
  loadMovie(bytes as Bytes, name as String) as FlashConsole

  // Stops the movie and shows the catalog.
  backToCatalog() as FlashConsole

  // Starts the movie over.
  rewind() as FlashConsole

  // Plays the movie.
  play() as FlashConsole

  // Pauses the movie.
  pause() as FlashConsole

  // The Open button was pressed: pick a movie and `loadMovie` it.
  onOpenFileRequested(fn as Fn(FlashConsoleOpenFileRequestedEvent))

  // The player reports what it is doing.
  onStatus(fn as Fn(FlashConsoleStatusEvent))

  // The player opened a movie, started it, or went back to the catalog.
  onState(fn as Fn(FlashConsoleState))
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

// What a Flash player is showing.
class FlashConsoleState(of T as FlashConsole) {
  // The movie's name; null while the catalog shows.
  name as String or Null

  // The movie has started playing.
  started as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where an engine's page is: a YoreNet site (`yore`), a desktop file
// (`file`), the web (`http`) or something else (`unknown`).
class EngineSurfaceLocation {
  // What kind of place it is: "yore", "file", "http" or "unknown".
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
  // The page's title changed (Gecko).
  title as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a EngineSurface's NewWindow event carries.
class EngineSurfaceNewWindowEvent(of T as EngineSurface) {
  // The page asked for a new window with this address (Gecko).
  url as String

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

// What a Wasm4Console's OpenFileRequested event carries.
class Wasm4ConsoleOpenFileRequestedEvent(of T as Wasm4Console) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FlashConsole's OpenFileRequested event carries.
class FlashConsoleOpenFileRequestedEvent(of T as FlashConsole) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a FlashConsole's Status event carries.
class FlashConsoleStatusEvent(of T as FlashConsole) {
  // The player reports what it is doing.
  message as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
