# Terminal — `vi` / full-screen TUIs (#91 item 3) plan

> **Status (post-#112).** vi ships and works in the **ash tab, the default
> JS-shell tab, and the Ghostty renderer**. **Arrow keys navigate** — the vi
> `poll()` shim now imports `yore.poll_stdin` (futex `OP.POLL_STDIN`) for its
> ESC-lookahead and the `LineDiscipline` delivers raw writes atomically, so the
> rest of `ESC [ A` is buffered when vi peeks (decisions #1/#2 below, plus the
> #112 follow-up). The JS-shell-tab raw path lives in `sdk/lib/sh/internal/{index,exec}.js`
> (`ctx.tty.enterForeground`). **Resize-mid-edit now reflows live** (#119,
> superseding decision #4's deferral): vi is rebuilt with `FEATURE_VI_WIN_RESIZE`
> (signals still off — `refresh()`'s own no-SIGWINCH re-query path),
> `ioctl(TIOCGWINSZ)` is shimmed to the `yore.get_winsize` host import (futex
> `OP.GET_WINSIZE`), and both backends inject a NUL wake-up key on resize.
> See `docs/terminal.md` §23.5 "Resize-mid-edit".


Goal: run **`vi`** (a full-screen, raw-mode, alt-screen TUI) in the terminal —
the last item of #91. Builds on the M2/M3 ash work (PR #102, branch
`claude/sh-wasm-m2b`) and the kernel WASI runner that both shells share. Read
first: `docs/terminal.md` (§7 PTY/line-discipline, §13 WASI host, §15
interactive WASI), `vendor/busybox/SOURCE.md`, the M3 patch
(`vendor/busybox/wasi-compat/ash-m3-m4.patch`, `wasi_sh_stubs.c`), and this
file's "Decisions" before touching code.

## Decisions (do it this way unless you hit a wall — then report)
1. **Binary = BusyBox `vi`**, added to `busybox.wasm` (same multicall binary as
   grep/sed/awk; same toolchain). `applets.json` += `"vi"`; rerun the icon/applet
   wiring. vi leans hard on **termios + ioctl(TIOCGWINSZ) + SIGWINCH**, none of
   which WASI has — expect to extend `vendor/busybox/wasi-compat/` shims the way
   ash did (`tcgetattr`/`tcsetattr` are already no-op stubs; add `ioctl` winsize
   + any missing pieces so vi links and runs). Keep `busybox.wasm` reproducible.
2. **Raw mode = a per-spawn "full-screen" flag, scoped to known TUIs** (vi), NOT
   a general termios bridge (that's the future-general path; out of scope here).
   Mark vi as full-screen in the applet metadata / a small known-list. When the
   shell spawns a full-screen command: put the `LineDiscipline` in **raw** mode
   (`setMode("raw")` — already implemented + tested) so keystrokes pass through
   byte-for-byte (arrows, `:`, `hjkl`, ESC) straight to vi's stdin; restore
   **canonical** on exit. The renderer (xterm.js) already parses vi's alt-screen
   + cursor ANSI — **alt-screen is free**.
3. **Window size = `COLUMNS`/`LINES` env** injected into vi's spawn env from the
   renderer's current `cols()/rows()`. BusyBox vi falls back to these when the
   ioctl winsize fails. (Also make the ash session's `resize`, currently a no-op
   at `sh-session.js`, track cols/rows so the env is right in the ash tab.)
4. **SIGWINCH (resize mid-edit) = deferred.** WASI has no signals; vi reads the
   size once at start. Resize-while-vi-runs not reflowing is an accepted initial
   limitation — note it in SOURCE.md and as a follow-up, don't block on it.
5. **Scope: the JS shell tab first** (the default backend, `session.js` +
   `sdk/lib/sh/internal/`). Get `vi /Home/foo.txt` working there end-to-end. The **ash tab**
   (`sh-session.js`, raw mode through the `yore_spawn` foreground path) is a
   fast-follow once the JS-shell path works — land it in the same PR if cheap,
   else a follow-up.

## Build order (commit + verify each before the next)
1. **vi binary.** Enable vi in the busybox config in `vendor/busybox/build.sh`
   (it currently disables most applets); add the wasi-compat shims vi needs;
   rebuild `busybox.wasm`; `applets.json` += vi; `python3
   scripts/build-icon-manifest.py` if a glyph is involved. Verify the rebuilt
   `busybox.wasm` exports vi (`busybox vi --help` / applet list) and the other
   three still work. **`sh.wasm` and `coreutils.wasm` must stay byte-identical.**
2. **Raw-mode plumbing (JS shell).** In the JS-shell session/executor, when a
   spawned command is flagged full-screen: switch the LD to raw, route raw bytes
   → the program's stdin, inject `COLUMNS`/`LINES` into its env, run, then
   restore canonical (and redraw the prompt). Make sure `^C` still reaches vi as
   a raw byte (vi handles its own `^C`), and that exit (`:q`) restores cooked
   mode + the normal screen.
3. **Verify vi in the JS shell** (both server conditions per CLAUDE.md). xterm.js
   renders to DOM rows you can read with Playwright: `vi /Home/x.txt` → see the
   alt-screen + `~` column + status line; send `i`, type text, `ESC :wq`, then
   confirm the file was written via the VFS and the shell prompt is back +
   cooked. Screenshot the vi screen (in-repo `.screenshots/<branch>/` + sidecar).
4. **ash tab (if cheap).** Same raw-mode handling through `sh-session.js`'s
   foreground spawn path. Else defer + note.

## Gates / honesty (every push)
`bunx tsc -p jsconfig.json` · `bun run lint` · `bun run format:check` (fix:
`bunx oxfmt --write --threads=1 js`) · `bun test`. Rebuild `busybox.wasm` for any
C/patch change; keep `sh.wasm` + `coreutils.wasm` byte-identical. Update
`vendor/busybox/SOURCE.md` (vi → "works"; note the SIGWINCH/resize limitation)
and `docs/terminal.md` §23 (add vi). Verify **in a real browser**, both the
dev-server (real COEP) and the Pages/coi-serviceworker condition — full-screen
TUIs are exactly the kind of thing that "compiles but doesn't work."

## Anti-hang (mandatory — the M3 agent stalled on a foreground server)
- **NEVER run a server/build in the FOREGROUND.** Start `python3 dev-server.py
  <port>` and `python3 /tmp/.../pages-server.py <port>` with `run_in_background`,
  or you will hang. No foreground `sleep`-to-wait.
- **COMMIT + PUSH each item the moment it's verified.** Don't batch.
- Extend **PR #102** on `claude/sh-wasm-m2b` (no new branch/PR/merge).
- If an item proves intractable, STOP on it, keep the safe fallback, commit what
  works + is verified, and report precisely what works / what doesn't / where.
  Don't thrash or fabricate. Commit messages end with the session URL.

## Final report
Per-item status (done / partial / deferred) with verifying evidence +
screenshots, branch state, and `busybox.wasm`/`sh.wasm`/`coreutils.wasm` byte
status.
