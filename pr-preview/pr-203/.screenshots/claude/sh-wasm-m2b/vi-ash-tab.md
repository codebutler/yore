# vi running full-screen in the ash tab (#91 item 3)

**Shows:** BusyBox **vi** — a real `wasm32-wasi` binary — running full-screen in
the terminal's **ash** tab (tab 2). It's editing `/Home/notes.txt`: the file
content up top, the `~` empty-line markers down the screen, and the
`- /Home/notes.txt 1/2 50%` status line at the bottom — all in the alternate
screen buffer (`ESC[?1049h`). The terminal switched the line discipline to RAW
mode so keystrokes reach vi byte-for-byte; `i`/ESC/`:wq` all work and `:wq`
writes the file back through the VFS.

**Area:** vendor/busybox/ (vi build + poll shim), js/apps/terminal/sh-session.js (raw-mode plumbing)
**Used in:** branch `claude/sh-wasm-m2b`
**Captured:** 2026-06-10

![vi full-screen in the ash tab](./vi-ash-tab.png)
