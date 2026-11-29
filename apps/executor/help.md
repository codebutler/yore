# Executor

Runs classic **68k Mac OS programs** — with no Apple ROM and no Apple system
software. Executor reimplements the classic Mac Toolbox, QuickDraw, and the
HFS file APIs natively (the same way Wine reimplements Win32), and interprets
the program's 68k code. This is [Executor 2000](https://github.com/autc04/executor),
Wolfgang Thaller's modernized fork of ARDI's 1990s commercial product,
compiled to WebAssembly.

## Using it

Launching Executor boots the Mac straight onto your desktop — **every
classic Mac window is a real window here**, with its own Platinum titlebar,
draggable and closeable like any other. The Mac menu bar appears across the
top of the screen while a Mac window is focused (exactly how Apple's Classic
environment behaved on early Mac OS X). The **Browser** — Executor's
built-in Finder replacement — provides the toolbar window; the `vol:` disk
is the app's own filesystem.

While Executor runs, an **Apple icon sits in the system tray**. The Mac
menu bar and the Browser's launcher band hide when you focus another
program — click the tray icon to bring the Mac's windows (and its menu
bar) back to the front. Right-click it for **Bring Mac to Front**, the
window-mode switch, and **Shut Down**.

Prefer the old look? The classic single-window mode (the whole 640×480 Mac
screen in one frame) is still available — open the Executor hub's
**Settings** tab and set **Window mode** to **Single window** (this restarts
the Mac if one is running). It's the `framed` decoration setting, and the
automatic fallback for software that draws straight to screen memory.

**Settings** also exposes a shortlist of Executor engine options (applied on
the next Mac launch):

- **Appearance** — Mac System 7 chrome, or the Windows pack (blue title bars
  via Jim's CDEFs + Infinity Windoid)
- **System version** — the version reported to applications (default 7.0)
- **App memory** — application zone size (`-applzone`; default 64M)
- **Screen refresh** — for programs that bypass QuickDraw and poke screen
  memory directly
- **Sticky menus** / **Sound**

**Running your own programs:** drop classic Mac files into the
**/Home/Library/executor/Mac** folder (created on first launch; older installs'
/Home/Mac moves there automatically). They appear inside Executor under
`vol:/mac` — and it's a **live two-way mirror**: files the Mac saves under
`vol:/mac` show up in /Home/Library/executor/Mac (with version history), and files
you add or change in Filer appear inside the running Mac. Double-clicking
classic Mac software anywhere else in your files offers to move it into
the Mac for you. MacBinary `.bin` downloads unpack on import — the file
keeps its Mac type, creator, and resource fork (see them in Get Info), and
opens here with a double-click. Mac programs usually need that resource
fork: in-guest, Executor also understands **AppleDouble** siblings — a
file named `%MyApp` next to `MyApp` is treated as MyApp's resource fork —
plus BasiliskII-style `.rsrc`/`.finf` folders, so archives unpacked by
those emulators exchange files cleanly.

**Disk images — the best way to install software:** drop a raw HFS disk
image (`.dsk`, `.img`, `.hfv` — the kind Macintosh Garden serves and
Basilisk/Mini vMac use) into **/Home/Library/executor/Mac/Disks** (double-clicking
an image elsewhere offers to move it there). Images there mount as real
Mac volumes with resource forks intact: at launch automatically, or while
the Mac is running via **File ▸ Check For Disk** in the Browser. Anything
the Mac writes to a mounted image syncs back to the `.dsk` in your files.
(DiskCopy 4.2 images with a header, and `.sit`/`.hqx` archives, need
unpacking first — StuffIt Expander installed from a disk image handles
those in-guest.)

Preferences and anything saved into the System Folder persist across
launches (stored in your browser). Files written elsewhere on `vol:`
(outside `vol:/mac`) are session-only.

## What runs (and what doesn't)

Executor targets roughly **System 6 / early System 7-era** software:
well-behaved 68k applications and games. There is no serial port, no
AppleTalk, no INITs/CDEVs (system extensions), and PowerPC support is
minimal. **TCP networking works** via a from-scratch MacTCP `.IPP` driver
that talks to Yore's host sockets — MacTCP apps (like the bundled
[Flynn](https://github.com/ecliptik/flynn) Telnet client,
[Geomys](https://github.com/ecliptik/geomys) Gopher browser, and
[Wallops](https://jcs.org/wallops) IRC client) reach the internet as Yore
apps, not as a guest host. Programs that poke undocumented
parts of the system will not run — that's the nature of an API
reimplementation. For real full-machine emulation with genuine Apple
system software, use **Machines** (Mini vMac) instead.

**Bundled apps** (seeded into `/Home/Library/executor/Mac` on first hub open):
**TeachText** (System 6 editor), **Flynn** (Telnet/Finger), **MacPaint**
(bitmap editor — Bill Atkinson's classic; click **Continue** past the
32-bit-clean warning), **Geomys** (Gopher browser), and **Wallops** (IRC).
Delete any of them and it stays gone — each seed is one-shot.

## Compatibility Database

Right-click the Executor tray icon and choose **Compatibility…** to browse
ARDI's original Executor Compatibility Database — 598 applications with
compatibility ratings (HIGH / MEDIUM / LOW / NONE), descriptions, and
user-submitted test reports, preserved from the archived ardi.com. Search by
name, or filter by category and rating; select an application to read its
details and comments.

## Compatibility notes

- Frameless mode sizes the 1-bit Mac screen to your desktop: windowed apps
  (like Geomys) float as individual Yore windows, while whole-screen apps
  (like MacPaint, whose tool and pattern palettes live in a full-screen
  gray "desk" window) fill the screen the way they did on a real Mac. Color
  windows still get private 32bpp buffers; B&W ports stay screen-backed so
  classic screen-smashers keep working; host windows are identity-mapped and
  clipped below the Platinum menubar. Framed mode is a fixed 640×480 screen
  inside one Yore window.
- A first launch extracts Executor's own minimal System file — no Apple
  software is downloaded or bundled.
