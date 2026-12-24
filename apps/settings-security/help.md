# Security

Manage script permissions, see and clear the history kept of files, choose whether Find looks inside files, export a browser profile for the native desktop, and choose imported folders again.

## Permissions

When a script first tries to control an app — launching it, quitting it, or sending it commands — you're asked to allow or deny it. (Read-only queries never prompt.)

- **Always** — scripts may control the app without asking again.
- **Never** — scripts are always denied for the app.
- **Ask** — forgets the saved choice; the next attempt prompts again.

**Programs Acting as You** lists what else you answered for good. On a computer of your own, other programs stand there too: those you gave the mouse and the keyboard with Always Allow (**Never** also ends one that uses them now), those that may or may not take pictures of the screen or use the camera, and those you answered with **Never Allow**, which may not ask you for anything. **Ask** lets such a program ask again.

## File History

Yore keeps older versions of files as they change: see **Version History** on a file, or **History** in the app that has it open. This page shows the space they take, and the files whose versions take most.

- Versions without a name make room for newer ones when they take too much. Versions you gave a name stay until you clear them, and are counted beside the limit.
- **Clear…** deletes every version of one file, the named ones too. **Clear All History…** does that for all files. The files stay as they are.
- **Files That Are Gone** are files another program deleted, or moved to where Yore does not find them. **Restore…** makes the file again of its newest version. Where Yore is sure that the file was deleted, its versions without a name go a month after it found that. They stay when the folder it was in is gone too, or when a file in that folder holds the same. A new file of the same name starts without versions: its history says that an earlier one has some, and **Take Over** makes them its own.
- Emptying the Trash, or deleting a file for good, deletes its versions with it.
- **Left Over from Deleted Folders** is only there when a browser that keeps your files in its database has some: an earlier Yore deleted folders without everything that was in them, and those files still take space. **Show…** lists them by name, with size and date. **Put in the Trash** makes a folder in the Trash with all of them, where you can open them and move what you want to keep. Scripts and apps from elsewhere cannot read them there; once you have moved a file to a folder of yours, they can. **Delete…** deletes them for good, after a question. Nothing happens to them unless you ask, and what Yore cannot be sure of is not in the list. **App files** are what an app kept for itself, like the disk of a deleted virtual machine or the data of Surf's web engine. Documents that an old Mac in Machines saved can be among them. Yore cannot tell which, so it shows only their number and size, and you can only delete them.

On a computer's own disk no versions are kept of very large files, of keys, password stores and the files where programs keep passwords, or of files on a disk that is encrypted or can be taken away, unless it is the one your home is on, or in a folder encrypted on its own. No new ones are made while the disk is almost full. A file renamed to a name that keys have, like `.key` or `.pem`, gets no new versions and keeps those it has.

## Words in Files

On a computer of your own, Find in Filer can look inside files. This panel says how many files it has read and how much space the list of their words takes. The list stays on this computer. Hidden folders and the Library are left out. Switch it off to delete the list. See Filer's help for what is read and what never is.

## Scripts and apps from elsewhere

The first time you run a script or a Wrench app that was not written on this computer — a neighbor's, a download, one from an archive or a disc — you're asked whether it may run, with its name and where it is. No button is chosen for you, and closing the question (Esc) means not now: nothing runs and nothing is remembered. The answer is kept for that exact program: moving or renaming it changes nothing, and a changed copy is asked about again. Saved answers are listed under **Programs Acting as You**; **Ask** forgets one. **Run** in Scribe and **Start** in Wrench are not asked about: you have the program in front of you. Nor is an app you made here with **Make App**.

## The network

A program that uses `Http` or `Socket`, joins a YoreNet room, opens Remote Desktop, or shows a picture, a film or a page from the web can send what it reads to another computer. For a script or app from elsewhere that imports one of the first four the question before its first run says "It can also use the network". Otherwise you're asked when it first tries, and one answer is good for all of it. Until you answer, nothing from the web is shown: a picture leaves its place empty.

The answer is a row of its own in the list. With **Never** the program goes on without the network: its calls fail with an error it can handle, and what it would show from the web stays empty. Only you can take a **Never** back, here. If you close the question with Esc, the program goes without the network until you run it again. What you wrote on this computer, what comes with Yore, and Yore's own files are not asked about. Chat rooms, shared documents, news and mail have questions of their own.

## Hidden files

On a computer of your own, the hidden files at the top of your home folder (those whose names begin with a dot, and on a Mac the Library folder) start programs when you log in, and hold the passwords and keys of other programs. A program that did not come with Yore is asked about once before it opens one, for reading as for changing, and the question names the file. The answer is good for all of them and is a row of its own in the list; no other yes covers it. A file you pick yourself in an Open or Save dialog is not asked about, and a program may see that the files are there.

