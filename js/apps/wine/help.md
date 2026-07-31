# Wine

Wine runs real **Windows 98 programs** — unmodified Win32 `.exe` files — right
on the desktop. There's no machine emulator underneath: an x86 interpreter
written in WebAssembly ([wine-assembly](https://github.com/vgrichina/wine-assembly))
decodes the program's machine code and services its Win32 API calls, drawing
authentic Win98 windows.

## The Wine window

Launching **Wine** from the Start menu opens a catalog of classic Windows 98
programs — games, accessories, screensavers, and DirectX samples from the
wine-assembly demo collection. From here you can:

- **Browse by category** in the left rail, or sort the table by name/status/engine.
- **Double-click a program** (or select it and press **Run**): the first run
  downloads its files into `/Home/Library/Wine/Programs/`, then launches it.
  After that it runs offline from your disk.
- **Open…** runs a Windows program (`.exe` or `.scr`) straight from your own
  files.
- **Remove** moves a downloaded program's folder to the Trash.

## Running your own programs

- **Double-click any `.exe`** (or `.scr` screensaver) in Filer — Wine runs it.
  DOS-era programs are detected by their header and handed to DOSBox instead,
  so the right machine always starts.
- **Double-click a `.hlp`** (classic WinHelp) — Wine opens it in the built-in
  help viewer (a tiny `hlpview.exe` stub that calls `WinHelpA`; wine-assembly
  paints the topics). Same path apps use when they open their own help files.
- Everything sitting next to the `.exe` in its folder is mapped into the
  program's `C:\` drive, so data files, level packs, and DLLs it needs are
  found as long as they live beside it.

Each program runs in its own window with its own guest desktop. The first
launch compiles the interpreter (a few seconds, done off-thread and cached for
the session).

## Window style

By default each program wears its **own Win98 titlebar and frame** floating
directly on the desktop — the authentic look. You can switch to pc-style
frames (each program in a pc window) via the `yore.wine.decorations` preference
(`native` ↔ `managed`).

## Good first picks

Notepad, Calculator, Solitaire, FreeCell, Minesweeper, SkiFree,
Space Cadet Pinball, **PuTTY** (SSH/Telnet), and **mIRC** (IRC — connect to
`irc.buzz.internal:6667` for Buzz). Screensavers launch straight into their preview.

## Engines

The catalog toolbar **Engine** menu chooses the backend (persisted as
`yore.wine.engine`). Both engines can run catalog programs and Open…:

- **Assembly** (default) — wine-assembly, light Win32 interpreter, rootless
  windows.
- **BoxedWine** — real 32-bit Wine under a usermode x86 shim. The exe folder is
  packed into a zip and mounted as `C:\files`. SkiFree / PuTTY use vendored
  zips (★ in the Engine column) and skip download. Display is still the framed
  SDL desktop until `winepc.drv` is built into the Wine FS zip; TCP/UDP use the
  desktop vnet stack; PCM audio goes through the system master gain. Overlay
  dirs live under `/Home/Library/Wine/Boxed/<instance>/` (SyncVfs host ready;
  guest drive map waits on the FS bridge).

See `docs/boxedwine-integration-report.md` for the full plan (`winepc.drv`,
`/dev/pcwm`, mounts, hardening).

## Limits

- The guest desktop is 640×480 (assembly / managed mode).
- Programs run in a sandboxed C: drive — files they save stay in that session
  unless the exe folder is writable (then saves write through — assembly).
  BoxedWine app zips are a snapshot; overlay + Z: SyncVfs SABs are prepared on
  the host for the next FS bridge.
- wine-assembly is an interpreter, not a full Windows: most era-typical
  programs work, some of the ambitious ones (big game demos, installers) are
  experiments.
- BoxedWine rootless windows need the guest `winepc.drv` PE (sources under
  `vendor/boxedwine/winepc/`; not in the shipped Wine6 zip yet).
- Only one BoxedWine session by default (memory cap); override with
  `localStorage["yore.wine.boxedAllowMulti"]="1"`.
