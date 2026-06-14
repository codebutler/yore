# ash tab: heredocs + /dev/null (#182 items 1–2)

**Shows:** heredocs working in the ash tab — `cat <<E` with `$V` expansion, a `while read` compound fed by a heredoc — and `2>/dev/null` silently discarding stderr (exit code preserved). Heredocs previously WEDGED the shell (stock `openhere` calls `pipe()`, which sh.wasm doesn't have).
**Area:** vendor/busybox/ (openhere → cb.here_fd, op-3 external heredocs), js/apps/terminal/sh-worker.js (fd-table insertion), js/apps/terminal/vfs-adapter.js (/dev/null view)
**Used in:** PR #190 · commit 00ea74d5
**Captured:** 2026-06-11

![ash tab demonstrating heredocs and /dev/null](./ash-heredocs.png)
