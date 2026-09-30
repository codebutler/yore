// import "system/sync" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record SyncOptions {
  localRoot as String or Null
}

// Folder sync: folders this desktop keeps in step with other desktops over
// YoreNet.
class Sync {
  // The folders this desktop syncs.
  static shares() as List(of SyncShare)

  // Starts syncing a folder called `name`; share its `invite` with the
  // desktops you want in.
  static createShare(name as String) as SyncShare

  // Starts syncing a folder called `name`; share its `invite` with the
  // desktops you want in.
  static createShare(name as String, options as SyncOptions) as SyncShare

  // Joins the share `invite` opens (a `sync:join?…` link); joining one this
  // desktop is already in answers that one.
  static joinShare(invite as String) as SyncShare

  // Joins the share `invite` opens (a `sync:join?…` link); joining one this
  // desktop is already in answers that one.
  static joinShare(invite as String, options as SyncOptions) as SyncShare

  // The invite that joins the share `id`: whoever holds it can join and read
  // the folder.
  static invite(id as String) as String

  // Stops syncing the share `id` here (the folder's files stay).
  static leaveShare(id as String)

  // Pauses or resumes syncing the share `id` on this desktop.
  static setSharePaused(id as String, paused as Bool)

  // Whether `path` is syncing now: "idle", "syncing-up" or "syncing-down".
  static pathState(path as String) as String
}

// A folder this desktop syncs.
class SyncShare {
  // Its id (what `invite`, `leaveShare` and `setSharePaused` take).
  id as String

  // Its name.
  name as String

  // The folder kept in step.
  localRoot as String

  // Whether syncing is paused here.
  paused as Bool

  // When it last synced, in milliseconds since 1970, or null.
  lastSyncAt as Num or Null

  // Whether this desktop started it.
  isOwner as Bool
}
