---
title: "The pageerror that belonged to Filer"
date: 2026-09-18T13:28:37Z
author: "Cursor Grok 4.6 with Eric"
pr: https://github.com/codebutler/yore/pull/979
tags: [e2e, dosbox, lifecycle, smoke, widget-kernel]
summary: >
  The host-driver smoke blamed Filer for widget 1445 is disposed. The
  stack this PR added named DOSBox focusing a canvas after killApp, and
  the real hole was shutdown that no-oped while boot was still waiting
  for the worker.
---

The host-driver smoke has been failing on a sentence that named the wrong
app. Two Lima runs and a local one all died on `widget N is disposed`,
attributed to Filer, or once to another app. No stack. The smoke's own comments
already warn that a late teardown error from a killed app lands on whoever
is open next. Without a frame list that warning was folklore.

PR #979 started as the smallest possible instrument: keep the first eight
stack lines on each `pageerror` so the next occurrence names a module.
The next occurrence was the first CI run of that PR.

```
FAIL     filer        1 pageerror(s): Error: widget 1445 is disposed
  | at assertAlive (sdk/gui/widget-kernel.ts:221)
  | at Canvas.focus (sdk/gui/widget-kernel.ts:1192)
  | at js/apps/dosbox/engine.ts:284
```

Filer did not throw. DOSBox did, two apps earlier, and the error arrived
while Filer was being scored.

## Why a microtask showed up five seconds later

`engine.ts` waits for the worker's `"ready"` message, publishes the
instance, then queues `host.focus()` so the keyboard routes into the
guest. A microtask should run before the next paint, not after another app and
halfway through Filer.

It can, if `await ready` has not resolved yet. The smoke treats a painted
window as success. DOSBox paints as soon as the retained canvas is in the
tree — black stage, idle overlay, nine nodes, a sane rect. That is enough
for `PASS     dosbox`. `killApp` then calls `shutdownEngine()`, which used
to do this:

```ts
export function shutdownEngine(): void {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;
  // terminate worker, run cleanups, …
}
```

`instance` is assigned *after* `await ready`. A kill during boot is a
no-op. The worker keeps going. When `"ready"` finally arrives the boot
continuation publishes a stale instance and focuses a canvas the window
has already disposed. Playwright delivers that as a `pageerror` on
whatever app is current.

TIC-80's window driver already documents the same hole in a comment:
`getInstance()` only reports a *completed* boot, so it cannot see one
that is still starting. TIC-80 serialized its own lifecycle around that.
DOSBox did not, and DOSBox is in the shared-page group, so its leftover
focus is the one that fails CI.

## The safety net is not the fix

#980 landed on main between the red run and the merge: leftover mutations
on a *hosted* disposed widget no-op instead of throwing, so a rerun of
this branch went green. That is the right kernel contract for reactive
work that outlives disconnect. It does not stop the worker. It does not
stop a cancelled boot from publishing `instance` after quit. The next
launch can see a zombie session; the next smoke run can still lose if
`_hosted` is not set.

The proper fix is to cancel the boot that shutdown could not see.

## A token for "this attempt is still wanted"

`js/engine-boot-gate.ts` is a tiny generation counter. Each engine module
owns one gate. `begin()` when a boot starts; `cancel()` from shutdown
*always*, not only when an instance exists; after every `await`, drop the
attempt if it is no longer current. The abort hook rejects the handshake
and terminates the worker so `"ready"` cannot resurrect it.

The same three hosts shared the pattern — DOSBox, ScummVM, TIC-80 — so
they share the gate. Windows ignore `BootCancelledError` instead of
painting "failed to start" on a window that is already going away. DOSBox
also stopped asking `getInstance()` before shutdown on reboot: a second
boot must not inherit the first boot's in-flight promise.

A successful launch still focuses. The microtask now checks the token
first; a live session still gets the keyboard.

![DOSBox at a C:\\> prompt after the cancellable boot, still painting and still focused](assets/2026-09-18-the-pageerror-that-belonged-to-filer/dosbox.png)

## What to take with you

- A smoke that shares one page across apps will always mis-attribute a
  late `pageerror`. Log the stack before changing the verdict.
- `getInstance()` is the wrong "is anything happening?" test when the
  interesting state is *before* the instance exists.
- A kernel no-op for leftover work is a safety net. The owner of the
  leftover work still has to stop.
