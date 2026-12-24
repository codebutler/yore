# Security

Manage script permissions, export a browser profile for the native desktop, and reauthorize imported host folder grants.

## Permissions

When a script first tries to control an app — launching it, quitting it, or sending it commands — you're asked to allow or deny it. (Read-only queries never prompt.)

- **Always** — scripts may control the app without asking again.
- **Never** — scripts are always denied for the app.
- **Ask** — forgets the saved choice; the next attempt prompts again.

## Scripts and apps from elsewhere

The first time you run a script or a Wrench app that was not written on this computer — a neighbor's, a download, one from an archive or a disc — you're asked whether it may run, with its name and where it is. No button is chosen for you, and closing the question (Esc) means not now: nothing runs and nothing is remembered. The answer is kept for that exact program: moving or renaming it changes nothing, and a changed copy is asked about again. Saved answers are listed under **Programs Acting as You**; **Ask** forgets one. **Run** in Scribe and **Start** in Wrench are not asked about: you have the program in front of you. Nor is an app you made here with **Make App**.

## The network

A program that uses `Http` or `Socket`, joins a YoreNet room, opens Remote Desktop, or shows a picture, a film or a page from the web can send what it reads to another computer. For a script or app from elsewhere that imports one of the first four the question before its first run says "It can also use the network". Otherwise you're asked when it first tries, and one answer is good for all of it. Until you answer, nothing from the web is shown: a picture leaves its place empty.

The answer is a row of its own in the list. With **Never** the program goes on without the network: its calls fail with an error it can handle, and what it would show from the web stays empty. Only you can take a **Never** back, here. If you close the question with Esc, the program goes without the network until you run it again. What you wrote on this computer, what comes with Yore, and Yore's own files are not asked about. Chat rooms, shared documents, news and mail have questions of their own.

## Windows and Mac programs

A Windows program in Berrrywine or a classic Mac one in Executor that did not come with Yore is asked about before it first runs, and so is a Mac disk image. **Run** gives it one folder and nothing else: no other files, no network, and the clipboard only as you paste into it or copy in it. **Run with My Files** gives it your home folder without its Library and hidden files, the clipboard and the network, chat as you included. The answer is kept for that program together with the programs and libraries beside it; if one of them changes, you're asked again. These answers are in the same list.

## Hidden files

On a computer of your own, the hidden files at the top of your home folder (those whose names begin with a dot, and on a Mac the Library folder) start programs when you log in, and hold the passwords and keys of other programs. A program that did not come with Yore is asked about once before it opens one, for reading as for changing, and the question names the file. The answer is good for all of them and is a row of its own in the list; no other yes covers it. A file you pick yourself in an Open or Save dialog is not asked about, and a program may see that the files are there.

Yore's own settings, your key and your answers here are open to no program at all, and there is no question about them.

The records that hold the keys of your synced folders are closed in the same way, in a browser too, to every program that did not come with Yore. Sync asks you before it gives a program such a key. In a browser no other app opens these records either once such a program has run, until Yore is reloaded.

## Profile Transfer

In a web browser, **Export Profile Archive…** writes one verified `.yoreprofile` archive containing preferences, service databases, `/Home` files and version history (whether backed by OPFS or IndexedDB), encrypted identity keys, Linux disk journals, local media uploads, and the NDK cache.

Choose a unique passphrase of 16 to 1024 characters to encrypt your identity keys inside the archive. Keep other apps idle while exporting — if any store changes mid-export, the export cancels cleanly rather than writing an inconsistent snapshot.

The whole archive is signed with your identity, so that an import can tell that nothing in it was changed. An archive that was changed is refused. One from an older Yore has no signature, so nothing proves that it is yours: a new export brings more.

On the native desktop, imported browser folder grants (`yore-host-mounts`) appear under **Imported Folder Grants**. Choose the matching local folder to reauthorize and mount it, or dismiss it.
