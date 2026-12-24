# Filer

Filer browses every file Yore can reach: your Home folder, the apps, the
system, mounted volumes, and the computers around you under **Neighbors**.

A file whose name starts with a dot is one a program keeps for itself. Filer
leaves those out; choose **Show Hidden Files** (⇧⌘. or Ctrl+Shift+.) from the
title's palette to see them.

To give a file another name, select it and press **F2**, or right-click it and
choose **Rename**. With no file selected, F2 opens Run.

## Find

**Find** (the magnifier in the toolbar) looks for a name in the folder that is
open, and in every folder in it.

On a computer of your own it can **look inside files, too**: tick the box, and it
finds texts, documents and PDFs in your own folder by the words in them. The first
time, Yore reads them all, which takes a while. It waits while the computer runs
on its battery or is busy, and Find says how many files are still to read. All the
words you type must be in a file; the beginning of a word is enough.

Hidden folders, the Library, very large files and files that keep keys and
passwords are never read. The list of words stays on this computer. **Settings ▸
Security ▸ File History** switches it off, which deletes the list.

## File servers, phones and cameras

On a computer of your own, **Connect to File Server…** (in the title's palette)
makes a folder of another computer one of yours, for every program. It lists the
servers it finds on the network, or takes an address:

| Address                        | What it is                                  |
| ------------------------------ | ------------------------------------------- |
| `nas`, `smb://nas/photos`      | Windows, a NAS, or Samba                    |
| `sftp://ada@nas/home/ada`      | Any computer you can reach with SSH         |
| `https://cloud.example/files`  | A web folder (WebDAV), such as Nextcloud    |

The first time you are on a server over SSH, Yore shows its key: compare it with
what the person who looks after the server says. Yore sends no password to a web
folder whose address begins with `http`, because others could read it on the way.
A password is kept only if you tick **Keep the password in Secrets**.

If Yore says that the key of a server you know has changed, somebody may have
put another computer in its place, or the server was set up again. Ask whoever
looks after it. When the change is right, take the old key away in Terminal, and
connect again:

```sh
ssh-keygen -R the-servers-address
```

A server on a port of its own is `"[the-servers-address]:2222"` there, with its
port.

A phone or a camera on a USB cable stands in Places while it is plugged in. Unlock
a phone first; an Android phone also asks what the cable is for: choose **File
transfer**. You can copy files off it and on to it. What was on it already is not
changed or deleted from here.

If a server or a phone does not take a file you saved there, Yore keeps the file
in your Downloads and says so.

## Neighbors

**Neighbors** lists the computers you can reach: YoreNet peers, and file
servers that ask you to sign in. They all work the same way. You connect to
a computer, it shows the folders it shares as **volumes**, and you mount the
ones you open. A computer is not contacted until you open it.

Your own computer is listed too while file sharing is on. It is always
connected and its shared folders are always there; nothing on it needs to be
mounted or ejected.

### Connecting

Opening a computer (double-click, **Enter**, choosing it in the sidebar, or
clicking it in column view) connects to it. A YoreNet peer asks for no
sign-in, so opening it is all it takes. Looking at the Neighbors folder or the
sidebar never opens a connection by itself. While a computer is not connected,
its folder says so and offers the one thing to do next:

| You see                          | What it means                                  |
| -------------------------------- | ---------------------------------------------- |
| Connecting to …                  | Filer is reaching it now                       |
| … is not connected (Connect)     | It is there; open it or press Connect          |
| … needs you to sign in (Sign In…) | It asked for a name and password               |
| … could not be reached (Try Again) | It did not answer; the reason is shown below |
| … is not sharing anything        | Connected, but it offers no volumes            |
| …: Needs a newer Yore            | Its Yore cannot prove yet whose computer it is |
| …: Unverified                    | It did not prove whose computer it is          |

A YoreNet peer proves whose computer it is before Filer opens it, so that a
name in this list is not enough to pass for a friend's computer. One that has
not is listed with the start of its key behind its name, and nothing is sent to
it. If it **needs a newer Yore**, update it there, or reload Yore if it runs in a
browser, and press **Try Again** here. If it stays **Unverified**, ask the person
whose computer it is meant to be before you trust it.

### Signing in

When a computer asks, a sheet opens on the window you were working in.
Choose **Guest** or **Registered User** (only the ways that computer offers
are shown), enter your name and password, and press **Connect**. If the
password is refused, the sheet says so and keeps your name. A computer that
lets guests in is tried as a guest first, quietly; you are asked to sign in
only when a guest would see nothing there.

Passwords are kept only while you stay connected, never saved, and are
forgotten when you disconnect. To sign in as someone else, right-click the
computer and choose **Sign In As…**.

### Volumes

A connected computer lists its **volumes** (a YoreNet peer's are its shared
folders). A volume you can open is **mounted**; one that is not is drawn
dimmed, and opening it mounts it (asking for its own password if it has one).
A volume with a lock can be read but not changed. On a YoreNet peer you can
add new files directly inside a shared folder; the peer keeps what it has.

Pictures, movies, PDFs and notes on a YoreNet peer show a small picture of
their content, as your own files do. The peer makes it and sends only that:
Yore never downloads a whole file to draw its icon. A peer with an older Yore,
and the other kinds of computers, send none, and their files keep their plain
icons. Your computer does the same for the files you share, and only for
those.

A mounted volume also appears in the sidebar beside your other volumes.
That row is a shortcut to the same place under Neighbors, not a copy.

Following a `yfp://` link, or opening an alias, a desktop icon or a startup
item that points into Neighbors, connects and mounts what it needs on its
own. Recent documents on a share are listed only while it is mounted, like
those on a disc. If the computer cannot be reached, Filer opens its folder instead, which
says why. A program that reads Neighbors without you asking (a script, a
guest computer, the Terminal's `ls`) sees an unmounted volume as empty and
never contacts the computer.

Mounts last for the session: after you reload, nothing is mounted until you
open it again.

### Ejecting and disconnecting

- **Eject** a volume from its right-click menu, in the folder or in the
  sidebar. Ejecting the last mounted volume of a computer disconnects it.
- **Disconnect** a computer from its right-click menu to eject all of its
  volumes at once.
- If a computer closes the connection itself, its volumes disappear from
  the sidebar and a notice tells you which ones.

In a Terminal, `mount /Neighbors/<computer>/<volume>` mounts a volume
(connecting first when the computer needs no sign-in), `mount` alone lists
what is mounted, and `umount` ejects it. The Terminal never shows a sign-in
sheet; sign in from Filer first.

Calendar keeps the shares of your subscriptions mounted while it runs (they
show in the sidebar), and lets go when it quits. Ejecting one stops its
updates until you open Calendar or choose **Refresh** again.

## Sharing files with a classic Mac

A Mac running in Machines (System 7.5 on Basilisk II) and this desktop share
files over AppleTalk on the Yore LAN, both ways.

### The Mac in Neighbors

While a Mac is running, it appears in **Neighbors** by its Macintosh Name,
with a classic Mac icon. Open it to connect: as a guest when the Mac lets
guests in, otherwise the sign-in sheet asks for a name and password (choose
**Sign In As…** from its right-click menu to sign in as someone else). Its
shared folders and disks are its volumes; open one to mount it. A Mac that
sends passwords unencrypted says so on the sheet.

Turn File Sharing on in the Mac first:

1. **Apple menu ▸ Control Panels ▸ Sharing Setup**: fill in the owner name,
   password and Macintosh Name, then click **Start** under File Sharing.
2. **Control Panels ▸ Users & Groups**: open **<Guest>** and turn on
   **Allow guests to connect**, or make a user with a password.
3. Select a folder or disk and choose **File ▸ Sharing…**, then turn on
   **Share this item and its contents** and choose who may see and change it.

A Mac with File Sharing off is still listed; its folder says so and repeats
these steps.

What comes across: names (a "/" in a Mac name shows as ":"), sizes, dates
(corrected for the Mac's clock), the Mac's file type and creator, and the
resource fork. Copying a Mac application out of a share and back keeps it
working. Files you put on the Mac get a type and creator from their
extension (a `.txt` opens in SimpleText). Folders you can see but not change
on the Mac are read-only here too. Line endings and text encodings are not
converted, except that plain text written from Yore uses the Mac's own
character set when it can. A file you replace is rewritten in place: if the
Mac goes away in the middle, it is left part-written. A file is at most
2 GB.

A file opened from a Mac in Text, Viewer or Quick Look reads straight from
the Mac, and saving in Text writes back to the Mac in place.

A link of the form `afp://Quadra%20650/Apple%20Extras/Read%20Me` opens that
file's folder in Filer, connecting and mounting first.

When a Mac shuts down or turns File Sharing off, you get a notice with its
warning, its volumes leave the sidebar, and it goes back to being
available, or disappears once its machine is off.

### This desktop in the Mac's Chooser

With **Settings ▸ YoreNet ▸ Sharing** File Sharing on, the Mac sees this
computer in **Chooser ▸ AppleShare** and mounts its shared folders as a
guest. See Settings ▸ YoreNet's help for what a Mac may do there.
