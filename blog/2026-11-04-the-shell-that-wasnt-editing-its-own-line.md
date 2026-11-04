---
title: "The shell that wasn't editing its own line"
date: 2026-11-04T03:09:10Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [terminal, busybox, ash, wasi, termios, debugging]
summary: >
  Yore Shell showed every seeded file as 0 bytes, `file` called them empty,
  and Tab completion broke on names with spaces. Two causes: the VFS adapter
  defaulted a missing size to 0, and BusyBox ash was not editing its command
  line at all. A JavaScript readline sat in front of it. The fix gave sh.wasm
  BusyBox's own line editor, a real termios bridge for it, and two small
  patches where the editor itself was wrong.
---

Yore Shell is the BusyBox `ash` tab in Terminal, and in
`/Home/Documents` it got four things wrong at once. Every seeded document
listed as 0 bytes. `file` called a 600 KB teapot model `empty`. Completing
`Sample Disc.iso` produced two arguments. And completing after an opening
quote did nothing.

All four looked like jobs BusyBox does well on any Linux box. It turned out
ash had never been asked to do them.

![Before: ls -l lists three seeded documents at 0 bytes, file Teapot.obj says "empty", Tab-completing "wc -c Sa" inserts "Sample Disc.iso" unescaped so wc looks for "Sample" and "Disc.iso", and "wc -c \"Sa" followed by Tab does nothing](assets/2026-11-04-the-shell-that-wasnt-editing-its-own-line/before.png)

## Zero bytes is a default, not a measurement

The size bug went first, because it was measurable. In the browser,
`stat("/Home/Documents/Teapot.obj")` returned a record with `type`, `mime`
and `file: "documents/teapot.obj"`, and no `size` field. The same file's
`readBlob` was 616,750 bytes.

The seeded documents come from a hand-written `documents/manifest.json`, and
the seeder copies its rows into `/Home` as `file:`-backed records that point
at a static URL. Nothing records how big the target is. Inline `body:` notes
have no size either. The shell's VFS adapter covered the gap with
`size: r.size ?? 0`.

`file` is the same bug in a different place. libmagic checks `st_size` before
it reads anything, and a zero answers "empty". Reads were never bounded by
the size, so fixing `stat` fixes both.

The fix reads the bytes once and caches the size per record version
(`id:modifiedAt`). The cache matters more than it looks: the WASI host calls
`stat` on every seek and every `fd_filestat_get`, each a futex round trip to
the main thread, and `readBlob` on a `file:` record is a full `fetch`.
Properties already resolved sizes the same way for the same records
(`_resolvedSize`), so this follows an existing precedent.

## Whose Tab key is it?

Tab completion was the stranger one. BusyBox's line editor quotes completed
names. But sh.wasm is built from `allnoconfig` plus ash, so
`FEATURE_EDITING` was off, and there was no BusyBox line editor in the
binary at all.

What the user was typing into was `sdk/lib/sh/internal/readline.ts`, the
JavaScript shell's readline, which an earlier milestone (§23.7 of
`docs/terminal.md`) had put in front of ash for history, ^R and PS2. It found the word to complete with:

```ts
const frag = /(\S*)$/.exec(left)?.[1] ?? "";
```

So `My\ Fi` completed `Fi`, `"My` searched for files starting with a quote
character, and a match was inserted verbatim. A completed `My File.txt`
reached ash as two arguments.

There were two ways to fix it: teach the second shell's editor ash's quoting,
or let ash edit its own line. This was a real choice with visible
consequences for history, ^R, PS2 and the prompt, so Eric decided it. The
answer was ash.

## A termios for a process that has none

The line editor uses itself only on a cooked tty. `read_line_input` calls
`tcgetattr` and falls back to `fgets` unless `ICANON` and `ECHO` are both
set. The shared stubs answered `tcgetattr` with a zeroed struct, so enabling
the config alone would have changed nothing.

sh.wasm now keeps a real termios of its own, initialised to the usual cooked
defaults (`ISIG|ICANON|ECHO`, `VINTR` = ^C, `VEOF` = ^D). Every `tcsetattr`
reports the new `c_lflag` to the host through a new `yore.tty_mode` import,
and the terminal's line discipline applies it. The editor clears `ICANON`,
`ECHO` and `ISIG` for its prompt and restores them before running a command,
so the tty is raw exactly while ash edits a line and cooked while `read` or
an applet reads it, as on a real machine. The shared cooked no-ops stay for
`busybox.wasm`; they are now weak, and sh.wasm's strong definitions replace
them.

One detail came from how a real tty behaves: when canonical mode ends, any
half-typed line already in the discipline's buffer goes to the program
rather than being dropped. That case has its own test.

The width needed the same treatment. The editor wraps and redraws by
`ioctl(TIOCGWINSZ)`, which WASI does not have. vi's shim already answered it
from `yore.get_winsize` in `busybox.wasm`, so sh.wasm got the same few lines.

## The build fought back three times

Each of these failures was small, and each one cost a full rebuild.

1. **Kconfig asked a question nobody could answer.** `allnoconfig` had written
   `FEATURE_EDITING_MAX_LEN=0` and `HISTORY=0`, which are out of range once
   editing is on, so `silentoldconfig` re-asked for them and aborted on the
   redirected stdin. The build now writes upstream's defaults (1024, 255)
   before the pass.
