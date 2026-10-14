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

  // Moves the program's clock on by ms milliseconds; the timers due by then
  // fire, in order.
  advance(ms as Num)

  // Closes the form, as its close button would.
  close()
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
