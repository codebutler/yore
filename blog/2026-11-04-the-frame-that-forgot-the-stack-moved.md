---
title: "The frame that forgot the stack moved"
date: 2026-11-04T19:29:39Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [wren, vm, memory-safety, asan, fork]
summary: >
  A foreign method that asked the Wren VM for more slots could move the
  fiber's stack, and the interpreter kept using the old one. Fixing it in the
  codebutler/wren fork turned up a second bug in foreign constructors. The
  first test written for it passed against the broken VM.
---

The symptom showed up elsewhere first. An agent writing a C JSON writer for
the Wren bridge found arguments corrupted in ten tests. The corruption went
away once its code stopped calling `wrenEnsureSlots` for more slots. That
workaround hid a VM bug. Our own string-list encoder, `fn_encode_lists` in
`vendor/wren/wren_host.c`, asks for nine slots on every call, so it was
exposed too.

## The bug

Wren's interpreter loop keeps a few hot values in local variables, `stackStart`
among them, and reloads them with `LOAD_FRAME()` whenever a call frame is
pushed or popped. A foreign method gets a window of API slots on the fiber's
stack. When it asks for more slots than the stack holds, `wrenEnsureStack`
reallocates the stack. It then carefully fixes every pointer into it: each
frame's `stackStart`, the open upvalues, `stackTop`, the API stack.

It cannot fix the interpreter's local `stackStart`, though. The
`METHOD_FOREIGN` case in `wren_interpreter.inc` called `callForeign` and
carried on without reloading. The running frame then read and wrote its
locals in the freed block until its next call. The fork's line, interrupt and
error hooks already handled this: each restores `stackTop` by offset and runs
`LOAD_FRAME()` afterwards. Only the two paths into foreign code, method calls
and allocators, were missing the reload.

## A test that passed against the broken VM

The first regression test grew the stack from a foreign method and then
printed a local, and it passed. Every line it checked came out right on the
broken VM. The cause was `System.print`: it is written in Wren, so calling it
pushes a frame, and the return runs `LOAD_FRAME()`. The list literal in
`System.print([a, b, local])` did read the stale stack. But freed memory
usually still holds its old values, so the stale reads looked correct. The
first grow did leave one clue. A parameter printed as `0`, because the
allocator had already reused the first words of the freed block.

The second attempt grew the stack in steps up to two million slots. The
tracing printed in `wrenEnsureStack` showed why that proved nothing:

```
ensureStack 0x7ab4400000 -> 0x7ab4400000 cap 1048576
```

macOS extends a large block in place, so the stack never moved. The test that
works runs each case in a new fiber, whose stack starts small and always moves
when it grows. Each case writes a local straight after the growing call, before
anything can reload the frame, and then checks it after a call. On the old VM
this failed every time. The AddressSanitizer build reported the bug directly:

```
heap-use-after-free ... WRITE of size 8 ... in runUnhooked wren_interpreter.inc:196
freed by: wrenEnsureStack <- wrenEnsureSlots <- callForeign
```

Line 196 is `STORE_LOCAL`, the write through the stale pointer.

## The second bug

The constructor case failed with a different error:
`Num does not implement 'init new(_)'`. It failed even when the allocator
asked for just eight slots, which does not move anything. A foreign class's
`new` compiles to `FOREIGN_CONSTRUCT` followed by a call to `init new(_)`, and
that call takes its receiver and arguments from just below `stackTop`.
`callForeign` resets `stackTop` after the foreign returns, but `createForeign`
did not. After an allocator ensured extra slots, the `init` call read the
numbers the allocator had written there. The fix restores the top by offset,
as the hooks do.

## The fix

The fix is three edits in the fork
([codebutler/wren#17](https://github.com/codebutler/wren/pull/17)):

- `LOAD_FRAME()` after `callForeign`.
- `STORE_FRAME()`/`LOAD_FRAME()` around `createForeign`.
- `stackTop` restored by offset inside `createForeign`.

The interpreter source is compiled twice, once plain and once with the line
hook, so both loops get the fix. The fork's suite passes (911 tests), with
and without ASan. pc's hook benchmark shows no difference beyond noise.

On the pc side, a VM test calls the real `fn_encode_lists` at 64 stack depths
in new fibers, on both the main-thread and worker backends. With the old wasm
it reported `through 0, at 2, through 8, at 10, through 56`. At those depths,
`Host.encodeLists` returned its receiver, the `Host` class, instead of the
encoded frame. A stale `RETURN` writes its result to the old stack, then hands
the caller the slot in the new stack that still holds the receiver. Any
generated binding that passes a list of strings could have hit this.

## Lessons

- If a value is checked after a call, that call can be what makes it
  correct. Test a stale-pointer bug by writing before anything can reload the
  pointer, and reading after.
- To test reallocation, make sure the block actually moves. A small block
  moves when it grows; a large one may be extended in place. Running under
  ASan settles it, since ASan's realloc always moves the block and poisons the
  old one.
- When code stops crashing after you avoid a call, find out why before you
  keep the workaround. Here the workaround was covering a bug that other code
  was still hitting.
