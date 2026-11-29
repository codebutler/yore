// import "lib/documents" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record DocumentKindSpec {
  type as String
  label as String
  icon as String or Null
  content as "text" or "json" or Null
  exports as List(of String) or Null
  share as Bool or Null
  scheme as String or Null
  coalesce as Bool or Null
}

record DocumentStartOptions {
  drafts as Bool or Null
}

// A program's documents: files of one type, each shown in a window of the
// program's own, with the desktop's document chrome.
class Documents {
  // Declares the program's kind of document: its files' type, its folders,
  // its icon, how a file holds its value.
  static kind(spec as DocumentKindSpec) as DocumentKind
}

// A kind of document a program shows: one window per file, with drafts,
// Save…, rename, recents, Undo and History, Revert to ▸, the close prompt,
// Export ▸ and (when it shares) YoreLink… — the desktop's own document
// chrome. The program makes each window when `onOpen` asks, with the document
// in its options; the kind does the rest.
class DocumentKind {
  // The type its files are written with.
  type as String // read-only

  // Its folders' name.
  label as String // read-only

  // Shows the file at `path`: raises the window that shows it already, else
  // opens it and asks `onOpen` for a window. False when it could not open the
  // file or no window showed it; fails with the `onOpen` handler's error when
  // that failed.
  open(path as String) as Bool

  // Makes a new draft and asks `onOpen` for a window for it — what the
  // document chrome's New does, for a program's own "new document" action.
  // False when the kind has ended or no window showed the draft; fails with
  // the `onOpen` handler's error when that failed. Needs an `onOpen` handler.
  // `opened`, when given, runs once with the draft's own event after its
  // `onOpen` handler finished and a window showed it (never for another
  // document, so a program can finish setting up the draft it made). Not
  // called when no window showed it.
  create() as Bool

  // Makes a new draft and asks `onOpen` for a window for it — what the
  // document chrome's New does, for a program's own "new document" action.
  // False when the kind has ended or no window showed the draft; fails with
  // the `onOpen` handler's error when that failed. Needs an `onOpen` handler.
  // `opened`, when given, runs once with the draft's own event after its
  // `onOpen` handler finished and a window showed it (never for another
  // document, so a program can finish setting up the draft it made). Not
  // called when no window showed it.
  create(opened as Fn(DocumentOpen)) as Bool

  // Opens an invite someone sent (`<scheme>:join?…`) in a window of its own:
  // a peer's copy, with no file, read only until the host is there. A session
  // already showing in a window is brought forward instead (one whose session
  // died is joined afresh in a new window). False when it could not; fails
  // with the `onOpen` handler's error when that failed.
  join(invite as String) as Bool

  // The launch: opens the files the program was launched with (and the
  // invites), else — unless `options.drafts` is false — the drafts it left,
  // else a new draft. From then on the kind takes its files and invites the
  // desktop asks the program to open (`Program.openFile` included), and opens
  // them at once; before, they wait. Needs an `onOpen` handler.
  start()

  // The launch: opens the files the program was launched with (and the
  // invites), else — unless `options.drafts` is false — the drafts it left,
  // else a new draft. From then on the kind takes its files and invites the
  // desktop asks the program to open (`Program.openFile` included), and opens
  // them at once; before, they wait. Needs an `onOpen` handler.
  start(options as DocumentStartOptions)

  // The kind wants a window for `e.document`: a file to show, or a peer's
  // copy of a shared document. Make a window with the document in its options
  // (`{"document": e.document}`) and show it. The handler may be async; a
  // handler that fails, or shows no window, closes the document. The latest
  // handler is the one asked. A document shows in one window: a second window
  // made with it, or one made once it has closed, is refused.
  onOpen(fn as Fn(DocumentOpen))
}

// The kind wants a window for a document (`DocumentKind.onOpen`).
class DocumentOpen(of T as DocumentKind) {
  // The document to show: make a window with `{"document": e.document}` and
  // show it.
  document as Document

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
