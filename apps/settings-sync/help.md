# Sync

Keep a folder identical across peers on **YoreNet** — Dropbox-style, no central server required.

## How it works

1. Click **New synced folder…** and give it a name, or **Sync existing folder…** to choose one you have.
2. Copy the invite link (read-write or read-only) and send it to a friend — or click **Sync here** under **Your other devices** when signed into the same Yore/Nostr account on another desktop.
3. Whoever opens the link is asked first: the question names the folder and where it will be, and says that its members can change the files in it. Nothing is joined until they press **Join**.
4. While peers overlap online, changes copy automatically. When a file was changed on two computers at once, both versions stay: one keeps the name, the other becomes `Letter (from Laptop).txt`.

## What Sync does not do by itself

- **It does not take a missing folder for a deletion.** When the folder is empty, not there, or on a drive that is not plugged in, or when half of its files (and at least 20) are gone at once, Sync stops and tells nobody. The Sync icon says so; its window asks whether to get the files back or to delete them on the other computers too.
- **It does not take many deletions of an older Yore unasked.** A Yore that does not ask on its own side is asked about here: when it deletes that many files, at once or bit by bit within an hour, the rest stays until you say so.
- **It does not delete for good.** What was deleted on another computer goes into the Trash here, and a file that was changed here stays.
- **It does not skip a file in silence.** Files that cannot be read, and files over 64 MB, are named in the Sync Status window.

## Features

- **A folder of its own:** Every share keeps its files in a folder no other share uses. A share joined by a link gets a new one, and Sync asks before it joins. That holds for a share you left, too: joining it again downloads its files into another folder and leaves the old one as it was.
- **Hidden folders:** A folder like `.config` can hold passwords and keys, so Sync asks before it syncs one.
- **Read-only invites:** Click **Copy read-only** to share a folder that recipients can mirror without pushing edits back.
- **`.syncignore`:** Place a `.syncignore` file in any synced folder root using `.gitignore`-style patterns (`*.tmp`, `build/`, `!important.tmp`) to exclude paths from syncing. The list is synced like any file. When another computer's list takes the place of yours and would let more out, what yours kept back stays on this computer until you choose **Sync It Too** in the Sync Status window.
- **Your other devices:** Desktops signed into the same Yore/Nostr account discover each other automatically over a private key-derived room and can join each other's synced folders in one click.
- **Verified computers:** Files and changes go only to a computer that has proven whose it is. One that has not is listed as **Unverified**, or as **Needs a newer Yore** when it runs an older Yore and has to update or reload.
- **Synced badges & tray:** Idle synced files wear a quiet checkmark corner overlay in Filer; the Sync tray icon reports up-to-date status, live transfers, and conflicts.
- **Blossom offline relay (opt-in):** Toggle **Relay: On** on a share to encrypt file blobs and manifests with the share secret and relay them through configured Blossom / Nostr servers when peers do not overlap online.

## Sharing vs Sync

**File Sharing** (Settings → YoreNet → File Sharing) is the live `/Neighbors` browse and Drop Box inbox.
**Sync** is a private local replica kept in step with peers who hold the invite.
