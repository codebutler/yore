// import "gui/document" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The document a window shows: its file, and its content as one value.
class Document {
  // The file's path (it follows the file when it is renamed or moved).
  path as String // read-only

  // The file's name, without its folder.
  name as String // read-only

  // Whether it is still an unsaved draft (Save… or a rename keeps it).
  isDraft as Bool // read-only

  // Whether it has been changed since it opened.
  edited as Bool // read-only

  // The content: text, or a Map/List for a JSON document. Null for a file the
  // program only views: it reads the file itself, by `path`.
  value as Any // read-only

  // Where its YoreLink sharing is: whether it is shared, who hosts it, how
  // many are here.
  shareState as DocumentShare // read-only

  // Whether it is shared in a YoreLink session (the title palette's
  // YoreLink…, or `share`).
  sharing as Bool // read-only

  // Whether `set` may change it now: false for a peer until the host is
  // there, and after they leave; always false for a file the program only
  // views.
  editable as Bool // read-only

  // Replaces the content, as one step of Undo named `label`; marks the
  // document edited and saves it.
  set(value as Any)

  // Replaces the content, as one step of Undo named `label`; marks the
  // document edited and saves it.
  set(value as Any, label as String)

  // Marks it edited without changing the content (the close prompt then
  // asks).
  markEdited()

  // Writes it now, rather than when editing pauses.
  save()

  // Shares it: hosts a YoreLink session and shows the invite, as the title
  // palette's YoreLink… does.
  share()

  // Ends its YoreLink session (the host), or leaves it (someone it was shared
  // with).
  stopSharing()

  // Shows who is here and the invite (a ShareStatus chip's click).
  showShareInfo()

  // The content changed: by `set` (local), or from elsewhere — Undo, a
  // restored version, a collaborator — when the form should show it.
  onChange(fn as Fn(DocumentChange))

  // The file was renamed or moved.
  onPathChange(fn as Fn(DocumentPathChange))

  // Its sharing changed: it was shared or stopped, someone came or went, or
  // the host connected or left — when a form should enable or disable its
  // editing (`e.editable`).
  onShareChange(fn as Fn(DocumentShare))
}

// The value changed, and whether this program changed it.
class DocumentChange(of T as Document) {
  // The document's content now.
  value as Any

  // True for the program's own `set`; false when the value came from
  // elsewhere (Undo, a restored version, a collaborator).
  local as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The document's file moved or was renamed.
class DocumentPathChange(of T as Document) {
  // Its path now.
  path as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// Where a document's YoreLink sharing is.
class DocumentShare(of T as Document) {
  // Whether it is in a YoreLink session.
  sharing as Bool

  // "host" (this user shares it), "peer" (someone shared it with them) or ""
  // (not shared).
  role as String

  // "connecting" (a peer waiting for the host), "connected", "disconnected"
  // (the host left) or "".
  state as String

  // Whether `set` may change it now: false for a peer until the host is
  // there, and for a file the program only views.
  editable as Bool

  // The host's screen name, once they have proved who they are ("" before).
  hostName as String

  // How many people are in the session, the user included (0 when not
  // shared).
  memberCount as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
