// import "system/testing" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record DriverModifiers {
  shift as Bool or Null
  ctrl as Bool or Null
  alt as Bool or Null
  meta as Bool or Null
}

record IncomingLetter {
  from as String or Null
  fromName as String or Null
  subject as String or Null
  body as String or Null
  kind as String or Null
}

// Starts the project under test and opens its windows.
class TestRun {
  // Starts the project at its startup window and answers that window; in one
  // test, the same window again.
  static start() as TestWindow

  // Starts the project with the window named `name` as its startup window and
  // answers it.
  static open(name as String) as TestWindow

  // Starts a terminal project's Main.run(), waits until it asks for input or
  // ends, and answers its terminal; in one test, the same running program
  // again.
  static terminal() as FakeTerminal

  // Tells the project `verb` with `args`, as another program's `Apps.tell`
  // would, and answers what its `Verbs` class answered; starts the project
  // first when it is not running.
  static tell(verb as String, args as Any) as Any
}

// One window of the running program, as a test reads and drives it.
class TestWindow {
  // The form's name.
  name as String // read-only

  // The running program, to open its other forms.
  app as TestApp // read-only

  // Whether the form is on screen.
  shown as Bool // read-only

  // The document app's current content, or null when it has no document.
  documentValue as Any // read-only

  // Reads a named control as its live widget; aborts when absent.
  [name as String] as Widget

  // The form's command `name`: whether it is enabled or checked, and its
  // label and icon, as the form has them now.
  command(name as String) as Command

  // Runs the form's command `name` as the palette, its key or a toolbar
  // button does, and waits until its handler has run; aborts when it is
  // disabled.
  run(name as String)

  // Clicks the named control.
  click(name as String)

  // Double-clicks the named control.
  doubleClick(name as String)

  // Sets the named control's text to text and raises its input event once, as
  // pasting it would.
  type(name as String, text as String)

  // Presses a key on the form, with the modifier keys given held down.
  press(key as String)

  // Presses a key on the form, with the modifier keys given held down.
  press(key as String, modifiers as DriverModifiers)

  // Picks the item `value` in the named list (pressing the row that shows
  // that text, as its user would) or drop-down.
  select(name as String, value as String)

  // Drags the control named `from` onto the control named `to`.
  drag(from as String, to as String)

  // What the user will do in the dialog form `form` the program shows next,
  // while its `showDialog()` waits.
  nextDialog(form as String) as TestDialog

  // Sends one pointer event ("down", "move" or "up") at x, y inside the named
  // control.
  pointer(name as String, phase as "down" or "up" or "move", x as Num, y as Num)

  // Sends one pointer event ("down", "move" or "up") at x, y inside the named
  // control.
  pointer(name as String, phase as "down" or "up" or "move", x as Num, y as Num, button as "left" or "middle" or "right")

  // Runs the named Canvas's Paint handler once, at the canvas's size, and
  // answers what it drew.
  paint(name as String) as TestFrame

  // Exports the current document with its `Exports` handler.
  exportAs(format as String) as String

  // Commits one Sheet cell at its one-based column and row.
  cellCommit(name as String, col as Num, row as Num, text as String)

  // Runs one Update and Paint frame of an animated canvas, advancing the
  // program clock by elapsed seconds.
  frame(name as String, elapsed as Num)

  // Moves the program's clock on by ms milliseconds; the timers due by then
  // fire, in order.
  advance(ms as Num)

  // Closes the form, as its close button would.
  close()
}

// One frame of a Canvas: what its Paint handler drew in a test.
class TestFrame {
  // Every Painter call the frame made, in order, as a map of its op and
  // arguments.
  commands as List(of Map(of String, Any)) // read-only

  // The rectangles the frame drew (`drawRect` and `drawRoundRect`), in order.
  rects as List(of FrameRect) // read-only

  // The circles the frame drew, in order.
  circles as List(of FrameCircle) // read-only

  // The text the frame drew, in order.
  texts as List(of FrameText) // read-only

  // The lines the frame drew, in order.
  lines as List(of FrameLine) // read-only

  // How many paths the frame drew.
  paths as Int // read-only

