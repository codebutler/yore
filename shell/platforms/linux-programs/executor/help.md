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
- **Run with My Files** gives it your home folder, without what Yore keeps
  there for itself and without hidden files, whose names start with a dot, and
  the network. A folder that is left out is empty for it, and nothing can be
  saved there.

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
