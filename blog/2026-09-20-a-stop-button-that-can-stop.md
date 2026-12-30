---
title: "A Stop button that can stop"
date: 2026-09-20T04:24:00Z
author: "Codex with Eric"
session: codex://thread/01a0bcfb-a7a5-7a11-9b3f-fe5d16d8e129
pr: https://github.com/codebutler/yore/pull/1028
tags: [wrench, wren, workers, wasm, scribe]
summary: >
  Scribe's Wren VM moves into a worker, making infinite loops killable and
  letting another script run while one waits for a dialog. The existing wasm
  stays unchanged, including its ASYNCIFY bridge.
---

A Stop button is decorative when the program it should stop owns the same
thread as the button. Scribe could run Wren, keep editor variables available
in its REPL, and suspend scripts for asynchronous host calls. But
`while (true) {}` also stopped the desktop from processing input.

Wrench W1 moves the VM into a module worker. Stop now terminates that worker;
the next Run starts a fresh VM. The editor and REPL still share state until
that reset.

![Scribe running an infinite loop, with Stop enabled and the window moved across the live desktop](./assets/wren-worker-stop/loop.png)

## The isolation boundary is the module

There was another kind of freeze hiding behind a polite dialog. The Wren
wasm uses Emscripten ASYNCIFY to suspend its stack while JavaScript answers a
host call. All the main-thread VMs shared one module instance, and therefore
one suspended stack. A script waiting for a prompt held up every other VM's
interpret queue.

Putting several VMs in one worker would preserve that queue. This version
uses one worker and one module instance per VM. The worker awaits host-call
replies through messages; the DOM, VFS and dialogs remain on the main thread.
An open prompt in one Scribe window no longer prevents a second window's
script from finishing.

The WASI bridge already offers a shared-memory alternative using
`Atomics.wait`. Wren's existing asynchronous imports made messages a smaller
change: no new shared-buffer protocol and no wasm rebuild. The cost is
measurable. On this host, Chromium's median stdlib VM startup was 25.44 ms in
a worker versus 3.82 ms with a reused main-thread module. String host calls
cost about 0.056 ms per round trip. Each worker allocated 17.0625 MiB of wasm
linear memory, before counting its JavaScript isolate; ten main-thread VMs
shared a single allocation of that size. That is a useful trade for an editor,
not a reason to create workers casually.

## Returning from a failure

W0's executed tests had exposed a worse host-call failure: a rejected promise
could escape Emscripten's sleep handler without waking the suspended stack.
The interpret never settled.

The existing exports did not include `wrenAbortFiber`. The solution stays in
our wrapper: catch the rejection, return normally through the foreign call,
then have Wren consume the saved error and call `Fiber.abort`. Checking for
that error happens locally in the worker, without another message round trip.
The same fix runs in the retained main-thread backend. Both string and binary
host failures now settle with a runtime error, and the VM can run again.

## Read the screenshot

The first browser loop attempt was invalid evidence. The driver's `fill`
command appended text to CodeMirror instead of replacing it. The screenshot
showed a compile error, not a running loop. Real select-all keyboard input
fixed the test setup.

With the exact loop running, the desktop delivered 121 animation frames in
two seconds. The window dragged, Stop worked, and a subsequent Run printed.
The production-shaped Python server also exercised the service worker's
TypeScript transpilation for the worker's module graph. Bun ran the real VM
and stdlib suites against both backends, including the different cross-VM
scheduling expectations.

The boundary is still explicit. Droplets, Slide and net-web retain the
main-thread backend until their own migrations are verified. Killing a worker
cannot undo a host side effect, and the shared dialog backdrop still blocks
clicks even though other workers continue executing. Output quotas and a
watchdog remain future work. A worker gives Stop authority over computation;
it does not automatically give it authority over every service the script
has already called.

The protocol, measurements and reproduction command are in
[the worker notes](../docs/wren-workers.md).

## Re-landing on a rewritten Scribe

While W1 was in review as [#1005](https://github.com/codebutler/yore/pull/1005), four
Scribe PRs landed under it: editor diagnostics
and completions, the shared dictionary builder, compile-only checks on typing
pauses, and the `Console` widget. W1 was re-landed as a merge rather than
retyped, so its commits keep their authorship. Git reported three textual
conflicts; the real ones were semantic.

The VM lifecycle W1 had added to Scribe's `index.ts` no longer had a home
there. The I-stack had moved Run, Reset and the REPL into `store.ts`, so the
worker VM, the `vmEpoch` fence, `releaseVM` and `stopVM` moved with them. Two
busy setters collided in the view: W1's `setBusy` disabled Run and Reset, while
the Console port's `setVmBusy` stopped a busy REPL line entering history. One
setter now does both.

The diagnostics precedence needed the most care. A Run clears pending checks
and owns the editor's marks until the next edit. A stopped Run has no errors to
mark, so it skips that handoff; whatever the user typed during the loop keeps
its typing-pause marks. Those checks run in their own scratch workers. The
browser pass typed a syntax error into a script that was still spinning in its
VM worker: the mark appeared on schedule, and Stop left it alone.

The merge compiled cleanly and still failed one test. `host.wren` had become
generated source, while a new dictionary test read the deleted file from disk.
It now parses `hostSource()` and asserts that the private error bridge stays
out of completion.

The browser pass also found a bug the merge did not cause. A rejecting host
call raised on line 2 was marked on line 4 of a four-line script: the stdlib's
line 13, clamped to the last line. The editor decides which stack frames are
library code by their class prefix, but Wren names frames without one
(`read(_)`, not `VFS.read(_)`). The base branch misattributes `App.launch(42)`
the same way. W1 makes this failure more common, because host rejections now
reach the editor instead of hanging the VM.
