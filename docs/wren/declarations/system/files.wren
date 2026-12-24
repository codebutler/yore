// import "system/files" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record CheckpointOptions {
  label as String or Null
}

record CopyOptions {
  id as String or Null
}

record FileBase {
  modifiedAt as Num or Null
  size as Num or Null
  generation as Num or Null
}

record FileRecord {
  id as String or Null
  parentId as String or Null
  name as String or Null
  type as String or Null
  path as String or Null
  parent as String or Null
  modifiedAt as Num or Null
  writable as Bool or Null
  versioning as Bool or Null
  icon as FileIcon or Null
  target as String or Null
  body as String or Null
  file as String or Null
  mime as String or Null
  size as Num or Null
  generation as Num or Null
  kind as String or Null
  origName as String or Null
  originalPath as String or Null
  x as Num or Null
  y as Num or Null
  hidden as Bool or Null
  creator as String or Null
}

record ItemOptions {
  id as String or Null
}

record ListOptions {
  hidden as Bool or Null
}

record MkdirOptions {
  icon as FileIcon or Null
}

record MoveOptions {
  overwrite as Bool or Null
  acrossVolumes as Bool or Null
}

record OpenWriteOpts {
  append as Bool or Null
  mime as String or Null
  versioning as Bool or Null
  deferPersistence as Bool or Null
}

record PatchOptions {
  bookkeeping as Bool or Null
  session as String or Null
  base as FileBase or Null
}

record RenameOptions {
  name as String or Null
  parentId as String or Null
  overwrite as Bool or Null
  acrossVolumes as Bool or Null
}

record RestoreOptions {
  anyway as Bool or Null
  session as String or Null
  base as FileBase or Null
}

record SessionOptions {
  app as String or Null
  participants as List(of SessionParticipant) or Null
}

record WatchOptions {
  itemsOnly as Bool or Null
}

record WriteOptions {
  session as String or Null
  base as FileBase or Null
}

// Reads and writes files on the desktop's filesystem, the same one Filer
// shows.
class Files {
  // Ejects the removable volume mounted at path (a disc); its files stay
  // stored.
  static unmount(path as String)

  // Whether path is a removable volume Eject would unmount (a mounted disc).
  static isEjectable(path as String) as Bool

  // Every mounted volume: where it is, what stores it, and whether it can be
  // written.
  static listMounts() as List(of MountInfo)

  // Calls fn with each change to anything under prefix, until the watch is
  // cancelled.
  static watch(prefix as String, fn as Fn(FileChange)) as FileWatch

  // Calls fn with each change to anything under prefix, until the watch is
  // cancelled.
  static watch(prefix as String, fn as Fn(FileChange), options as WatchOptions) as FileWatch

  // The files and folders in the folder at path, as FileEntry values.
  static list(path as String) as List(of FileEntry)

  // The files and folders in the folder at path, as FileEntry values.
  static list(path as String, options as ListOptions) as List(of FileEntry)

  // The entry at path, or null if nothing is there.
  static stat(path as String) as FileEntry or Null

  // Whether Filer treats path as read-only for the user (system folders under
  // /Home such as the Trash itself).
  static isUserReadOnly(path as String) as Bool

  // Whether a file or folder is at path.
  static exists(path as String) as Bool

  // Whether path can be written: it lies under a mount that accepts changes
  // there.
  static isWritablePath(path as String) as Bool

  // Whether path is a folder this desktop shares with its neighbors on
  // YoreNet.
  static isSharedPath(path as String) as Bool

  // The entry at path; aborts with `ENOENT: <path>` if nothing is there.
  static read(path as String) as FileEntry

  // Writes an entry to path and returns it as stored.
  static write(path as String, record as FileRecord) as FileEntry

  // Writes an entry to path and returns it as stored.
  static write(path as String, record as FileRecord, opts as WriteOptions) as FileEntry

  // Opens a file for writing piece by piece (created or emptied, or appended
  // to), as a FileWriter.
  static openWrite(path as String) as FileWriter

  // Opens a file for writing piece by piece (created or emptied, or appended
  // to), as a FileWriter.
  static openWrite(path as String, opts as OpenWriteOpts) as FileWriter

  // Returns null when the host confirms enough space for `bytesNeeded` more
  // bytes; otherwise explains why the write cannot safely start. Keeps
  // capacity in reserve for other files. An unavailable capacity estimate
  // also refuses.
  static storageQuotaShortfall(bytesNeeded as Num) as String or Null

