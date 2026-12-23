# Security

Manage script permissions, see and clear the history kept of files, export a browser profile for the native desktop, and reauthorize imported host folder grants.

## Permissions

When a script first tries to control an app — launching it, quitting it, or sending it commands — you're asked to allow or deny it. (Read-only queries never prompt.)

- **Always** — scripts may control the app without asking again.
- **Never** — scripts are always denied for the app.
- **Ask** — forgets the saved choice; the next attempt prompts again.

## File History

Yore keeps older versions of files as they change: see **Version History** on a file, or **History** in the app that has it open. This page shows the space they take, and the files whose versions take most.

- Versions without a name make room for newer ones when they take too much. Versions you gave a name stay until you clear them, and are counted beside the limit.
- **Clear…** deletes every version of one file, the named ones too. **Clear All History…** does that for all files. The files stay as they are.
- **Files That Are Gone** are files another program deleted, or moved to where Yore does not find them. **Restore…** makes the file again of its newest version. Where Yore is sure that the file was deleted, its versions without a name go a month after it found that. They stay when the folder it was in is gone too, or when a file in that folder holds the same. A new file of the same name starts without versions: its history says that an earlier one has some, and **Take Over** makes them its own.
- Emptying the Trash, or deleting a file for good, deletes its versions with it.

On a computer's own disk no versions are kept of very large files, of keys, password stores and the files where programs keep passwords, or of files on a disk that is encrypted or can be taken away, unless it is the one your home is on, or in a folder encrypted on its own. No new ones are made while the disk is almost full. A file renamed to a name that keys have, like `.key` or `.pem`, gets no new versions and keeps those it has.

## Profile Transfer

In a web browser, **Export Profile Archive…** writes one verified `.yoreprofile` archive containing preferences, service databases, `/Home` files and version history (whether backed by OPFS or IndexedDB), encrypted identity keys, Linux disk journals, local media uploads, and the NDK cache.

Choose a unique passphrase of 16 to 1024 characters to encrypt your identity keys inside the archive. Keep other apps idle while exporting — if any store changes mid-export, the export cancels cleanly rather than writing an inconsistent snapshot.

On the native desktop, imported browser folder grants (`yore-host-mounts`) appear under **Imported Folder Grants**. Choose the matching local folder to reauthorize and mount it, or dismiss it.
