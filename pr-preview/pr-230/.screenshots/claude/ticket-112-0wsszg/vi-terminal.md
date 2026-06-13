# Terminal vi — default JS-shell tab + arrow keys + Ghostty

**Shows:** BusyBox `vi` running in the **default** Terminal tab (JS-shell backend, left)
and in a **Ghostty**-rendered tab (right). Arrow keys now navigate (not just `hjkl`);
`:wq` writes back through the VFS. Status line shows `[Modified] … %`.
**Area:** js/apps/terminal/ (sh-session, shell exec/index, tty line-discipline), js/kernel/wasi/ (futex poll_stdin), vendor/busybox/ (vi poll shim rebuild)
**Used in:** ticket #112 · branch claude/ticket-112-0wsszg
**Captured:** 2026-06-10

<table>
<tr>
<td><b>Default tab (xterm.js / JS-shell)</b><br><img src="./vi-default-tab.png" alt="vi in the default Terminal tab with arrow-key + hjkl navigation"></td>
<td><b>Ghostty-rendered tab</b><br><img src="./vi-ghostty.png" alt="vi running in a Ghostty-rendered Terminal tab"></td>
</tr>
</table>

Verified in-browser (`chromium --no-sandbox`, real COEP via dev-server): vi runs, edits,
navigates with both arrows and `hjkl`, and `:wq` writes the file through the VFS in all
three configurations — the default xterm.js/JS-shell tab, the Ghostty renderer, and the
ash (`sh.wasm`) tab.
