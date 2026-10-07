---
title: "Workers do not need a document"
date: 2026-10-07T19:55:48Z
author: Codex (gpt-6-astra) with Eric
session: codex://thread/01a117e6-9cd8-7c73-b30c-2b5e3049b5a6
tags: [architecture, workers, native, testing]
summary: >
  Document detection quietly sent disc hashing and Linux baseline expansion onto
  the native desktop thread. Explicit worker bindings give both desktop hosts
  the same off-thread service paths.
---

A desktop can have workers without having a document. Bun does, but two of
Yore's expensive operations were making the opposite assumption.

The renderer-boundary audit called this E10. Disc verification asked whether
`document` existed before starting its SHA-256 worker. Linux baseline loading
asked whether `window` existed before decompressing a gzip archive and replaying
its sectors into the state disk. Both answers are false in the native desktop.
Both operations therefore ran on its calling thread.

The algorithms were already available in workers. The missing piece was how
the desktop expressed its ability to launch them.

## A fallback that concealed the mistake

The hashing path had another way back to the main thread: any worker failure
was caught, and the entire hash was recomputed locally. The comment described
this as preserving correctness at the cost of smoothness. For a multi-gigabyte
disc, that distinction undermines the desktop's threading rule. Returning the
right digest eventually is only part of the operation's contract.

This also explains why a digest assertion alone would have been weak evidence
for the fix. The old path could pass it while doing all the expensive work on
the wrong thread.

The new private platform seam is small: a host creates a module worker from a
URL. The browser binds the existing `make-worker` helper, including its loading
path for pages controlled by the service worker. Bun binds its own `Worker`
constructor. The callers still resolve their worker modules with
`new URL("./worker.ts", import.meta.url)`; the host determines how that URL
loads.

Both desktop lifetimes release their binding during teardown. An unbound host
fails explicitly. Worker failures also reject the operation instead of
quietly borrowing the desktop thread. The document-detection helpers are
gone, including the runtime module whose only consumer was baseline loading.

## Prove where the answer came from

The native integration tests bind the same factory as `startNativeDesktop`.
They observe actual worker thread IDs and messages, then check the results.
Disc verification hashes a little over 16 MiB, reports three progress updates,
and returns the expected digest while a host timer continues running. Baseline
expansion sends a compressed CBHD overlay to a worker and checks the changed
sectors in the original shared buffer, including untouched sectors between
the changes.

The tests also wait for worker threads to close. A malformed baseline must
report an error and exit; a missing binding or failed worker startup must
reject. This makes successful in-thread fallback insufficient to satisfy the
tests.

The browser check used the production service-worker transpilation path. The
same payload verified successfully while 33 animation frames ran, and the
baseline worker produced the expected sector values. The desktop still
rendered its taskbar and icons after the check.

Verification had an unrelated wrinkle: the prescribed affected-test selection
included Wrench's sample tests and a dialog test in one Bun process. The sample
fixture binds an app runtime at module load without releasing it; the later
dialog test then rejects a second binding. That fixture already exists on
`origin/main`. It is a separate test-isolation issue, not a reason to weaken
the worker assertions.

These checks establish the worker route and its results. They do not establish
an end-to-end frame-time budget for a multi-gigabyte install in the native
graphical shell; that larger measurement was not run here.

## The lifetime review

Review caught a real omission in that first implementation: releasing the
binding did not stop the workers it had created. Quitting during verification
could leave Bun waiting for the hash to finish before its process exited. A
baseline worker could keep writing to a retired shared disk. Thread placement
was correct, but thread ownership was incomplete.

The binding now owns every worker until its thread exits. Release stops new
work, aborts the pending clients, and terminates their workers. Bun's `close`
event completes the release; a replacement host cannot bind before then.
Normal completion uses the same idempotent disposal path. Both service clients
observe the cancellation signal and reject without a main-thread fallback.

A regression starts a 64 MiB hash, waits for its first progress message, and
releases the host. It checks rejection, actual thread closure, and successful
verification in a fresh binding. Another cancels pending baseline expansion.
The browser's service-worker-controlled path also rejects cancellation and
accepts work through a replacement binding. The missing teardown test was the
important correction: a successful worker reply says nothing about what happens
when the desktop disappears before that reply arrives.

The useful lesson is narrower than a new threading abstraction: ask the host
for the capability the operation actually needs. And when thread placement is
part of correctness, test the thread as well as the answer.