Yore's own settings, your key, your answers here and the kept versions of your files are open to no program at all, and there is no question about them.

## Windows and Mac programs

A Windows program in Berrrywine or a classic Mac one in Executor that did not come with Yore is asked about before it first runs, and so is a Mac disk image. **Run** gives it one folder and nothing else: no other files, no network, and the clipboard only as you paste into it or copy in it. **Run with My Files** gives it your home folder without its Library and hidden files, the clipboard and the network, chat as you included. The answer is kept for that program together with the programs and libraries beside it; if one of them changes, you're asked again. These answers are in the same list.

On Linux, Windows programs run in the system's Wine. There **Run** gives one no sound either, and one that runs with your files can do whatever you can: Wine is no wall. Everything you open in Yore is asked about, wherever it came from. A terminal does not ask: a program you start there by its name, or with `wine`, runs with all your files.

## Hidden files

On a computer of your own, the hidden files at the top of your home folder (those whose names begin with a dot, and on a Mac the Library folder) start programs when you log in, and hold the passwords and keys of other programs. A program that did not come with Yore is asked about once before it opens one, for reading as for changing, and the question names the file. The answer is good for all of them and is a row of its own in the list; no other yes covers it. A file you pick yourself in an Open or Save dialog is not asked about, and a program may see that the files are there.

Yore's own settings, your key and your answers here are open to no program at all, and there is no question about them.

The records that hold the keys of your synced folders are closed in the same way, in a browser too, to every program that did not come with Yore. Sync asks you before it gives a program such a key. In a browser no other app opens these records either once such a program has run, until Yore is reloaded.

## Profile Transfer

On Linux, **Choose a Profile…** opens an archive that Yore exported in a web browser and brings what is in it to this computer. It is read through first, so a damaged or incomplete one brings nothing. Then you choose:

- **Documents** go into your own folders: Documents, Pictures, Music and so on, with their dates and older versions. Nothing of yours is replaced: another file of the same name keeps it, and the one that comes gets a number. Whatever may be a program or a script (apps you installed, Buzz’s scripts, droplets, the pages of your site, the emulators’ software) and hidden files go into a folder _Yore Profile_ in your documents, under _Set Aside_. Nothing there starts by itself; open or move only what you know.
- **What apps keep**: their files, and how they look. Where an app or a setting is something else on this computer, this computer’s stays, unless you choose the profile’s. The app’s other files go into the _Yore Profile_ folder; a setting that is replaced is not kept. A setting that says what an app loads or runs is not brought, nor one of the lock, the network, sharing or permissions. Quit the apps first.
- **Letters, contacts, calendars, chats, posts and buddies** speak for other people, so they come only when the profile is signed by you. If its user is not who you are here, enter the passphrase it was exported with and choose to **be its user on this computer**. Without that the files are set aside, and you are asked about the buddies by name. If the profile is an old one that nobody signed and a new export cannot be made, choose **Also bring its letters, contacts, chats, calendars and posts** (the feeds it follows are among them) once you opened it with its passphrase as its user: nothing proves that it is unchanged since it was made.
- **Who you are** changes only when you say so, and once Yore was restarted. Who you were is kept, and **Be Again…** makes you that one again.

It then says what was brought, and what was not: packages and the disks of Linux and Mac systems are installed again, synced folders are joined again in Settings ▸ Sync, and what was in the Trash stays behind. An archive that is brought twice brings nothing the second time.

One person on two computers at once: mail and messages go to the one that came online last, and only one of them shows its shared folders to neighbors. To have your files on several, use Settings ▸ Sync.

To bring the archive to a Mac, run `bun scripts/native/compose-profile-transfer.ts <archive> <new profile folder>`; add `--defer-host-mounts` before the archive when it names folders of the old computer.

In a web browser, **Export Profile Archive…** writes one verified `.yoreprofile` archive containing preferences, service databases, `/Home` files and version history (whether backed by OPFS or IndexedDB), encrypted identity keys, Linux disk journals, local media uploads, and the NDK cache.

Choose a unique passphrase of 16 to 1024 characters to encrypt your identity keys inside the archive. Keep other apps idle while exporting — if any store changes mid-export, the export cancels cleanly rather than writing an inconsistent snapshot.

The whole archive is signed with your identity, so that an import can tell that nothing in it was changed. An archive that was changed is refused. One from an older Yore has no signature, so nothing proves that it is yours: a new export brings more.

A browser’s right to a folder of the computer cannot be carried to another computer. On the native desktop, those folders appear under **Imported Folders**. Choose the matching folder on this computer, or dismiss it.
