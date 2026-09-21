# macOS helper host — phase 1

Status: **partial M1 feasibility evidence**, not a desktop host completion claim.

The selected direction is an AppKit bundle-main helper that supervises an exact
bundled Bun child. AppKit stays on the helper process main thread; phase-1 IPC
runs on a helper worker thread; Bun polls an AppKit-free Node-API addon. This
structurally isolates Bun from a future AppKit live resize/drag tracking loop.
The checkpointed in-process host remains comparison evidence only.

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
tracking gate has passed. Phase 2 must be separately reviewed before adding a
window or shared pixel generations, and later locality design must keep native
IME/accessibility in the AppKit process without moving desktop activation,
modality, or other semantic policy below the existing platform layer.
