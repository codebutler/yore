# Berrrywine

Runs Windows programs, each in windows of its own among your others.

Wine, which runs them, comes from this system's software repositories. If it is
not installed yet, Yore offers to install it the first time you start
something. The first program then takes a minute or two longer: Wine prepares
the drive `C:` that all of them share.

## Running a program

- **Double-click** an `.exe`, `.msi` or `.scr` file in Filer, or choose
  **Open Windows Program…** here.
- **Pick one from the catalog**: classic games, accessories and screen savers.
  The first run downloads it.
- A `.hlp` file, Windows' old help, opens in its viewer.
- A program for DOS goes to DOSBox.

Every program has a drive `C:` and a registry of its own. What it saves or
installs there stays, and no other program sees it.

## What a program may do

A program of your own is asked about before it first runs.

- **Run** lets it see the folder it is in and nothing else of yours. If it lies
  among other things, in Downloads or on the Desktop, it sees only itself and
  the libraries beside it. It has no network and no sound. To paste into it,
  press `Ctrl+V` or `Shift+Insert`: the Paste of its own menus gives only what
  was copied in it.
- **Run with My Files** starts it as any other program of this computer: it can
  do whatever you can, with all your files, the network, the screen and the
  microphone. Choose this only for a program you trust.

The answer is remembered, also for the programs and libraries beside it.
**Settings ▸ Security** changes it. A program that was updated is asked about
again, and keeps its drive `C:`.

The programs of the catalog are not asked about as long as they are as they
came. A terminal never asks: `wine program.exe` there, or the name of the file
where Wine is known to the system, runs the program with all your files and a
drive `C:` that Berrrywine does not know.

A program that takes nearly all memory, or starts programs without end, is
closed, and Yore tells you.

## Installed programs

What an installer puts in its Start menu appears in Yore's Start menu, and
here under **My Programs**. Right-click one for:

| | |
|---|---|
| **Uninstall Programs…** | Wine's list of what is installed on that drive `C:` |
| **Wine Settings…** | The Windows version it is told, its libraries, its screen |
| **X11 Windows** | For an old game whose window stays black or in the wrong place. Only for a program that runs with your files |
| **Stop** | Ends everything that runs from that drive `C:` |
| **Remove** | Moves the drive `C:` with all that is on it to the Trash |

## What does not run

Drivers, and games whose copy protection or anti-cheat needs one, do not run.

On an ARM computer Wine has nothing that runs programs for Windows 3.1. They
open in Yore's own engine instead, which asks its own question and keeps their
files in the folder they lie in; *Wine Settings*, *Stop* and *My Programs* do
not know them.
