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

A program that uses `Http` or `Socket` can send what it reads to another computer. For a script or app from elsewhere the question before its first run says "It can also use the network", and the answer is good for both. If a program gets there in another way, you're asked when it first tries. The answer is a row of its own in the list: with **Never** the program goes on, and its call fails with an error it can handle; only you can take a **Never** back, here. What you wrote on this computer, what comes with Yore, and Yore's own files are not asked about.

This answer is only about `Http` and `Socket`. A program that shows a picture, a film or a page from the web still loads it from its address, and one that joins a YoreNet room still talks to whoever is in it, also after **Never**, so for a program you do not trust choose **Never** at the question before its first run.

## Windows and Mac programs

A Windows program in Berrrywine or a classic Mac one in Executor that did not come with Yore is asked about before it first runs, and so is a Mac disk image. **Run** gives it one folder and nothing else: no other files, no network, and the clipboard only as you paste into it or copy in it. **Run with My Files** gives it your home folder without its Library and hidden files, the clipboard and the network, chat as you included. The answer is kept for that program together with the programs and libraries beside it; if one of them changes, you're asked again. These answers are in the same list.

## Profile Transfer

In a web browser, **Export Profile Archive…** writes one verified `.yoreprofile` archive containing preferences, service databases, `/Home` files and version history (whether backed by OPFS or IndexedDB), encrypted identity keys, Linux disk journals, local media uploads, and the NDK cache.

Choose a unique passphrase of 16 to 1024 characters to encrypt your identity keys inside the archive. Keep other apps idle while exporting — if any store changes mid-export, the export cancels cleanly rather than writing an inconsistent snapshot.

The whole archive is signed with your identity, so that an import can tell that nothing in it was changed. An archive that was changed is refused. One from an older Yore has no signature, so nothing proves that it is yours: a new export brings more.

On the native desktop, imported browser folder grants (`yore-host-mounts`) appear under **Imported Folder Grants**. Choose the matching local folder to reauthorize and mount it, or dismiss it.