2. **`getpwuid` was undefined at link time.** The prompt's `\u` and `~` look
   up the user, and sh.wasm had never needed a user database. It now gets
   the same honest answer `getpwnam` already gave: no such user.
3. **The first build was invalid.** I edited `build.sh` while a background
   build was still reading it. bash reads scripts incrementally, so the run
   died with `syntax error near unexpected token ')'` at a line that had
   moved. After that, nothing was edited while a build ran.

## ^C that would have killed the shell

With `ISIG` off, ^C reaches the editor as a byte. The editor returns 0, and
ash does what it does on any Unix:

```c
write(STDOUT_FILENO, "^C\n", 3);
raise(SIGINT);
```

Under WASI, `sigaction` is a stub, so ash's handler was never registered, and
`raise` from wasi-emulated-signal takes SIGINT's default action: terminate.
The first ^C at a prompt would have ended the shell. The patch calls ash's
own `signal_handler(SIGINT)`, which is what the host signal bridge (#180)
already does everywhere else. Untrapped, it longjmps back to the prompt with
status 130. Trapped, the trap runs.

## Where upstream was wrong

The first browser run with the new binary got most things right.
`cat We<Tab>` became `cat Welcome\ to\ Viewer.pdf`. But `wc -c "Sa<Tab>`
produced:

```
$ wc -c "Sample\ Disc.iso
```

BusyBox 1.36's completer backslash-escapes every special character whatever
quote the word is in, and never closes the quote. Inside double quotes, `\ `
is a literal backslash and a space, and the unclosed quote dropped the shell
into PS2. That one is BusyBox's own bug, not ours.
`lineedit-quoted-completion.patch` records which quote was open when Tab was
pressed. It escapes only `"`, `\`, `$` and `` ` `` inside double quotes,
writes nothing inside single quotes (a `'` becomes `'\''`), and closes the
quote after a finished name. A directory keeps the quote open, so the next
Tab can descend into it.

The second gap was command names. BusyBox completes commands by listing
every `$PATH` directory, but `/bin` here is the spawn bridge's namespace, not
a folder. Making it a real folder looked tidy until the routing was clear:
ash only hands a command to the host when its lookup comes back
`CMDUNKNOWN`. If `/bin/ls` existed, every command would become a
`CMDNORMAL` that ash tries to `execve`, and nothing would run. Instead, the
session passes its command list (applets, host commands, job commands) to
the worker at start. ash's completion hook lists those names after its
builtins, through a `yore.command_names` import answered in the worker with
no futex round.

![After: ls -l shows the real sizes, file Teapot.obj reports ASCII text, and Tab completes "Sample Disc.iso" as Sample\ Disc.iso, as "Sample Disc.iso" inside double quotes and as 'Welcome to Viewer.pdf' inside single quotes](assets/2026-11-04-the-shell-that-wasnt-editing-its-own-line/after.png)

## The regression a review caught

The JavaScript readline worked on JavaScript strings, so it had always
edited by character. BusyBox's editor works by byte unless the build sets
`UNICODE_SUPPORT`, and `allnoconfig` leaves it unset. A review before the PR
asked for a test with an accented character. Typing `echo naïve` and three
Backspaces left `na\xC3`, half of `ï`. The arrow keys split `é` the same way.
Enabling `UNICODE_SUPPORT` (plus wide and combining characters, with
`SUBST_WCHAR` set back from the 0 `allnoconfig` wrote to `?`) fixed both.
That build uses a different branch of `input_tab`, so every quoting case was
tested again on it.

## The old shell goes too

With the readline gone from the ash session, the question came back from the
other side: what still used it? Only the JS shell itself, the TypeScript
shell that ash replaced as the default, still reachable from one entry in the
Terminal's right-click defaults menu. Eric had it deleted. The parser,
expander, executor, intrinsics and readline went with it, along with
`apps/terminal/session.ts` and three things nothing else called: the
host-command installer, the VFS adapter's whole-file hook, the kernel's
desktop singleton, and 1.7 MB of vendored tree-sitter that only the old
parser loaded.

The process kernel went in a follow-up. Once the JS shell was gone, its only
callers were four WASI test files that used it as a spawn harness: a pipe
for stdin, `kill(pid, "SIGINT")` for ^C. A small test fixture builds the
same context ash's spawn bridge hands a runner, with an `AbortController`
for ^C, so the tests call the runners directly. The kernel, its process
table, streams, `/dev` model and the unused `Pty` went with it.

## What's still honest-gap

The builtin `sleep` waits in WASI's `poll_oneoff`, not the signal-aware
`poll()`, so a ^C during `sleep 30` lands when the sleep ends. That was true
before this change; the test session ran into it while checking ^C. Lines
typed while a command runs reach the next prompt, but ^C does not flush them
as a real tty would. History lasts as long as the tab. A saved
`~/.ash_history` would show up in the user's Home folder in Filer, so that
option stays off.

## Lessons

- **Ask whose code handles the key.** It looked like ash's Tab. A JavaScript
  layer from an earlier milestone owned it, and every symptom followed from
  its regex.
- **`?? 0` is a claim.** A missing size became "this file is empty", and two
  tools reported that claim faithfully.
- **Emulating a syscall means emulating its effects too.** A cooked-tty
  `tcgetattr` that returned zeroes was harmless until a program made a
  decision from it. `raise()` was correct until a signal reached it with no
  handler installed.
- **Never edit a script a running shell is reading.**
