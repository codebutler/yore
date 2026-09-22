# macOS helper host — phase 1

Status: **partial M1 feasibility evidence**, not a desktop host completion claim.

The selected direction is an AppKit bundle-main helper that supervises an exact
bundled Bun child. AppKit stays on the helper process main thread; phase-1 IPC
runs on a helper worker thread; Bun polls an AppKit-free Node-API addon. This
structurally isolates Bun from a future AppKit live resize/drag tracking loop.
The checkpointed in-process host remains comparison evidence only.

The same private helper/addon binaries now also contain a separately selected
protocol-v2 **pattern mode**. That mode proves helper-owned `MAP_SHARED` pixel
pools, addon copy/publication, two-generation retirement, and process cleanup.
It still creates no AppKit window or view and is not the phase-2 presentation
or Calculator milestone.

Phase 1 intentionally has no `NSWindow`, pixels, renderer integration, input,
IME, clipboard, drag/drop, or accessibility schema. Existing editing and
accessibility contracts remain requirements; they are not replaced by a generic
message bus or frozen prematurely here.

## Closed phase-1 contract

The stream header is 40 bytes serialized field-by-field in little-endian order,
never a packed C++ struct:

| Offset | Bytes | Value |
| ---: | ---: | --- |
| 0 | 4 | magic `YORE` |
| 4 | 2 | version `1` |
| 6 | 2 | finite message kind |
| 8 | 2 | header size `40` |
| 10 | 2 | zero flags |
| 12 | 4 | payload length |
| 16 | 8 | nonzero session |
| 24 | 8 | nonzero generation |
| 32 | 8 | increasing sequence |

The only kinds are `Hello`, `HelloAck`, `Heartbeat`, `ShutdownRequest`,
`ShutdownAck`, and `ProtocolError`, each with one exact fixed payload size. The
maximum payload is 256 bytes. Read buffering is capped at 16 KiB; writes are
capped at 64 frames and 16 KiB; each flush makes at most 128 syscalls. The
helper requests `POLLOUT` only while bytes are queued and bounds interrupted
poll retries.

Descriptor 3 is an inherited implementation detail, never returned to JS. The
addon accepts one process-wide claim only, on the Bun main thread, after checking
the private launch marker and a connected local stream socket. It duplicates
the endpoint with `F_DUPFD_CLOEXEC`, closes descriptor 3, and registers a
per-`napi_env` cleanup hook. Repeated opens and worker contention are rejected
before touching any possibly reused descriptor. `Hello` also binds the helper
PID to `getppid()` and the child PID to `getpid()`. Heartbeats cannot precede
`HelloAck`, and `HelloAck` cannot repeat.

Malformed, stale, truncated, or out-of-order input poisons and closes the
transport. Reads and decoding are interleaved under fixed budgets. Only a
drained read-side EOF establishes inbound completion: write-side `EPIPE`, child
exit, or a valid `ShutdownAck` cannot hide buffered or trailing invalid bytes.
After read EOF the helper stops polling the HUP socket and performs bounded
child reap/termination waits.

## Reproduction and evidence