  // The frame's size: its painter's width and height, in pixels.
  size as FrameSize // read-only

  // The text drawn last over the point x, y, or null when none covers it.
  textAt(x as Num, y as Num) as String or Null

  // The colour of the pixel at x, y as the frame is drawn in the light theme:
  // [r, g, b, a], each 0 to 255.
  pixel(x as Int, y as Int) as List(of Num)
}

// Picture snapshots: what a Canvas draws, or a form's Canvases and Shapes,
// compared with a picture the project keeps.
class Snapshot {
  // A snapshot of a Canvas's frame (`TestWindow.paint`) or of a window's
  // background, Canvases and Shapes, to compare with `matches`.
  static of(target as TestWindow or TestFrame) as SnapshotMatch
}

// A picture a test compares with a stored snapshot (`Snapshot.of`).
class SnapshotMatch {
  // Compares the picture with the project's snapshot `name`: none yet → it is
  // stored and the test is marked new; different → the test fails, for
  // review.
  matches(name as String)
}

// The running program a form belongs to.
class TestApp {
  // Shows the window named `window` in the running program and answers it.
  open(name as String) as TestWindow

  // Answers the window named `name` that the program is showing, without
  // showing it: one its own code opened, the last when it opened several.
  window(name as String) as TestWindow

  // Hands the running program `url`, as a link opened elsewhere does: its
  // `Program.onUrl` runs, then what that queued.
  openUrl(url as String)
}

// The steps a test gives for a dialog window the program will show
// (`TestWindow.nextDialog`).
class TestDialog {
  // Types text into the dialog's named control, replacing what it held, as
  // pasting it would.
  type(name as String, text as String) as TestDialog

  // Clicks the dialog's named control.
  click(name as String) as TestDialog

  // Presses a key on the dialog (on the control a step last touched there).
  press(key as String) as TestDialog
}

// The fake desktop the program under test talks to: arrange it before, read
// it after.
class Fake {
  // The test's files: what the program's Files calls read and write.
  static files as FakeFiles // read-only

  // The test's web: what the program's Http calls fetch.
  static http as FakeHttp // read-only

  // The test's dialogs: the answers they give and the messages they showed.
  static dialogs as FakeDialogs // read-only

  // The test's clock: what the program's Date and timers run on.
  static clock as FakeClock // read-only

  // The test's clipboard.
  static clipboard as FakeClipboard // read-only

  // The test's speakers: the tones the program played.
  static audio as FakeAudio // read-only

  // The test's printer: what the program printed.
  static printer as FakePrinter // read-only

  // The test's mailbox: letters to deliver to the program, and what it sent.
  static mail as FakeMail // read-only

  // The test's packages and synced folders: what the program's Packages and
  // Sync see.
  static shelf as FakeShelf // read-only

  // What the test's desktop shares with its neighbors: what the program's
  // Sharing reads and changes.
  static sharing as FakeSharing // read-only

  // The test's address book: what the program's Contacts reads and changes.
  static contacts as FakeContacts // read-only

  // The test's archives: what the program's Archive opens.
  static archives as FakeArchives // read-only

  // The test's terminal: the arguments a terminal program starts with, the
  // lines typed into it, and what it wrote.
  static terminal as FakeTerminal // read-only

  // The test's random numbers: the seed `Random.new()` follows.
  static random as FakeRandom // read-only
}

// The files of a test: put files there before the program runs, read what it
// wrote after.
class FakeFiles {
  // Puts a file with this text at path.
  write(path as String, text as String)

  // The text of the file at path; aborts with NOT_FOUND when there is none.
  read(path as String) as String

  // Whether there is a file or folder at path.
  exists(path as String) as Bool

  // The paths directly inside folder, sorted.
  list(folder as String) as List(of String)

  // Takes the file at path away, as another program deleting it would (no
  // watch hears it).
  remove(path as String)

  // Runs `fn` while the program's next file call of this kind is in flight:
  // what another program does meanwhile.
  onNext(operation as "read" or "write" or "remove" or "uniqueName" or "list", fn as Fn())

  // Makes the program's next file call of this kind fail with `message`, as a
  // full disk or a vanished file would.
  failNext(operation as "read" or "write" or "remove" or "uniqueName" or "list", message as String)
}