  // Creates the folder at path (its parent must exist) and returns it; a
  // folder already there is kept.
  static mkdir(path as String) as FileEntry

  // Creates the folder at path (its parent must exist) and returns it; a
  // folder already there is kept.
  static mkdir(path as String, opts as MkdirOptions) as FileEntry

  // Changes some of the fields of the entry at path and returns it.
  static patch(path as String, partial as FileRecord) as FileEntry

  // Changes some of the fields of the entry at path and returns it.
  static patch(path as String, partial as FileRecord, opts as PatchOptions) as FileEntry

  // Renames (or moves, within one volume) the item at srcPath to dstPath;
  // returns it.
  static rename(srcPath as String, dstPath as String) as FileEntry

  // Renames (or moves, within one volume) the item at srcPath to dstPath;
  // returns it.
  static rename(srcPath as String, dstPath as String, opts as MoveOptions) as FileEntry

  // Copies the file or directory at srcPath to dstPath (across volumes too)
  // and returns the copy.
  static copy(srcPath as String, dstPath as String) as FileEntry

  // Copies the file or directory at srcPath to dstPath (across volumes too)
  // and returns the copy.
  static copy(srcPath as String, dstPath as String, opts as CopyOptions) as FileEntry

  // Copies the file or directory at srcPath to dstPath (across volumes too)
  // and returns the copy.
  static copy(srcPath as String, dstPath as String, opts as CopyOptions, onProgress as Fn(CopyProgress)) as FileEntry

  // Moves the item at srcPath to dstPath within one volume; returns it.
  static move(srcPath as String, dstPath as String) as FileEntry

  // Moves the item at srcPath to dstPath within one volume; returns it.
  static move(srcPath as String, dstPath as String, opts as MoveOptions) as FileEntry

  // Moves the item at srcPath to dstPath within one volume; returns it.
  static move(srcPath as String, dstPath as String, opts as MoveOptions, onProgress as Fn(CopyProgress)) as FileEntry

  // The raw bytes of the file at path, as a String of bytes, however the file
  // stores them.
  static readBlob(path as String) as Bytes

  // How many bytes the file at path holds, however the file stores them.
  static size(path as String) as Num

  // The text of the file at path (a note, a `.txt`, a `.wren` script),
  // decoded as UTF-8.
  static readText(path as String) as String

  // Reads several files as text at once, in the order given: null where there
  // is no file (or it cannot be read).
  static readTexts(paths as List(of String)) as List(of String or Null)

  // Writes text to path as a text file and returns the file's entry.
  static writeText(path as String, text as String) as FileEntry

  // Writes text to path as a text file and returns the file's entry.
  static writeText(path as String, text as String, opts as WriteOptions) as FileEntry

  // Writes raw bytes to path as a file and returns its entry; the kind is
  // guessed from the extension.
  static writeBlob(path as String, bytes as Bytes) as FileEntry

  // Writes raw bytes to path as a file and returns its entry; the kind is
  // guessed from the extension.
  static writeBlob(path as String, bytes as Bytes, opts as WriteOptions) as FileEntry

  // The named alternate stream of the file at path (a Mac resource fork is
  // "rsrc"), or null.
  static readFork(path as String, name as String) as Bytes or Null

  // A URL for the file at path that a picture or player can load, valid for a
  // few minutes.
  static readURL(path as String) as String

  // Deletes the item at path for good, with its version history. Moving it to
  // the Trash is kinder: `moveToTrash`.
  static remove(path as String)

  // Deletes the item at path for good, with its version history. Moving it to
  // the Trash is kinder: `moveToTrash`.
  static remove(path as String, item as ItemOptions)

  // The entry with id (it survives renames and moves), or null if it is gone.
  static statById(id as String) as FileEntry or Null

  // The entry with id; aborts with `ENOENT` if it is gone.
  static readById(id as String) as FileEntry

  // Replaces the entry with id (wherever it now is) with record; returns it.
  static writeById(id as String, record as FileRecord) as FileEntry

  // Replaces the entry with id (wherever it now is) with record; returns it.
  static writeById(id as String, record as FileRecord, opts as WriteOptions) as FileEntry

  // Changes some fields of the entry with id; returns it.
  static patchById(id as String, partial as FileRecord) as FileEntry

  // Changes some fields of the entry with id; returns it.
  static patchById(id as String, partial as FileRecord, opts as WriteOptions) as FileEntry

  // Deletes the entry with id for good. Nothing happens if it is already
  // gone.
  static removeById(id as String)

