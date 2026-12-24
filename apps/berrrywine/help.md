# Berrrywine

Berrrywine runs real **Windows 98 programs** — unmodified Win32 and 16-bit Windows
`.exe` files — right
on the desktop. There's no machine emulator underneath: an x86 interpreter
written in WebAssembly ([berrry-wine](https://github.com/vgrichina/berrry-wine))
decodes the program's machine code and services its Win32 API calls, drawing
authentic Win98 windows. The app takes its name from that engine.

## The Berrrywine window

Launching **Berrrywine** from the Start menu opens a catalog of classic Windows 98
programs — every program on the [berrry.wine](https://berrry.wine) desktop
(accessories, Entertainment Pack games, Plus! 98 screen savers, freeware and
game demos such as StarCraft, Quake II and Age of Empires), plus DirectX
samples. Big demos are tens of megabytes; the first run downloads them once.
From here you can:

- **Browse by category** in the left rail, or sort the table by name/category/status.
- **Double-click a program** (or select it and press **Run**): the first run
  downloads its files into `/Home/Library/berrrywine/Programs/`, then launches it.
  After that it runs offline from your disk.
- **Open…** runs a Windows program (`.exe` or `.scr`) straight from your own
  files.
- **Remove** moves a downloaded program's folder to the Trash.

## Running your own programs

- **Double-click any `.exe`** (or `.scr` screensaver) in Filer — Berrrywine runs it.
  16-bit Windows programs run here too; DOS programs are detected by their
  header and handed to DOSBox instead, so the right machine always starts.
- **Double-click a `.hlp`** (classic WinHelp) — Berrrywine opens it with Microsoft's
  `winhlp32.exe`.
- Everything sitting next to the `.exe` in its folder is mapped into the
  program's `C:\` drive, so data files, level packs, and DLLs it needs are
  found as long as they live beside it.

**A program of your own is asked about before it first runs.** **Run** lets it see
only the folder it is in, or, when it lies among other things (on the Desktop,
in Downloads), a new folder with a copy of it under
`/Home/Library/berrrywine/Kept`. It has no network, and web links in it do
nothing. Paste into it with Ctrl+V: the Paste of its own menus gives only what
was last copied or pasted there. To work on one of your files with it, put a
copy into its folder. **Run with My Files** gives it everything: your home folder as
drive `Z:` (without its Library folder, where the apps keep their data, and without
hidden files, whose names start with a dot), the clipboard
and the network. Either way it has a registry of its own. The answer is remembered, also
for the programs and libraries beside it, and you can change it in
**Settings ▸ Security**.
The programs of the catalog are not asked about as long as they are in their own
folder and unchanged. Help files (`.hlp`) see nothing of yours.

Each program runs in its own window with its own guest desktop. The first
launch compiles the interpreter (a few seconds, done off-thread and cached for
the session).

What a program deletes goes to the Trash. When it copies or moves a file onto
another with the Windows file commands, you are asked before that one is replaced.

## Window style

By default each program wears its **own Win98 titlebar and frame** floating
directly on the desktop — the authentic look. You can switch to pc-style
frames (each program in a pc window) via the `yore.berrrywine.decorations` preference
(`native` ↔ `managed`).

## Good first picks

Notepad, Calculator, Solitaire, FreeCell, Minesweeper, SkiFree,
Space Cadet Pinball, **PuTTY** (SSH/Telnet), and **mIRC** (IRC — connect to
`irc.buzz.internal:6667` for Buzz). **Miranda IM** is preconfigured for Buzz's
AIM and IRC gateways; choose **Status → Online** in Miranda to connect both.
Screensavers launch straight into their preview.

## Limits

- The guest desktop is 640×480 (managed mode).
- Programs run in a sandboxed C: drive — files they save stay in that session
  unless the exe folder is writable (then saves write through).
- berrry-wine is an interpreter, not a full Windows: most era-typical
  programs work, some of the ambitious ones (big game demos, installers) are
  experiments.