// The web of a test: what each URL answers, and which URLs the program asked
// for.
class FakeHttp {
  // Every URL the program asked for, in order.
  requests as List(of String) // read-only

  // Makes url answer with body: `respond(url, body)` for a 200, `respond(url,
  // status, body)` for another status.
  respond(url as String, bodyOrStatus as String or Num)

  // Makes url answer with body: `respond(url, body)` for a 200, `respond(url,
  // status, body)` for another status.
  respond(url as String, bodyOrStatus as String or Num, body as String)
}

// The dialogs of a test: queue the answers they give, and read the messages
// they showed.
class FakeDialogs {
  // Every message a dialog showed, in order ("? message" for a prompt).
  shown as List(of String) // read-only

  // Queues choice as the answer to the next dialog whose message contains
  // match.
  answer(match as String)

  // Queues choice as the answer to the next dialog whose message contains
  // match.
  answer(match as String, choice as String or Bool)
}

// The clock of a test: the program's Date reads it and its timers run on it.
class FakeClock {
  // The instant the clock reads, in milliseconds since 1970.
  now as Num // read-only

  // Sets the clock to an instant, in milliseconds since 1970 (a Date's
  // `epoch`, as `Date.now().epoch`).
  set(epochMs as Num)

  // Moves the clock on by ms milliseconds; the timers due by then fire, in
  // order.
  advance(ms as Num)
}

// The clipboard of a test.
class FakeClipboard {
  // The text on the clipboard.
  read() as String

  // Puts text on the clipboard.
  write(text as String)
}

// The speakers of a test: the tones the program played.
class FakeAudio {
  // Every tone the program played, in order, as the options Audio.tone was
  // given.
  played as List(of Map(of String, Any)) // read-only
}

// The printer of a test: what the program printed.
class FakePrinter {
  // How many pages the program printed, every document's together.
  pages as Int // read-only

  // Every line the program printed, in order, one per line.
  text as String // read-only
}

// The mailbox of a test: deliver letters to the program, and read every
// folder.
class FakeMail {
  // The letters the program sent, newest first (its Sent folder).
  sent as List(of MailItem) // read-only

  // Delivers a letter to the Inbox, tells every Mail.watch, waits until the
  // program has handled it, and answers it.
  receive(letter as IncomingLetter) as MailItem

  // The letters in the folder, newest first.
  list(folder as "Inbox" or "Outbox" or "Sent" or "Drafts") as List(of MailItem)
}

// The packages and synced folders of a test: arrange what the program's
// Packages and Sync see, and read what it changed.
class FakeShelf {
  // Every package the catalog offers, with whether it is installed.
  packages as List(of PackageInfo) // read-only

  // Every synced folder.
  shares as List(of SyncShare) // read-only

  // Adds a package to the catalog, not installed, at version "1"; aborts when
  // the id is offered already.
  addPackage(id as String, title as String)

  // Sets whether the package is installed: "current" (its version), "stale"
  // (an older one; an update is available) or "missing".
  setPackageState(id as String, state as "missing" or "current" or "stale")

  // Adds a folder this desktop syncs, not paused, and answers it.
  createShare(name as String, folder as String) as SyncShare

  // Pauses or resumes syncing the folder `id`.
  setSharePaused(id as String, paused as Bool)
}

// What a test's desktop shares with its neighbors: arrange it, and read what
// the program changed.
class FakeSharing {
  // The name neighbors see this desktop by.
  computerName as String // read-only

  // Whether neighbors see the shared folders.
  fileSharing as Bool // read-only

  // The folders the desktop shares, in the order they were shared.
  sharedFolders as List(of String) // read-only

  // Renames the desktop (trimmed); aborts when the name is empty.
  setComputerName(name as String)

  // Turns file sharing on or off, and waits until the program has heard it.
  setFileSharing(on as Bool)

  // Shares the folder at path (sharing it again changes nothing), and waits
  // until the program has heard it; aborts for a folder that cannot be shared
  // (the Trash, the Desktop, the programs' data folders).
  shareFolder(path as String)

