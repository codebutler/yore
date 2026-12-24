// import "system/sync" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record SyncInviteOptions {
  readOnly as Bool or Null
}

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
  // the folder. Pass `{ readOnly: true }` to mint a read-only invite link.
  static invite(id as String) as String

  // The invite that joins the share `id`: whoever holds it can join and read
  // the folder. Pass `{ readOnly: true }` to mint a read-only invite link.
  static invite(id as String, options as SyncInviteOptions) as String

  // Stops syncing the share `id` here (the folder's files stay).
  static leaveShare(id as String)

  // Pauses or resumes syncing the share `id` on this desktop.
  static setSharePaused(id as String, paused as Bool)

  // Says to the share `id` what the user answered to its `question`: the ids
  // of the two.
  static answer(id as String, question as String, choice as String)

  // Goes on with the share `id` in `folder`, where its folder was moved to.
  static moveShare(id as String, folder as String)

  // Enables or disables encrypted Blossom offline blob relay for the share
  // `id`.
  static setShareOfflineRelay(id as String, enabled as Bool)

  // Other online desktops discovered under the same Yore/Nostr account.
  static devices() as List(of SyncDevice)

  // Joins a folder offered by another desktop under the same Yore/Nostr
  // account without pasting an invite link.
  static joinFromDevice(deviceId as String, roomId as String) as SyncShare

  // Joins a folder offered by another desktop under the same Yore/Nostr
  // account without pasting an invite link.
  static joinFromDevice(deviceId as String, roomId as String, options as SyncOptions) as SyncShare

  // Whether `path` is syncing or synced: "idle", "synced", "syncing-up" or
  // "syncing-down".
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

  // Whether this desktop is on YoreNet; while it is not, the share waits, and
  // goes on by itself.
  online as Bool

  // When it last synced, in milliseconds since 1970, or null.
  lastSyncAt as Num or Null

  // Whether this desktop started it.
  isOwner as Bool

  // Access role on this desktop: `"read-write"` or `"read-only"`.
  role as String

  // Whether encrypted Blossom offline blob relay is enabled for this share.
  offlineRelay as Bool

  // What it waits for, or null while it goes on by itself.
  question as SyncQuestion or Null

  // What is not in step, and why, a sentence each.
  problems as List(of String)
}

// Another desktop discovered under the same Yore/Nostr account.
class SyncDevice {
  // The remote device's stable identifier.
  deviceId as String

  // The remote device's computer name.
  hostname as String

  // Whether the device is currently online.
  online as Bool

  // Folders synced on that device.
  shares as List(of SyncDeviceShare)

  // Why nothing can be synced from it yet: it needs a newer Yore, or did not
  // prove that it is yours.
  unproven as String or Null
}

// What a share waits for the user to say before it goes on.
class SyncQuestion {
  // Which question it is: an answer is one to this and no other.
  id as String

  // What happened, and what did not happen because of it.
  text as String

  // What can be said to it, the harmless answer first.
  answers as List(of SyncAnswer)

  // Whether the folder is not where it was: `moveShare` says where it is.
  folderMissing as Bool
}

// A folder offered by another desktop signed into the same Yore/Nostr
// account.
class SyncDeviceShare {
  // The share's room id (what `joinFromDevice` takes).
  roomId as String

  // The folder's name on that device.
  name as String

  // Role offered by that device (`"read-write"` or `"read-only"`).
  role as String

  // Whether this desktop is already syncing that folder.
  joined as Bool
}

// One thing the user can say to a `SyncQuestion`.
class SyncAnswer {
  // What `answer` takes.
  id as String

  // What a button for it says.
  label as String
}
