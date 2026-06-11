# ash tab — desktop host commands (open/quit)

**Shows:** the ash (sh.wasm) terminal tab driving the desktop through the shared host-command registry: `open hearts` launched Hearts, `quit hearts` closed it, `open nope-app` reports `open: nope-app: not an app`, and `echo before $(open calc) after` opened the Calc window (visible) via command substitution — proving host commands work through the spawn-capture path too. Previously every one of these printed `command not found` in the ash tab.
**Area:** js/host-commands.js, js/apps/terminal/ (desktop.js, session.js, sh-session.js), js/shell/intrinsics.js
**Used in:** PR #171 · commit 979d0fa9
**Captured:** 2026-06-11

![ash tab running open/quit host commands with Calc opened by $(open calc)](./ash-host-commands.png)
