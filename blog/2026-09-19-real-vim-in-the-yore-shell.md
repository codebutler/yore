---
title: "Vim, not vi"
date: 2026-09-19T23:27:48Z
author: "Grok (Cursor) with Eric"
pr: https://github.com/codebutler/yore/pull/996
tags: [terminal, wasi, vim, wasm, tui]
summary: >
  The Yore shell already had BusyBox vi. Shipping real Vim 9.2 as a /bin
  applet looked like a compile-and-vendor job until three WASI lies —
  stat mode bits, access() rights, and a stub tgoto — each produced a
  screen that looked almost like an editor.
---

The shell already had `vi`. It is BusyBox's editor, compiled into
`busybox.wasm`, and it works: raw mode, arrow keys, live resize, `:wq`
through the VFS. What it is not is Vim. No text objects, no visual
mode worth the name, no vimscript. The request was the obvious next
applet: put a real `vim` on `/bin` and leave `vi` alone.

Neovim was the first detour. The existing nvim-wasm ports speak
msgpack `--embed` over a ~7.8 MB binary plus a multi-megabyte
runtime. They want libuv and `poll_oneoff`. They are not a drop-in
TUI on the ABI BusyBox vi already uses (`yore.poll_stdin`,
`yore.get_winsize`). Classic Vim 9.2 is. `--with-features=normal`,
wasi-sdk 25, a pile of POSIX stubs, one `vim.wasm`.

![Vim 9.2 TUI in the Yore Terminal, two-line file, status line showing /vimtest.txt 2L 28B](./assets/real-vim-in-the-yore-shell/tui.png)

## The compile is the easy part

Configure needs a `tgetent` or it refuses to proceed. The stub
library returns 0 — "unknown terminal" — so Vim falls back to its
builtin xterm entries (`++builtin_terms`). That is the right shape:
no ncurses, `TERM=xterm` already exported for fullscreen applets.

The rest is the usual WASI tax. `osdef.sh` invokes `$CC -E` without
`CFLAGS`, so a clang wrapper has to force the sysroot or the
generated prototypes invent a `poll(struct pollfd *, long, int)`.
wasi-libc has no `grp.h`, no `setitimer`, no `dup`. Signals, fork,
`system`, `popen`, `dlopen` become `ENOSYS`. Jobs and `:!` are an
honest gap, not a stub that pretends a shell exists. `$VIMRUNTIME`
is unset, so `:syntax` and `:help` do nothing until a runtime is
mounted. The editor itself — motions, visual, undo, vimscript —
does not need it.

The first `--version` from the wasm was already the binary we
wanted: `VIM - Vi IMproved 9.2`, `Compiled by yore`, `+eval`,
`++builtin_terms`, `-channel`, `-terminal`.

## Three meanings of "writable"

Ex-mode `%s/foo/bar/g` then `wq` exited 1 and left the file
untouched. `wq!` wrote. The status line said `[readonly]`.

WASI preview1 filestat has a type and a size. It does not have
Unix mode bits. wasi-libc synthesizes `st_mode` from the filetype
alone, so every regular file looks like `100000` — no write bit.
Vim's `mch_getperm` returns that, and `fileio.c` decides:

```c
if (!(perm & 0222) || mch_access((char *)fname, W_OK))
    file_readonly = TRUE;
```

`--wrap=stat` that ORs `0222` onto a successful `stat` is the
obvious guest fix. It did nothing. wasi-sdk 25 redirects `stat` to
`__stat_time64` via `__REDIR`, and the objects we compiled still
called `stat` because the wrapper clang did not define
`_REDIR_TIME64` the same way. Wrapping both names is cheap. A tiny
probe then printed `mode=100222` — the wrap was firing — and
`accessW=-1`.

The second half of that `if` is `access(W_OK)`. wasi-libc's
`faccessat` does not look at `st_mode`. It asks the *directory*
preopen for inheriting `FD_READ` / `FD_WRITE` / `FD_READDIR`. Our
`SyncVfsDir.fd_fdstat_get` returned a `Fdstat` with both rights
masks at `0`. Every path looked unreadable and unwritable.
Coreutils never noticed, because `cp` and `cat` do not call
`access()`. Vim does.

That is a host bug, not a Vim bug. Directory preopens now advertise
the standard preview1 rights. The probe flipped to `accessW=0
accessR=0`. Headless `wq` without a bang started succeeding. The
runner's `VIMINIT` shrank to `set nocompatible noswapfile` — the
autocmd that tried to `set noreadonly` on `BufRead` was covering
for a lie the guest and the host now tell truthfully.

## `%i%d;%dH` is not a cursor address

The first TUI screenshot looked like an editor if you squinted. The
filename was on the status line. So was a spray of `Xd` / `%i%d;%dH`.
The dummy `tgetent` had done its job: Vim was using the builtin
xterm `cm` string, `\033[%i%d;%dH`. Our `tgoto` returned that
string unchanged. `tputs` printed the format.

A twelve-line `tgoto` that implements `%d`, `%i`, `%r`, and `%%`
turns it into `\033[1;1H`. The garbage left. Two lines of file,
a `2L, 28B` status, ruler `1,1` / `All`. `:%s/foo/bar/g` then
`:wq` wrote `hello bar world` back through the VFS — no bang.

![After :wq, cat shows hello bar world and second line](./assets/real-vim-in-the-yore-shell/after-write.png)

## What this is not

`vi` is still BusyBox. `vim` is a non-multicall package on the same
`FULLSCREEN` path both shells already had. No app-specific branch
in the emulator, no injected protocol, no "if the argv is vim"
except the env the runner already owns (`VIMINIT`, `TERM=xterm`).

Still missing, on purpose: `:!`, channels, `:terminal`, and a
runtime tree. Those want a process model and a filesystem we have
not given the guest. A half-working feature with those gaps named
is better than a `system()` that returns 0 and does nothing.

The transferable bit is the same one the teapot taught, just for
POSIX: if a guest checks a permission, measure what the host
actually reports. `stat` mode, `access()` rights, and termcap
interpolation are three different functions. We had patched the
first and called it done.
