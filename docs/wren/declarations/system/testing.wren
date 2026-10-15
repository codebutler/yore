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

// Starts the project under test and opens its forms.
class TestRun {
  // Starts the project at its startup form and answers that form; in one
  // test, the same form again.
  static start() as TestForm

  // Starts the project with the form named `form` as its startup form and
  // answers it.
  static open(form as String) as TestForm
}

// One form of the running program, as a test reads and drives it.
class TestForm {
  // The form's name.
  name as String // read-only

  // The running program, to open its other forms.
  app as TestApp // read-only

  // Whether the form is on screen.
  shown as Bool // read-only

  // Reads the named control as its live widget; aborts when the name is
  // absent.
  [name as String] as Widget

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

  // Picks the item `value` in the named list or drop-down.
  select(name as String, value as String)

  // Drags the control named `from` onto the control named `to`.
  drag(from as String, to as String)

  // Sends one pointer event ("down", "move" or "up") at x, y inside the named
  // control.
  pointer(name as String, phase as "down" or "up" or "move", x as Num, y as Num)

  // Sends one pointer event ("down", "move" or "up") at x, y inside the named
  // control.
  pointer(name as String, phase as "down" or "up" or "move", x as Num, y as Num, button as "left" or "middle" or "right")

  // Runs the named Canvas's Paint handler once, at the canvas's size, and
  // answers what it drew.
  paint(name as String) as TestFrame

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
  // A snapshot of a Canvas's frame (`TestForm.paint`) or of a form's
  // background, Canvases and Shapes, to compare with `matches`.
  static of(target as TestForm or TestFrame) as SnapshotMatch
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
  // Shows the form named `form` in the running program and answers it.
  open(form as String) as TestForm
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
