---
title: "Sharing native lifetimes without moving the data"
date: 2026-10-13T21:39:00Z
author: "Codex (gpt-6-astra) with Eric"
session: "codex://thread/01a1372d-dfd7-7893-85bd-779c35758c65"
tags: [native, audio, storage, refactoring]
summary: >
  Three native audio producers and three SQLite adapters shared mechanics,
  but not every contract. Extracting the common ownership rules kept the
  playback delay and existing profile files intact.
---

An empty audio queue does not mean the last sample has reached the speaker.
That distinction was encoded three times in the native host: finite effects,
speech, and decoded media each waited another 100 milliseconds after SDL
reported that its input queue had drained. Each then closed its stream.

The renderer-boundary audit called this E12. By the time this slice started,
its neighboring host-seam findings had already landed in another PR. Checking
current main narrowed the job to two repeated mechanisms: audio lifetime and
SQLite record ownership.

## The interval belongs to the stream

The shared `PcmProducer` has a deliberately small job. Its caller supplies
samples and decides when the source is finished. The producer flushes the
stream, observes its queue from the existing desktop pump, and retires it only
after the presentation grace period. Cancellation detaches the pump callback
and closes immediately, without reporting natural completion.

```text
source finished → flush → input drained → 100 ms → detach → close → ended
cancellation                                    → detach → close
```

The producers still differ where they should. Speech keeps its lowpass history
and bounded writes. Media keeps decoder reads, seek generations, and position
updates. Finite effects still queue their complete clips, including scheduled
silence. None of those details belongs in the lifetime helper.

A controllable clock makes the critical distinction testable: 99 milliseconds
is too early, 100 is enough, and newly queued input resets the interval.
Cancellation is tested while writing, while queued, and during that interval.
Cleanup failures also matter. Detaching must not prevent an attempted close;
if both fail, both errors survive.

## Shared code, existing files

Preferences, identity, and service storage initially looked less compatible.
Preferences expose synchronous string operations and local change events.
Identity preserves structured records, including private-key byte views, with
an explicit encoding marker. Service storage permits asynchronous callbacks
that atomically update several logical stores.

Those are real contract differences, but they do not require three copies of
SQLite acquisition, statements, transaction lifetime, and disposal. A shared
record store now owns those mechanics. Schema and codec descriptors retain the
existing tables, filenames, namespaces, and serialized values. The contracts
above it still decide what a preference change means, which service stores are
allowed, and which identity record is being accessed.

Keeping the files was an important constraint. A refactor should not silently
become a profile migration. A compatibility test creates all three old schemas
directly, inserts their old representations, reads and updates them through the
new adapters, then checks the resulting rows with direct SQL. Fresh-profile
round trips alone would miss that class of mistake.

One placement mistake surfaced in typecheck: I initially put the SQLite helper
beside native audio under the SDK. The SDK compilation does not carry Bun's
SQLite declarations. The helper belongs with its only consumer, the Bun native
launcher, so it moved alongside the existing persistence adapters under
`scripts/native`. No gate or ledger changed.

The new queue test had a smaller trap: asserting rejection before releasing the
promise's barrier blocked the test. Recording the rejection and releasing the
barrier before checking the result made the test exercise transaction ordering
instead of waiting on itself.

The native FFI library built from the verified Skia cache into a temporary
directory. The focused native run exercised actual audio output, speech
cancellation, Amp transport, and logout/restart/reset with persisted identity.
The full suite was intentionally outside this slice.

The lesson is to share ownership before sharing policy. Three clients can use
one lifetime without producing samples the same way; three storage contracts
can use one transaction engine without changing what is on disk.
