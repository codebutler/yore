# Terminal vi — resize-mid-edit reflow (#119)

**Shows:** BusyBox `vi` reflowing live when the Terminal window is resized
mid-edit — `~` column, wrapping, and status line all follow the new size, with
no relaunch — in all three tab backends (Ghostty default, ash/sh.wasm, xterm.js).
**Area:** js/apps/terminal/ (sh-session, session), js/shell/ (index, exec),
js/kernel/ (index, wasi/futex GET_WINSIZE, wasi-worker, coreutils),
vendor/busybox/ (FEATURE_VI_WIN_RESIZE rebuild + ioctl/TIOCGWINSZ shim +
vi-win-resize.patch)
**Used in:** issue #119 · commit 301a7680 · branch claude/elegant-pascal-rn42qg
**Captured:** 2026-06-10

## Ghostty (default) tab — JS-shell backend

<table>
<tr>
<td><b>Before resize (720×420)</b><br><img src="./ghostty-vi-720x420.png" alt="vi at the launch size"></td>
<td><b>Grown to 1100×720 — reflowed</b><br><img src="./ghostty-vi-grown-1100x720.png" alt="vi reflowed after growing the window"></td>
</tr>
<tr>
<td><b>Shrunk to 560×320 — reflowed</b><br><img src="./ghostty-vi-shrunk-560x320.png" alt="vi reflowed after shrinking the window"></td>
<td></td>
</tr>
</table>

## ash (sh.wasm) tab

<table>
<tr>
<td><b>Before resize (720×420)</b><br><img src="./ash-vi-720x420.png" alt="vi in the ash tab at launch size"></td>
<td><b>Grown to 1100×720 — reflowed</b><br><img src="./ash-vi-grown-1100x720.png" alt="vi in the ash tab reflowed after resize"></td>
</tr>
</table>

## xterm.js tab

<table>
<tr>
<td><b>Before resize (720×420)</b><br><img src="./xterm-vi-720x420.png" alt="vi in the xterm.js tab at launch size"></td>
<td><b>Grown to 1100×720 — reflowed</b><br><img src="./xterm-vi-grown-1100x720.png" alt="vi in the xterm.js tab reflowed after resize"></td>
</tr>
</table>

Verified in-browser (`chromium --no-sandbox`, real COEP via dev-server): in each
tab, `vi <file>` was opened, text typed, then the cb-window resized larger and
smaller — vi re-queried the size via the new `cb.get_winsize` bridge and redrew
immediately (status line at the new bottom row, `~` filling the new height)
without relaunching.
