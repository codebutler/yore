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

## Scripts and apps from elsewhere

The first time you run a script or a Wrench app that was not written on this computer — a neighbor's, a download, one from an archive or a disc — you're asked whether it may run, with its name and where it is. No button is chosen for you, and closing the question (Esc) means not now: nothing runs and nothing is remembered. The answer is kept for that exact program: moving or renaming it changes nothing, and a changed copy is asked about again. Saved answers are listed under **Programs Acting as You**; **Ask** forgets one. **Run** in Scribe and **Start** in Wrench are not asked about: you have the program in front of you. Nor is an app you made here with **Make App**.

## Profile Transfer

On Linux, **Choose a Profile…** opens an archive that Yore exported in a web browser and brings what is in it to this computer. It is read through first, so a damaged or incomplete one brings nothing. Then you choose:

- **Documents** go into your own folders: Documents, Pictures, Music and so on, with their dates and older versions. Nothing of yours is replaced: another file of the same name keeps it, and the one that comes gets a number. Whatever may be a program or a script (apps you installed, Buzz’s scripts, droplets, the pages of your site, the emulators’ software) and hidden files go into a folder _Yore Profile_ in your documents, under _Set Aside_. Nothing there starts by itself; open or move only what you know.
- **What apps keep**: their files, and how they look. Where an app or a setting is something else on this computer, this computer’s stays, unless you choose the profile’s. The app’s other files go into the _Yore Profile_ folder; a setting that is replaced is not kept. A setting that says what an app loads or runs is not brought, nor one of the lock, the network, sharing or permissions. Quit the apps first.
- **Letters, contacts, calendars, chats, posts and buddies** speak for other people, so they come only when the profile is signed by you. If its user is not who you are here, enter the passphrase it was exported with and choose to **be its user on this computer**. Without that the files are set aside, and you are asked about the buddies by name. If the profile is an old one that nobody signed and a new export cannot be made, choose **Also bring its letters, contacts and chats** once you opened it with its passphrase as its user: nothing proves that it is unchanged since it was made.
- **Who you are** changes only when you say so, and once Yore was restarted. Who you were is kept, and **Be Again…** makes you that one again.

It then says what was brought, and what was not: packages and the disks of Linux and Mac systems are installed again, synced folders are joined again in Settings ▸ Sync, and what was in the Trash stays behind. An archive that is brought twice brings nothing the second time.

One person on two computers at once: mail and messages go to the one that came online last, and only one of them shows its shared folders to neighbors. To have your files on several, use Settings ▸ Sync.

In a web browser, **Export Profile Archive…** writes one verified `.yoreprofile` archive containing preferences, service databases, `/Home` files and version history (whether backed by OPFS or IndexedDB), encrypted identity keys, Linux disk journals, local media uploads, and the NDK cache.

Choose a unique passphrase of 16 to 1024 characters to encrypt your identity keys inside the archive. Keep other apps idle while exporting — if any store changes mid-export, the export cancels cleanly rather than writing an inconsistent snapshot.

The whole archive is signed with your identity, so that an import can tell that nothing in it was changed. An archive that was changed is refused. One from an older Yore has no signature, so nothing proves that it is yours: a new export brings more.

On the native desktop, imported browser folder grants (`yore-host-mounts`) appear under **Imported Folder Grants**. Choose the matching local folder to reauthorize and mount it, or dismiss it.