  // Stops sharing the folder at path, and waits until the program has heard
  // it.
  unshareFolder(path as String)
}

// A test's address book: arrange its cards, play the people they are linked
// to, and read what the program changed.
class FakeContacts {
  // Every card in the address book, in the order they were filed.
  cards as List(of AddressBookCard) // read-only

  // Files a card (or changes the one `update.id` names) and answers it;
  // aborts when the key is not a YoreNet key.
  add(update as ContactUpdate) as AddressBookCard

  // The person behind `pubkey` publishes `card` (their My Card; all empty for
  // none) under `screenName`, and waits until the program has heard it; false
  // when no card is linked to them or nothing changed.
  publish(pubkey as String, card as ContactCard, screenName as String) as Bool
}

// The archives of a test: put one at a path, and the program's Archive opens
// it.
class FakeArchives {
  // Puts an archive at `path` holding `files`: each one's path inside the
  // archive, and its text.
  add(path as String, files as Map(of String, String))

  // Encrypts every file in the archive at `path`; aborts with NOT_FOUND when
  // there is none.
  lock(path as String, password as String)

  // Gives the file at `inside`, in the archive at `path`, an icon of its own.
  icon(path as String, inside as String, url as String)
}

// The terminal of a test: the arguments a terminal program starts with, the
// lines typed into it, and everything it wrote.
class FakeTerminal {
  // The command-line arguments the program reads with `Terminal.args()`.
  args as List(of String) // read-only

  // Everything the program wrote, with `Terminal.write` and `System.print`,
  // in order.
  output as String // read-only

  // Whether the program is waiting in `Terminal.readLine` for a line.
  waiting as Bool // read-only

  // Whether the program's Main.run() has returned or failed.
  ended as Bool // read-only

  // How the program ended: 0 when Main.run() returned, 1 when it failed; null
  // while it runs.
  exitCode as Int or Null // read-only

  // The program's error when it failed (exit code 1), else null.
  error as String or Null // read-only

  // Sets the arguments the program starts with; aborts once it has started
  // and until it has ended.
  setArgs(args as List(of String))

  // Types a line into the program's waiting `Terminal.readLine`, and waits
  // until it asks for input again or has ended.
  type(line as String)

  // Ends the input: the waiting `Terminal.readLine` answers null, as every
  // later one does; then waits until the program reads again (null) or ends.
  close()
}

// The random numbers of a test: every `Random.new()` with no seed follows the
// test's seed.
class FakeRandom {
  // The seed the program's `Random.new()`s follow (1 until `seed` changes
  // it).
  current as Int // read-only

  // Sets the seed the program's `Random.new()`s follow: a whole number from 0
  // to 4294967295.
  seed(seed as Int)
}

// A rectangle a frame drew (`drawRect` or `drawRoundRect`), as its Paint
// handler gave it.
class FrameRect {
  // Its left edge.
  x as Num

  // Its top edge.
  y as Num

  // Its width.
  width as Num

  // Its height.
  height as Num

  // Its paint's colour, as text (`accent`, `#336699`).
  color as String

  // Whether it was stroked (an outline) rather than filled.
  stroke as Bool
}

// A circle a frame drew, as its Paint handler gave it.
class FrameCircle {
  // Its centre's x.
  x as Num

  // Its centre's y.
  y as Num

  // Its radius.
  radius as Num

  // Its paint's colour, as text.
  color as String
}

// A piece of text a frame drew, as its Paint handler gave it.
class FrameText {
  // The text.
  text as String

  // Where its baseline starts: x.
  x as Num

  // Where its baseline starts: y.
  y as Num

  // Its font's size (16 when it was drawn with no font).
  size as Num

  // Its paint's colour, as text.
  color as String
}

// A line a frame drew, as its Paint handler gave it.
class FrameLine {
  // Where it starts: x.
  x0 as Num

  // Where it starts: y.
  y0 as Num

  // Where it ends: x.
  x1 as Num

  // Where it ends: y.
  y1 as Num

  // Its paint's colour, as text.
  color as String
}

// The size of a frame: its painter's, in pixels.
class FrameSize {
  // How wide.
  width as Num

  // How tall.
  height as Num
}
