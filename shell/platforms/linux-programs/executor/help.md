# Executor

Runs programs of the classic Mac OS, from the time of System 6 and 7. No Mac
and none of Apple's software is needed: Executor does itself what the system of
a Mac did. Each of a program's windows is a window of the desktop. Its menus
are in a menu bar at the top of the desktop while the program is in front.

The engine comes from the software repositories. If it is not installed yet,
Yore offers to install it the first time you start something.

## Programs

**Applications** lists what is on the Mac disk. A few came with Yore. To add
your own, choose **Add…**, or open the file in Filer:

| Files | What happens |
|---|---|
| `.sit`, `.hqx`, `.sea`, `.cpt`, `.zip` | Unpacked onto the Mac disk |
| `.bin` (MacBinary) | The same |
| `.img`, `.dsk`, `.hfv` | A disk in the Browser |

A program can also be started where it is. Mac files have a second part that
other computers do not know, the *resource fork*: here it is in a file beside
the first, `%Name` or `._Name`. **Copy the two together.** A program without
its second part does not run.

The **Browser** is the Mac's own way to look at its disks.

## What a program may do

A program that did not come with Yore is asked about before it first runs:

- **Run** gives it its own folder and nothing else: no other files, and no
  network.
- **Run with My Files** also gives it your Desktop, Documents, Downloads, Music,
  Pictures, Videos and Public folders, the clipboard and the Internet. They are in
  the folder **Home** on its disk. What it saves beside them stays with the
  program. A folder in them that your hidden settings are kept in is empty for
  it, and nothing can be saved there.

No Mac program can use a printer, a server or another computer on your local
network.

A program that lies among other things (in your home folder, on the desktop, in
Downloads, in `/tmp`, at the top of a USB drive) is copied to a folder of its own
first, with the libraries beside it, and sees nothing else that is there. If it
needs other files too, put it with them into a folder of their own.

Programs you start in the Browser have the Mac disk, and nothing else.
**Settings ▸ Security** lists your answers.

## Keys

| Key | On the Mac |
|---|---|
| `Alt` or `Super` | Command |
| Right `Alt` | Option |

Paste what you copied elsewhere with `Alt`+`V`, not from the Edit menu.

If a program draws to the whole screen, or its windows look wrong, choose
**Settings ▸ Window mode ▸ Single window**: the whole Mac is one window then.