  // Renames the entry with id, or moves it into the folder with parentId;
  // returns it.
  static renameById(id as String) as FileEntry

  // Renames the entry with id, or moves it into the folder with parentId;
  // returns it.
  static renameById(id as String, options as RenameOptions) as FileEntry

  // The saved versions of the file with id, newest first (see
  // `listVersions`).
  static listVersionsById(id as String) as List(of FileVersion)

  // The saved versions of the file at path, newest first.
  static listVersions(path as String) as List(of FileVersion)

  // One saved version of the file with id, with the record as it was; null if
  // there is none.
  static readVersionById(id as String, vid as Num) as FileVersionRecord or Null

  // Puts a saved version back as the file's contents; returns the file.
  static restoreVersionById(id as String, vid as Num) as FileEntry

  // Puts a saved version back as the file's contents; returns the file.
  static restoreVersionById(id as String, vid as Num, opts as RestoreOptions) as FileEntry

  // Forgets one saved version of the file with id.
  static deleteVersionById(id as String, vid as Num)

  // Keeps the file with id as it is now as a version (see `checkpoint`); null
  // for a file that keeps no history.
  static checkpointById(id as String) as FileVersion or Null

  // Keeps the file with id as it is now as a version (see `checkpoint`); null
  // for a file that keeps no history.
  static checkpointById(id as String, opts as CheckpointOptions) as FileVersion or Null

  // Keeps the file at path as it is now as a version, and returns it; null
  // for a file that keeps no history.
  static checkpoint(path as String) as FileVersion or Null

  // Keeps the file at path as it is now as a version, and returns it; null
  // for a file that keeps no history.
  static checkpoint(path as String, opts as CheckpointOptions) as FileVersion or Null

  // Names the version vid of the file with id (an empty label removes the
  // name); returns it.
  static labelVersionById(id as String, vid as Num, label as String) as FileVersion

  // Names a saved version of the file at path, like labelling a floppy;
  // returns it.
  static labelVersion(path as String, vid as Num, label as String) as FileVersion

  // The sessions on the file with id, newest first (see `listSessions`).
  static listSessionsById(id as String) as List(of FileSessionInfo)

  // The sessions on the file at path, newest first: which app had it open,
  // when, and how often it changed it.
  static listSessions(path as String) as List(of FileSessionInfo)

  // Opens a session on the file with id (see `beginSession`).
  static beginSessionById(id as String) as FileSession

  // Opens a session on the file with id (see `beginSession`).
  static beginSessionById(id as String, opts as SessionOptions) as FileSession

  // Opens a session on the file at path: the program's work on it is grouped
  // in the file's history until the session ends.
  static beginSession(path as String) as FileSession

  // Opens a session on the file at path: the program's work on it is grouped
  // in the file's history until the session ends.
  static beginSession(path as String, opts as SessionOptions) as FileSession

  // The path of a named folder on this computer's filesystem.
  static folder(name as "home" or "documents" or "desktop" or "downloads" or "music" or "movies" or "pictures" or "games" or "trash" or "shared" or "site" or "sync") as String

  // The folder where the app or service `id` keeps its own data.
  static appDataFolder(id as String) as String

  // The path of the entry with id now, or null if it is gone.
  static pathFor(id as String) as String or Null

  // Creates an alias at path that opens target; returns it.
  static mkAlias(path as String, target as String) as FileEntry

  // Creates an alias at path that opens target; returns it.
  static mkAlias(path as String, target as String, extra as FileRecord) as FileEntry

  // The entry an alias at path finally leads to (path's own entry if it is no
  // alias), or null if a link is missing.
  static resolveAlias(path as String) as FileEntry or Null

  // The entry an alias at path finally leads to (path's own entry if it is no
  // alias), or null if a link is missing.
  static resolveAlias(path as String, limit as Int) as FileEntry or Null

  // base, or base with " (2)", " (3)"… before its extension: the first name
  // not taken in the folder parent.
  static uniqueName(parent as String, base as String) as String

  // Moves the item at path to the Trash and returns its path there.
  static moveToTrash(path as String) as String

  // Moves the item at path to the Trash and returns its path there.
  static moveToTrash(path as String, item as ItemOptions) as String

  // Moves an item out of the Trash to where it was (beside it, if that name
  // is taken); returns its path.
  static restoreFromTrash(trashPath as String) as String

  // Deletes everything in the Trash for good.
  static emptyTrash()

  // A folder icon with glyph inside it: how an app marks the folder it keeps
  // its files in.
  static appFolderIcon(inside as String) as FileIcon
}