Run on the recorded Apple-silicon macOS toolchain:

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-helper-phase1.mjs
/opt/homebrew/bin/bun scripts/native/package-macos-helper-phase1.mjs
/opt/homebrew/bin/bun scripts/native/probe-macos-helper-phase1.mjs
```

Outputs are under `/private/tmp/yore-native-helper-phase1`:

- `build.json`: exact compiler commands, source/output SHA-256 values,
  toolchain, dependencies, and protocol-test result.
- `package.json`: bundled Bun/helper/addon hash equality and positive dynamic
  dependency classification.
- `phase1-probe.json`: fresh-process lifecycle and watchdog evidence.

The 2026-09-20 verified run recorded 199 native assertions. They cover exact
bytes/endian, malformed and stale correlation, fragmentation, read/write caps,
bounded final bursts with malformed tails, ack-plus-EOF draining, truncated EOF,
quiet input-only polling, low-numbered descriptor collisions, and exec
close-on-exec behavior while the exec child remains alive.

The direct bundled-main integration run verified:

- 50 Bun heartbeats followed by acknowledged shutdown, read EOF, environment
  cleanup, exit 0, and no remaining helper/child;
- helper-process CPU ratio `0.0151` and supervisor rate `112.6/s` over 1199 ms;
- explicit EOF while Bun deliberately stayed alive another 510 ms, with no HUP
  spin (`0.0167` CPU ratio, `99.1/s` supervisor rate);
- a real low-descriptor launch (stdin closed) completing normally;
- post-handshake child `SIGKILL` classified as child crash, reaped with status 9;
- post-handshake helper `SIGKILL` observed by Bun as parent EOF; Bun wrote
  evidence, disposed, exited, and did not remain orphaned;
- repeated-open descriptor 3 was reused by `/dev/null` and remained intact,
  worker open was rejected, actual `FD_CLOEXEC` was set, and pre-ack/repeated-ack
  ordering checks were rejected.

Every scenario has one external 10-second lifetime, with an 8.5-second stage
budget that reserves cleanup time. READY, direct-child queries, evidence reads
and polling, process exit, pipe EOF, orphan checks, and cleanup are all bounded
by that lifetime. Helper ownership is always anchored to the spawned process
handle. A reported helper PID must equal that handle's PID, and a reported child
PID is accepted only after `/usr/bin/pgrep -P` observes it as the helper's direct
child. Cleanup never signals unvalidated wire-reported PIDs; before READY it can
only signal the process handle and children independently discovered beneath it.

Cleanup completion is observed rather than inferred from signal delivery. The
harness records the helper exit code, waits until every validated/discovered
child PID is gone, requires natural stdout/stderr EOF, and records elapsed
cleanup and child-death time. Reader cancellation is lifetime-bounded but does
not turn missing natural EOF into success. Any cleanup-stage error leaves the
scenario registered with `cleanup-failed` evidence instead of releasing
ownership.

Two focused fault classes also passed. Eight malformed READY iterations per run
correctly identified the spawned helper but reported an unrelated sentinel as
its child: direct-child validation rejected each one, measured cleanup removed
the actual fixture helper/child, natural pipe EOF occurred, and the sentinel
remained alive. Five complete runs exercised 40 such cleanup races without an
error. A second scenario completed
process exit and pipe EOF, then injected an acceptance failure: the scenario was
still registered as owned, measured cleanup ran, and the sentinel again remained
alive. The package is an unsigned local feasibility bundle launched by its main
executable; LaunchServices/Finder, signing, notarization, update, and
clean-machine release gates remain open.

## Boundary still open

The earlier native-synthetic `performWindowDragWithEvent:` call returned
immediately and is not a live drag/resize proxy. No physical input or live
tracking gate has passed. The AppKit surface/presentation slice still requires
separate review, and later locality design must keep native IME/accessibility
in the AppKit process without moving desktop activation, modality, or other
semantic policy below the existing platform layer.

## Phase-2 pattern integration (partial slice 2)

Run:

```sh
/opt/homebrew/bin/bun scripts/native/build-macos-helper-phase2-pattern.mjs
/opt/homebrew/bin/bun scripts/native/package-macos-helper-phase2-pattern.mjs
/opt/homebrew/bin/bun scripts/native/probe-macos-helper-phase2-pattern.mjs
```

Protocol v2 has a compile-time rule table only: the six reviewed
launch/heartbeat/shutdown values plus `SurfaceOffer`, `SurfaceAccept`,
`SurfaceReject`, `FrameCommit`, `FrameRelease`, `RetireRequest`, `RetireReady`,
`SurfaceRetire`, and `SurfaceReleased`. There is no runtime registration or
generic command route. JavaScript receives copied metadata and checksum/status
values only; file descriptors, mapping addresses, and native objects remain in
the addon.

The helper creates three mode-0600 regular backing objects per generation,
marks each original descriptor close-on-exec, and unlinks each name directly
after `mkstemp`, before sizing or mapping with checked layout arithmetic. The
unavoidable interval between creation and unlink is not claimed crash-proof;
the watchdog measures named-file deltas. The helper transfers only
close-on-exec duplicates.
The addon validates and adopts all three descriptors as one operation, maps
them `MAP_SHARED`, and closes the descriptors after mapping; the helper closes
its originals after `SurfaceAccept`. Both sides cap all current, pending, and
retiring records at two generations/96 MiB. Unmap precedes `SurfaceReleased`;
the helper keeps its pool until that acknowledgement.

`commitPattern(generation, sequence)` is deliberately probe-specific. It
chooses a free private slot, copies deterministic BGRA bytes including defined
row padding, release-publishes the sequence, and transactionally queues the
commit. The helper acquire-validates the header and independently recomputes
the FNV-1a checksum over mapped bytes. The three-slot fixture fills every slot,
observes immediate backpressure, processes releases, and proves the retry is
accepted. Every accepted frame receives exactly one release.

The verified run records 60 mapping unit assertions under ASan/UBSan and 20
repeats, while preserving the 199 v1 protocol and 254 transport-core
assertions. Three normal subprocess runs plus explicit-dispose terminal hold,
child `SIGKILL`, and helper `SIGKILL` scenarios run under a 10-second external
watchdog. Each normal run verified eight checksummed frames, two backpressure
retries, eight releases, two generations, zero checksum mismatches, and zero
final mappings. Crash cases left no owned process and created no additional
named backing file relative to the pre-probe snapshot. Three named files from
the deliberately failed pre-fix watchdog run remain preserved in `/private/tmp`
under the no-deletion instruction; new pools unlink their names immediately
after `mkstemp`, so the verified helper-crash run added none. Private injected
N-API failure cases also prove that result allocation fails before a slot lease,
while any response-property failure after accepted publication poisons and
closes the transport so JavaScript cannot retry ambiguously.
Evidence is written under `/private/tmp/yore-native-helper-phase2-pattern/` as
`build.json`, `package.json`, and `probe.json`.

This evidence is AppKit-surface-free. It proves neither a visible native
window, CanvasKit presentation, real backing scale, physical input, IME,
VoiceOver, nor renderer integration. Those remain later reviewed slices.
