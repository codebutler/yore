# Executor

Runs classic **68k Mac OS programs** — with no Apple ROM and no Apple system
software. Executor reimplements the classic Mac Toolbox, QuickDraw, and the
HFS file APIs natively (the same way Wine reimplements Win32), and interprets
the program's 68k code. This is [Executor 2000](https://github.com/autc04/executor),
Wolfgang Thaller's modernized fork of ARDI's 1990s commercial product,
compiled to WebAssembly.

## Using it

Launching Executor boots straight to its desktop — the menu bar and the
**Browser**, Executor's built-in Finder replacement. The `vol:` disk is the
app's own filesystem.

**Running your own programs:** drop classic Mac files into the **/Home/Mac**
folder (created on first launch). They appear inside Executor under
`vol:/mac` — and it's a **live two-way mirror**: files the Mac saves under
`vol:/mac` show up in /Home/Mac (with version history), and files you add or
change in Filer appear inside the running Mac. Mac programs usually need
their resource fork: Executor understands **AppleDouble** siblings — a file
named `%MyApp` next to `MyApp` is treated as MyApp's resource fork — plus
BasiliskII-style `.rsrc`/`.finf` folders, so archives unpacked by those
emulators exchange files cleanly.

Preferences and anything saved into the System Folder persist across
launches (stored in your browser). Files written elsewhere on `vol:`
(outside `vol:/mac`) are session-only.

## What runs (and what doesn't)

Executor targets roughly **System 6 / early System 7-era** software:
well-behaved 68k applications and games. There is no serial port, no
networking, no AppleTalk, no INITs/CDEVs (system extensions), and PowerPC
support is minimal. Programs that poke undocumented parts of the system will
not run — that's the nature of an API reimplementation. For real full-machine
emulation with genuine Apple system software, use **Machines** (Mini vMac)
instead.

## Compatibility notes

- Screen: fixed 640×480, 8-bit color.
- A first launch extracts Executor's own minimal System file — no Apple
  software is downloaded or bundled.