// One mounted volume, as listMounts reports it.
class MountInfo {
  // Where it is mounted.
  path as String

  // Its kind of storage ("user-fs", "static-fs", "net-fs", …).
  backend as String

  // Whether it can be written: every path, some paths, or none.
  writable as "yes" or "partial" or "no"
}

// One change under a watched folder, as `Files.watch` reports it.
class FileChange {
  // The path that changed.
  path as String

  // How: "remove", "move", "mount", "unmount"; absent for a write. "lost":
  // more changed than could be told, so look at what is there.
  kind as String or Null

  // The changed file's id (it survives renames and moves).
  id as String or Null

  // A move's old path.
  from as String or Null

  // A move's new path.
  to as String or Null

  // A move's id before it (the same file).
  fromId as String or Null

  // A move's id after it (the same file).
  toId as String or Null

  // True when the write only stamps bookkeeping (Trash's originalPath), not
  // new content: refresh a view, but the file did not change.
  bookkeeping as Bool or Null
}

// A watch `Files.watch` started: cancel it to stop hearing changes.
class FileWatch {
  // Whether it still reports changes.
  active as Bool // read-only

  // Stops it for good.
  cancel()
}

// A file or folder on the desktop's filesystem, as VFS reports it.
class FileEntry {
  // Its id: it survives renames and moves (Files.statById).
  id as String or Null

  // Its folder's id.
  parentId as String or Null

  // Its name, with any extension.
  name as String or Null

  // Its kind: "folder", "note", "image", "music", "movie", "file", "alias",
  // "app"…
  type as String or Null

  // Its full path.
  path as String or Null

  // Its folder's path.
  parent as String or Null

  // When it last changed, in milliseconds since 1970.
  modifiedAt as Num or Null

  // Whether it can be changed.
  writable as Bool or Null

  // Whether overwriting it keeps a version (false: no history).
  versioning as Bool or Null

  // Its icon, when it has its own (a folder an app made, a shortcut).
  icon as FileIcon or Null

  // An alias's target path.
  target as String or Null

  // A note's text, or an image inline as a data URL.
  body as String or Null

  // A seeded file's static asset URL.
  file as String or Null

  // Its media type ("image/png").
  mime as String or Null

  // Its size in bytes.
  size as Num or Null

  // Which of the files that had its place it is (see FileBase).
  generation as Num or Null

  // An app entry's kind ("app", "wallpaper", "saver"), or null for imported
  // files without an application kind.
  kind as String or Null

  // The name it arrived with (a dropped file).
  origName as String or Null

  // In the Trash: where it came from.
  originalPath as String or Null

  // Its position on the desktop, left.
  x as Num or Null

  // Its position on the desktop, top.
  y as Num or Null

  // Omitted from directory listings but still accessible by path.
  hidden as Bool or Null

  // The app that made it ("script" for a script's).
  creator as String or Null
}

// A file being written piece by piece: Files.openWrite made it.
class FileWriter {
  // The file's path.
  path as String // read-only

  // Current logical byte length, including deferred mutations.
  size as Num // read-only

  // Append bytes and persist (or buffer when deferPersistence is enabled).
  write(data as Bytes)

  // Shrink the file to `size` bytes (0 ≤ size ≤ current).
  truncate(size as Num)

  // Write bytes at `offset`, over what is there. Past the end the file grows,
  // and what lies between is zeros. A file on another computer can only grow
  // at its end.
  writeAt(offset as Num, data as Bytes)

  // Persist buffered mutations, if any.
  flush()

  // Wait until all that was written is on the disk itself, so that a power
  // cut does not lose it. Fails when that cannot be done. It takes time: call
  // it where the program must be certain, not after every write.
  sync()

  // Finish the writer. Further write/truncate reject.
  close()

  // Abandon the writer without deleting the partial file — resume later with
  // `openWrite(path, { append: true })`. Same as close() for durability.
  abort()
}

// How far a copy is.
class CopyProgress {
  // The name of the file it is at.
  name as String

  // How many bytes are copied.
  done as Num
}

// One saved version of a file: its number, when it was saved, and its size.
class FileVersion {
  // The version's number (Files.restoreVersionById takes it).
  vid as Num

  // When it was saved, in milliseconds since 1970.
  ts as Num

  // Its size in bytes.
  size as Num

  // The file's type then.
  type as String or Null

  // The id of the session whose work it is (null when unknown).
  session as String or Null

  // Why it was kept: "burst", "open", "close", "checkpoint", "rename",
  // "restore".
  reason as String or Null

