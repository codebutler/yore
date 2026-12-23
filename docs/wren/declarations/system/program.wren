// import "system/program" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Which files the desktop asked the program to open.
class OpenEvent {
  // Their paths, in the order they were given.
  paths as List(of String)
}

// A URL for the program's scheme (`notes:new`, `notes:open?id=7`).
class UrlEvent {
  // The whole URL, as it was given.
  url as String

  // Its scheme, lowercase, without the colon.
  scheme as String

  // Everything after `scheme:`.
  rest as String
}

// A file action the user chose on a file (its row in the file's right-click
// menu).
class FileActionEvent {
  // The action's id, as the app's `fileActions` names it.
  action as String

  // The file's path.
  path as String
}

// Another program's request for one of this program's verbs (`Apps.tell`).
class VerbRequest {
  // The verb asked for.
  name as String // read-only

  // What the caller passed (`Apps.tell(app, verb, args)`'s args).
  args as Any // read-only

  // Answers the request: what `Apps.tell` returns. Only the first answer (or
  // failure) counts.
  answer(value as Any)

  // Fails the request: the caller's `Apps.tell` fails with `message`.
  fail(message as String)
}

// The desktop's request for the program's document in one export format.
class ExportRequest {
  // The format asked for ("csv", "html").
  format as String // read-only

  // The document's value, to export.
  value as Any // read-only

  // Answers with the exported text. Only the first answer (or failure)
  // counts.
  answer(text as Any)

  // Fails the request: the export fails with `message`.
  fail(message as String)
}

// The running program: the one making the call — a Wrench project, a Scribe
// script, a droplet, a page's server code.
class Program {
  // The program's name: a project's, a script's, a droplet's.
  static title() as String

  // The folder the program lives in ("" when it has none).
  static path() as String

  // The app id when this program is running as an installed app, or null for
  // a project running inside Wrench or a standalone script.
  static app() as String or Null

  // Ends the program at once. A Wrench program's forms close without their
  // Unload handlers (VB's End); a script stops where it is.
  static end()

  // Opens a file in this program's document window, raising its existing
  // window when it is already open. The request runs after the current
  // handler returns. Only programs with a started document kind for the
  // file's type (`Documents.kind`, a Wrench app's document form) support
  // this.
  static openFile(path as String)

  // A resource embedded in the project, or a file beside it, by name: its
  // bytes as a String of bytes.
  static resource(name as String) as Bytes

  // A resource name as Program.resource takes it, or an error saying why not:
  // a relative path of plain names that stays inside the project's folder.
  static checkResourceName(name as String) as String

  // Calls handler with each set of files the desktop asks the program to
  // open.
  static onOpen(handler as Fn(OpenEvent))

  // Calls handler with each URL of the program's scheme the desktop opens.
  static onUrl(handler as Fn(UrlEvent))

  // Calls handler each time the program is launched again while it runs.
  static onLaunch(handler as Fn())

  // Calls handler with each file action the user chooses on a file.
  static onFileAction(handler as Fn(FileActionEvent))

  // Answers another program's requests for the verb `name` (`Apps.tell(app,
  // name, args)`) with handler.
  static onVerb(name as String, handler as Fn(VerbRequest))

  // Answers the desktop's requests to export the program's document as
  // `format` with handler.
  static onExport(format as String, handler as Fn(ExportRequest))

  // The URL the desktop launched the program with (a made app opened by an
  // invite or a link), or null.
  static launchUrl() as String or Null

  // Installs a disc package if it is not installed yet, mounts it, and
  // returns where.
  static disc(id as String) as String
}
