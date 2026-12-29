// import "system/sharing" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// What this desktop shares with its neighbors on YoreNet: its name, its
// folders, its site and its shell.
class Sharing {
  // Whether neighbors see this desktop's shared folders under `/Neighbors`.
  static fileSharing as Bool // read-only

  // The folders this desktop shares with its neighbors, each as a path from
  // the home folder (`/Pictures`).
  static sharedFolders as List(of String) // read-only

  // Whether neighbors can browse this desktop's web site (the site folder).
  static webServing as Bool // read-only

  // Whether neighbors can open this desktop's shell.
  static shellServing as Bool // read-only

  // Whether the folder `path`, from the root or from the home folder, may
  // never be shared (the Trash, the Desktop, the programs' data folders, the
  // home folder that holds them).
  static isReserved(path as String) as Bool

  // This desktop's name as its neighbors see it.
  static computerName() as String

  // Renames this desktop for its neighbors; "empty" when `name` is blank.
  static setComputerName(name as String) as "saved" or "empty"

  // Turns file sharing on or off: whether neighbors see this desktop's shared
  // folders.
  static setFileSharing(on as Bool)

  // Shares the folder `path` with neighbors: "added", "reserved" (one that
  // may never be shared), "duplicate" or "unshared" (somebody stopped sharing
  // it before its disk had answered).
  static shareFolder(path as String) as "added" or "reserved" or "duplicate" or "unshared"

  // Stops sharing the folder `path` (its files stay).
  static unshareFolder(path as String)

  // Serves this desktop's web site to neighbors, or stops.
  static setWebServing(on as Bool)

  // Lets neighbors open this desktop's shell, or stops.
  static setShellServing(on as Bool)

  // Fires each time fileSharing changes, for as long as the program runs.
  static onFileSharingChange(fn as Fn(FileSharingChangeEvent))

  // Fires each time sharedFolders changes, for as long as the program runs.
  static onSharedFoldersChange(fn as Fn(SharedFoldersChangeEvent))

  // Fires each time webServing changes, for as long as the program runs.
  static onWebServingChange(fn as Fn(WebServingChangeEvent))

  // Fires each time shellServing changes, for as long as the program runs.
  static onShellServingChange(fn as Fn(ShellServingChangeEvent))
}

// What a change of Sharing.fileSharing carries.
class FileSharingChangeEvent {
  // The new value.
  value as Bool

  // The value before the change.
  previous as Bool or Null
}

// What a change of Sharing.sharedFolders carries.
class SharedFoldersChangeEvent {
  // The new value.
  value as List(of String)

  // The value before the change.
  previous as List(of String) or Null
}

// What a change of Sharing.webServing carries.
class WebServingChangeEvent {
  // The new value.
  value as Bool

  // The value before the change.
  previous as Bool or Null
}

// What a change of Sharing.shellServing carries.
class ShellServingChangeEvent {
  // The new value.
  value as Bool

  // The value before the change.
  previous as Bool or Null
}
