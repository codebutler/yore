# WinHelp (`winhlp32.exe`)

Microsoft Windows Help viewer for classic `.hlp` files.

Source: Windows 98 Second Edition retail ISO (`WIN98_*.CAB` layout).
Files: `winhlp32.exe`, `whlp32t.dll` (UI strings), `ftsrch.dll` (full-text
search), plus the viewer's own `winhlp32.hlp` / `winhlp32.cnt`.

Booted by `apps/berrrywine/hlp-open.ts` when Wine opens a `.hlp` (assembly
engine only).
