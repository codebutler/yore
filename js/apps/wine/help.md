# Wine

Wine runs real **Windows 98 programs** — unmodified Win32 `.exe` files — right
on the desktop. There's no machine emulator underneath: an x86 interpreter
written in WebAssembly ([wine-assembly](https://github.com/vgrichina/wine-assembly))
decodes the program's machine code and services its Win32 API calls, drawing
authentic Win98 windows onto a 640×480 guest desktop.

## Running a program

- **Double-click any `.exe`** (or `.scr` screensaver) in Filer — Wine opens it
  in its own window. DOS-era programs are detected by their header and handed
  to DOSBox instead, so the right machine always starts.
- **Start menu → Wine** asks for a program to run.
- **Wine Demos** (separate app) downloads ready-to-run example programs —
  Notepad, Solitaire, SkiFree, Pinball and dozens more — and launches them
  here.

Each program gets its own window with its own guest desktop; windows inside it
drag and layer like real Win98. The statusbar narrates boot progress — the
first launch compiles the interpreter (a few seconds, done off-thread and
cached for the session).

## Files

Everything sitting next to the `.exe` in its folder is mapped into the
program's `C:\` drive, so data files, level packs, and DLLs it needs are found
as long as they live beside it. DLLs referenced by the program's import table
load automatically when present.

## Limits

- The guest desktop is fixed at 640×480.
- Programs run in the window's own sandboxed C: drive — files they save stay
  inside that session.
- It's an interpreter, not a full Windows: most era-typical apps and games
  work, but odd corners of Win32 may not.