  // Its name, when someone named it (named versions are kept for good).
  label as String or Null
}

// One saved version of a file, with the record as it was.
class FileVersionRecord {
  // The version's number (Files.restoreVersionById takes it).
  vid as Num

  // The id of the file it is a version of.
  recordId as String

  // When it was saved, in milliseconds since 1970.
  ts as Num

  // Its size in bytes.
  size as Num

  // The file's record as it was.
  snapshot as StoredRecord

  // The id of the session whose work it is (null when unknown).
  session as String or Null

  // Why it was kept: "burst", "open", "close", "checkpoint", "rename",
  // "restore".
  reason as String or Null

  // Its name, when someone named it (named versions are kept for good).
  label as String or Null
}

// One app's time with a file, from opening it to closing it.
class FileSessionInfo {
  // The session's id (a version's `session` names it).
  sid as String

  // The id of the file.
  recordId as String

  // The app (or script source) that had the file open.
  app as String

  // True when no window opened it: writes from a script, Filer, a neighbor.
  implicit as Bool

  // When it opened, in milliseconds since 1970.
  startedAt as Num

  // When it closed (null while it is still open).
  endedAt as Num or Null

  // How it ended: "close", "quiet" (an implicit session), or "crash" (its tab
  // went away).
  endReason as String or Null

  // When it last changed the file (null if it never did).
  lastWriteAt as Num or Null

  // How many times it changed the file.
  writes as Num

  // The version holding the file as it was when the session opened (null:
  // none).
  openVid as Num or Null

  // The version holding the file as it was when the session closed (null:
  // none yet).
  closeVid as Num or Null

  // Who took part: this user, and anyone who joined a shared session.
  participants as List(of SessionParticipant)
}

// A session a program opened on a file with `Files.beginSession`: its writes
// are grouped in the file's history until `end`.
class FileSession {
  // The session's id: pass it as a write's `session` option.
  id as String // read-only

  // The id of the file it is on.
  fileId as String // read-only

  // True until the session ends.
  open as Bool // read-only

  // Keeps the file as it is now as a version of this session, optionally
  // named.
  checkpoint() as FileVersion or Null

  // Keeps the file as it is now as a version of this session, optionally
  // named.
  checkpoint(opts as CheckpointOptions) as FileVersion or Null

  // Records more people taking part (someone joined a shared session).
  addParticipants(people as List(of SessionParticipant))

  // Ends the session: the file's state now is kept as its close. Ending twice
  // does nothing.
  end()
}

// A file's or folder's icon: a glyph, with an optional second glyph inside
// it.
class FileIcon {
  // The glyph ("px-folder").
  base as String

  // A glyph drawn inside base ("px-mail"), if any.
  inside as String or Null
}

// A stored file's record as a version saved it: its fields, id and name
// included.
class StoredRecord {
  // Its id: it survives renames and moves (Files.statById).
  id as String

  // Its folder's id.
  parentId as String or Null

  // Its name, with any extension.
  name as String

  // Its kind: "folder", "note", "image", "music", "movie", "file", "alias",
  // "app"…
  type as String

  // Its full path.
  path as String or Null

  // Its folder's path.
  parent as String or Null

  // When it last changed, in milliseconds since 1970.
  modifiedAt as Num

  // Whether it can be changed.
  writable as Bool or Null

  // Whether overwriting it keeps a version (false: no history).
  versioning as Bool or Null

  // Its icon, when it has its own (a folder an app made, a shortcut).
  icon as FileIcon or Null

  // An alias's target path.
  target as String or Null

  // A note's text, or an image inline as a data URL.
  body as String or Null

  // A seeded file's static asset URL.
  file as String or Null

  // Its media type ("image/png").
  mime as String or Null

  // Its size in bytes.
  size as Num or Null

  // Which of the files that had its place it is (see FileBase).
  generation as Num or Null

  // An app entry's kind ("app", "wallpaper", "saver"), or null for imported
  // files without an application kind.
  kind as String or Null

  // The name it arrived with (a dropped file).
  origName as String or Null

  // In the Trash: where it came from.
  originalPath as String or Null

  // Its position on the desktop, left.
  x as Num or Null

  // Its position on the desktop, top.
  y as Num or Null

  // Omitted from directory listings but still accessible by path.
  hidden as Bool or Null

  // The app that made it ("script" for a script's).
  creator as String or Null
}

// Someone who took part in a session.
class SessionParticipant {
  // Their screen name.
  name as String

  // Their public key, when known.
  pubkey as String or Null
}
