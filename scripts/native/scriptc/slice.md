# Desktop/Calc slice: S.1 and S.2 boundaries

**Issue:** #2266

The slice now has a separate entry, `slice-session.ts`, for the real desktop
shell and Calc's installed Wrench app. It is **not yet a compiled or runnable
scriptc desktop**. Its default host binding throws
`unavailable: native desktop host bindings on scriptc`; workers, native
rendering/input, profile storage, and Wasmtime are S.3/S.4 work.

`desktop-composition.ts` constructs the shared runtime, retained boot curtain,
and boot sequence. Bun's `desktop.ts` still supplies its complete host bindings,
event pump, app table, engine table, and background services. The browser's
existing `desktop-runtime.ts` API retains the same full-desktop defaults.
The underlying runtime and widget-service composition now accept those choices
explicitly, without importing their implementations.

Calc is a `.wap`, not a TypeScript app manifest. `shell/native-app-table.ts`
therefore supplies one bundled WAP and an empty native manifest table. Its
exclusion table accounts for every full-desktop native manifest. The existing
installed-app provider reads the actual Calc file and registers `calc` through
the usual Wren runtime. There is no duplicate calculator implementation.
The slice offers no background services or embedded engines; requesting an
engine or web-content session throws a named unavailable error.

## Gates

```sh
bun test shell/native-app-table.test.ts \
  scripts/native/scriptc/entry-graph.test.mjs \
  scripts/native/scriptc/slice-session.test.ts
bun run native:scriptc:coverage
```

Coverage defaults to the slice and uses `slice-coverage-baseline.json`.
The original full-desktop baseline remains separate:

```sh
bun run native:scriptc:coverage scripts/native/desktop-session.ts
```

The graph test checks both the Bun metafile and source import specifiers.
Source scanning matters: Bun rewrites `node:v8` itself and synthesizes
`bun:wrap` edges for vendor glue; neither can be classified reliably from the
metafile alone. The slice must reach shared boot and the Wren runtime while
excluding the full app/WAP/engine tables, Bun imports, `node:v8`, the Bun
host entry, and `sdk/system/kernel/futex.ts`.

Measured against `0702299fa` with the same Bun toolchain:

| Graph | Modules | `apps/` modules | Vendor modules |
| --- | ---: | ---: | ---: |
| Full native session | 2,904 | 556 | 53 |
| Slice session | 1,849 | 2 | 44 |

The two remaining `apps/` modules are Wrench sample metadata used by system
defaults. Shared toolkit and Wren bindings still reach several services the
Calc scenario does not exercise; filtering the installed app set does not
remove every browser-facing type dependency.

## Initial integrated S.2 baseline (2026-11-05)

The combined host boundaries on main `fa04a1c14` measure **50 SC0001 preflight
diagnostics** with pinned scriptc `dbfc88bf8d66`. That checkpoint recorded
this result; the combined follow-up below is the current ratchet. The ambient-types edit loop reports **99 diagnostics**;
it remains a different measure. Lowering has not started. The Bun runtime
import graph contains **1,605 modules**, including two app metadata modules
and 16 vendor modules.

This combines the typed worker, media/runtime bundle, audio, text PDF, Program
installer, optional boot-service and generated-binding source boundaries. It
retains main's async Wren dispatch; the pending synchronous dispatch/compiler
work is not included. Browser and Bun roots still bind the real full services.
The slice supplies no optional boot services and selects real core/toolkit/
Program Wren adapters. Missing capabilities fail explicitly.

The remaining compiler areas are filesystem 12, GUI internals 10, YoreNet 6,
canvas 4, legacy worker factory 4, speech 4, renderer 2, app workers 2, and one
each in audio assets, drawing, network host, Wren watchdog, Wren worker client
and Run dialog. Worker/browser transport types, canvas/image values, networking
and animation scheduling still need portable boundaries. S.2 remains open;
S.3/S.4 native worker, Wasmtime, storage, rendering/input and asset realization
are not established by this measurement.

The sections below retain the individual branch measurements and verification
history. They are not cumulative or current integrated diagnostic counts.

## Combined worker and service follow-up (2026-11-05)

On the editor/Mail/Run base, the combined network-status, file-magic,
speech-synthesis and portable icon changes measure **23 SC0001 preflight
diagnostics**, down from 34, with pinned scriptc `dbfc88bf8d66`. No diagnostic
category increases. That checkpoint recorded this combined measurement;
the separate branch counts below are historical, not additive estimates.

All four repository gates pass on the combined tree. The complete isolated
full suite passes **14,706 tests**, with 136 skipped and zero failures. Lowering
has not started; native desktop bindings remain unimplemented. The browser/Bun proofs below establish preserved behavior,
not a compiled desktop or scriptc worker implementation.

## ZIP and app-worker transport integration (2026-11-05)

On combined services `0d83e3e68`, the typed transfer-ZIP and app-worker client
changes measure **20 SC0001 preflight diagnostics**, down from 23, with the
same pinned scriptc `dbfc88bf8d66`. No diagnostic category increases. The
checked-in slice ratchet records this actual integrated measurement. Lowering
has not started; this is not a scriptc worker implementation or native desktop.

Both checkpoints applied without conflicts. Browser, Bun/test and nested-app
factory files are identical to their independently verified checkpoints. The
existing ZIP/Archiver and Tips before/after proofs below therefore remain the
affected-behavior evidence for these concrete roots. The shared graph excludes
the thread constructors through the service factories, while other legacy
worker clients still reach `make-worker.ts`.

All four gates pass on this integrated tree. The full suite, run with one worker
across all four shards, passes **14,740 tests**, with 136 skipped and zero
failures. The shared graph assertions and real Bun worker lifecycle tests run
inside that suite; the separate focused app/HMR/mailbox/ownership run passes 58
tests and the unchanged app baseline passes 26.

## Explicit audio-asset reader ownership (2026-11-05)

On ZIP/app integration `d94dcdc06`, actual pinned scriptc `dbfc88bf8d66`
coverage measures **19 SC0001 preflight diagnostics**, down from 20, with no
category increases. The slice ratchet records that measurement; lowering has
not started. This branch does not include the separately verified mesh cut.
All four gates pass; the one-worker full suite finishes all four shards with
**14,751 passing tests**, 136 skipped and zero failures.

Shared audio reads now require a bound reader. Browser bootstrap and each app
worker own the existing fetch realization; native desktop and audio graph workers
retain their repository-aware reader and cancellation policies. The original
`Request` reaches fetch intact, including its method, headers, body and inherited
signal; an explicitly supplied signal still overrides the inherited signal.
Shared code returns an independently owned exact-span buffer. Releasing a reader
prevents new reads without revoking an accepted read, and an old release cannot
clear a later binding of the same function. An unbound realm reports
`unavailable: audio asset reader` instead of silently selecting fetch.

Real HTTP tests cover Request fields, encoded URLs, inherited and explicit
cancellation, data/blob reads and HTTP failures. Native reader tests retain
checkout resolution and confinement. Real app workers read HTTP/data assets and
release their reader after both successful and throwing quit. The focused run,
including unchanged native graph cancellation and retirement tests, passes 51
tests with 217 assertions.

Browser before/after Amp playback uses an actual Play gesture and loads the same
28,478-byte MIDI and 8,421,232-byte GeneralUser SoundFont, both HTTP 200. Both
inspected screenshots were taken after intentionally pressing Stop, with audio
muted: they show the full desktop, transport, playlist, visualization and
sequencer after loading, not ongoing or audible browser playback. Playlist
enumeration and clocks differ. Native Amp before/after
also loads MIDI and SoundFont through the existing SDL/FluidSynth path, exercises
Hybrid and reopen, and exits with zero remaining native/audio resources. These
prove the browser/Bun bindings, not a scriptc audio implementation.

## S.2 follow-up

The initial S.1 baseline from pinned scriptc `dbfc88bf8d66` was **190 SC0001
preflight diagnostics**. Lowering had not started. The current baseline is
described below.
The ambient-types fast check reports 246 diagnostics in 7.1 seconds, including
knock-on errors scriptc filters; it is a useful edit loop, not the ratchet.

The compiler's largest areas are filesystem 44; platform vendors 34; platform
audio 21; Nostr 14; GUI internals 10; packages 10. The missing names include Worker
(23 including suggested-name errors), document (12), location (10), several
audio node types, and compression streams. There are also 22 implicit-any
parameter errors. S.2 should move browser implementations behind host seams
and tighten these contracts; adding DOM declarations would hide the boundary
instead of fixing it. S.3 then supplies the reachable worker hosts.

## S.2: compression and filesystem type boundaries

This step reduced the ratchet to **152 preflight diagnostics**, down from 190. The fast
ambient-types check is 208, down from 246. These remain different measures.

Shared tile compression, PNG encoding and version chunks now use a byte-level
`CompressionHost`. Browser and Bun entry points bind the same stream-based
implementation, including each compression worker and the Bun test realm.
Bounded inflation checks the size while reading, before assembling output.
The scriptc slice still has no compression binding and refuses a request with
a named unavailable error; optional tile compression retains its null fallback.
The native zlib adapter remains S.4 work, including its bounded-inflate support.

The history policy now imports `UserRecord` directly from `file-records.ts`.
Its former type-only import through `user-fs.ts` pulled the IndexedDB adapter
into TypeScript's graph even though that browser code was absent at runtime.
The record type and browser storage behavior are unchanged.

Validation: lint, format and typecheck pass; all four test shards pass
(14,556 tests, zero failures). Targeted tests cover both compression formats,
subarrays, empty output, malformed input, output limits, version chunks and
worker-generated PNGs. In Chromium, version bytes and desktop tiles round-trip
exactly, oversized inflation is refused and a generated PNG decodes as 16×16.

## S.2: explicit media and runtime-bundle hosts

This step reduced the pinned ratchet to **147 preflight diagnostics**, down from 152.
Shared audio media no longer imports a browser transport by default, and the
vendor bundle seam no longer falls back to creating a script element.
Unbound capabilities report named unavailable errors. Browser startup binds
the existing media transport and classic-script loader; native desktop and
native audio graph workers retain their own real loaders. Browser bundle
loads still cache both successful and rejected promises by URL.

The entry-graph check excludes both browser implementations from the slice.
Targeted checks cover media replacement/retirement, Skia playback, unbound
capabilities and binding lifetimes. Browser verification loaded the real MIDI
vendor bundle, reused successful and rejected load promises, and decoded and
played a 0.1-second WAV through the bound media transport.
All four repository gates pass (14,558 tests); one unrelated watchdog timeout
passed the suite's automatic serial retry.

## S.2: explicit audio graph and MIDI synth hosts

On the audio boundary branch, the pinned ratchet was **122 preflight diagnostics**, down from 147,
with scriptc `dbfc88bf8d66`. Lowering has not started. The slice graph now
excludes both the Web Audio implementation and FluidSynth; no browser types
or import-ledger exceptions were added to make the check pass.

Shared audio operations use a value-only graph contract. Browser startup and
the native graph worker explicitly bind the existing Web Audio implementation.
The native PCM host still takes precedence, and master volume is remembered
before graph creation. Native graph tasks retain unity graph gain after task
creation so the output host applies master volume exactly once. Browser, Bun
native desktop and native graph workers bind the real MIDI synth factory.
Unused graph and synth capabilities remain explicitly unbound in the scriptc
slice rather than acquiring a browser fallback.

Constructing a graph player, stream, Mix or DAC bus remains lazy. Closing an
unused player never acquires a graph, and a closed player cannot restart.
Browser streams retain their distinct close-and-reopen behavior. Mix and DAC
queries, silent tones and reuse after destruction preserve their existing
contracts. This also keeps frame-only classic Mac rendering independent of an
audio binding.

All four repository gates pass, including 14,567 tests with zero failures.
Focused lifecycle, host selection, synth and native graph checks pass (25 tests).
The graph worker test verifies unity graph output with master volume applied
by the native output host. Real Chromium verification exercised gain/mute,
tone analysis, WAV playback, player close, stream reopen and a FluidSynth
SoundFont note. Calc still displays `5` after actual `2 + 3 =` input.

## S.2: text PDF export

On the PDF boundary branch, the ratchet was **128 preflight diagnostics**, down from 152 after
moving the shared document service's text-PDF export behind `PdfExportHost`.
The fast check is 184, down from 208. Browser and Bun bind the existing jsPDF
exporter lazily; the scriptc slice refuses this unused capability explicitly.
Its graph no longer imports the DOM rasterization helpers or their vendor
bundle merely to describe a document export operation.

The host adapter produces the same selectable, paginated PDF. A Chromium
check generated 100 numbered lines through the host, reopened the PDF with
the actual browser PDF engine, and read the first and last lines across three
pages. Graph tests also keep the browser PDF and compression adapters out of
the slice.

## Typed worker boundary (partial S.2/S.3)

Wren VM and TypeScript painter clients now use `HostWorker<Out, In>` and
service-owned factories. `shell/desktop-worker-factories.ts` assembles their
closed protocol map; browser and Bun roots bind literal worker-entry closures.
The generic platform transport imports no Wren protocol. Wren's implementation
receives a typed `WorkerScope`; its browser/Bun entry binds that scope and wasm.

Ownership cancels clients immediately, waits for real Bun thread exit, and
prevents rebinding while teardown is pending. A failure in one termination does
not skip waiting for the other threads. Preloaded test hosts retain ownership
across a native desktop session. Byte transfers stay typed; renderer canvas and
frame-port transfers remain private to the web-worker adapter.

The pinned compiler builds and runs
`probes/typed-worker-service/main.ts`, which imports the **actual** ownership
implementation and selects both literal factories through a runtime id. The
output matches `expected.txt`. This proves that factory/ownership shape; it does
not compile the Wren wasm runtime or painter program loader.

Against the S.1 head, the ambient-types edit loop falls from **246 to 243**
diagnostics (one missing Worker and two implicit handler parameters removed).
The worker-only branch retained the initial 190-site full compiler baseline.
The slice has no scriptc worker binding and refuses an attempted Wren/painter
spawn explicitly. Layout, raster, and other workers still use the legacy URL
factory paths; those migrations and scriptc worker_threads realization remain
open. Painter program URLs still load dynamically in the browser/Bun entry.

Verification includes transferred byte buffers, listener unsubscribe, natural
exit, reentrant disposal, delayed/failing termination, Wren crash/infinite-loop
termination, and painter module-load failures. Agent-browser exercised a real
OffscreenCanvas attachment: the caller's canvas detached, the worker painted red,
and its readback returned RGBA `[255, 0, 0, 255]`. Browser and native Calc input
`2 + 3 =` still produces `5`; the native preload regression also starts Calc and
preserves the test realm's host binding after session shutdown.

## Editor worker boundary

Bidi, indentation, syntax, search, and rich-text clients use protocol-specific
`OwnedHostWorker` services. Their shared import graph contains no raw `Worker`
or browser factory. The browser and Bun desktop catalogs bind five literal
entry closures; app-worker realms bind the same services to real nested workers.
App quit and failed initialization release those nested bindings. Worker
implementations receive `WorkerScope` through small browser/Bun entry modules.
The scriptc slice still has no editor worker adapter and refuses a spawn by
capability name; this extraction does not claim native editor execution.

Each client's existing scheduling remains distinct: bidi waits for a retiring
worker before replacement; indentation and syntax keep only active and latest
requests; search terminates superseded regex work; rich editing retains one
stateful document owner and never silently respawns. Host shutdown rejects
outstanding consumers. Rich policy replies remain shared memory, never transfer
lists, and shutdown wakes every pending policy waiter before termination.
Transport errors preserve the host's original value, including non-Error values;
Wren and painter normalize only where their own protocols require an Error or
message. Bun disposal now waits for the thread's actual close event.

Focused tests cover cancellation, stale generations, failed/delayed retirement,
malformed replies, host shutdown, and a real app worker running all five nested
services. Agent-browser produced identical before/after result objects for all
five services; Scribe's visible syntax-colored script printed `5` and
`editor worker` in both revisions. These checks preserve the browser/Bun paths;
pinned `dbfc88bf8d66` coverage reduces the integrated slice from **50 to 41
SC0001 preflight diagnostics**, removing all nine direct editor worker/type
errors with no new diagnostic categories. The 41 remaining diagnostics still
stop the slice before native lowering; no native desktop acceptance is claimed.

## Selected desktop cleanup

The full desktop service catalog now owns Mail transport's stop-only cleanup.
It registers that cleanup synchronously without importing or starting Mail at
boot. Existing start/stop services keep their startup order, post-disposal load
suppression, and stop error reporting. The slice selects no Mail contribution,
so generic desktop disposal no longer imports Mail or its YoreNet fabric.

With the editor boundary above, a fresh pinned `dbfc88bf8d66` run measures
**35 SC0001 preflight diagnostics**, down from the integrated baseline of 50
and the editor-only result of 41. The graph gate confirms that Mail transport
and the YoreNet fabric are absent from the slice and retained in the complete
Bun desktop. Remaining preflight errors still block native lowering; this does
not establish a compiled or runnable scriptc desktop.

## Run focus uses its UI scheduler

Run dialog focus is scheduled by the input's owning UI environment and cancelled
with the window. Native Bun previously threw `ReferenceError:
requestAnimationFrame is not defined`, leaving the initial text unfocused and
unselected. The fixed native scenario selects `Calc`, launches it on Enter, and
exits cleanly. Browser before/after preserves the same selected range and launch.

A final frozen-source pinned run across the editor, desktop-cleanup, and Run
changes measures **34 SC0001 preflight diagnostics**, down from the integrated
baseline of 50. The 34 errors still block native lowering. The separate full
Bun desktop baseline is unchanged.

## Network status without a transport constructor

The shared network-status/probe contract now contains values and callbacks only.
WebRTC constructor ownership lives separately with the peer transport and is
bound explicitly by the browser and Bun roots. Missing bindings still throw;
a bound host without WebRTC reports that absence explicitly. This removes the
remaining `RTCPeerConnection` type from the slice and measures **33 SC0001
preflight diagnostics**, down from 34. The contract also passes plain `tsc`
with only `lib.es2025` and no ambient host types.

Real browser and Bun native before/after checks create and close data-channel
offers through their supplied constructors. Empty-STUN probes retain their
expected timeout result; this does not claim public relay or peer connectivity.
The status window uses the same synthetic online fixture in both revisions.
For the network-only change, all four repository gates pass, including
14,678 tests with zero failures.

## Typed file-magic worker host

File classification now uses the owned `HostWorker` transport and a closed
request/reply contract. Browser and Bun composition roots bind literal worker
entry factories; app workers bind the same service for nested callers such as
Wire. The worker still executes the real vendored libmagic WASM. The portable
client imports neither the engine nor a browser worker constructor, and an
unbound host reports its missing capability explicitly.

The client preserves 64-item batching and transfers only copied, bounded file
heads. Caller buffers, including subviews and shared buffers, retain ownership.
Session shutdown rejects new admission, drains accepted work, and awaits every
owned thread, including crashed workers that were replaced before they exited.
Replies from stale workers cannot settle replacement requests. App quit drains
the sniffer before releasing its host binding.

Focused tests cover transfer detachment, batching, reordered replies, crash
replacement, failed/delayed retirement, registration failure, and real Bun
nested-worker disposal. Agent-browser before/after checks returned identical
classifications for 130 mixed requests and identical VFS detection records;
Filer showed matching document/image icons for files with `.bin` names. These
prove existing browser/Bun behavior, not a scriptc worker implementation.

A pinned `dbfc88bf8d66` preflight on the editor/Mail/Run base measures **31
SC0001 diagnostics**, down from 34. All three removed sites are in the file
sniffer client; no diagnostic category increases. The remaining diagnostics
still prevent native lowering. The separate full Bun graph baseline is unchanged.

Combining the file-magic and network-status changes measures **30 SC0001
preflight diagnostics** in a fresh pinned run. The later combined service-host
measurement and full-suite result above supersede this intermediate checkpoint.

## Typed speech-synthesis worker host

Each voice's synthesis client now owns a typed worker supplied by its host.
The browser, Bun desktop/test realm and app-worker realm bind literal factories;
only the worker entry imports the real engine runtime. No voice engine, vendor
module, PCM conversion or energy calculation changes in this extraction.

Cancellation still resolves the interrupted render to `null` immediately.
Changing a voice retires its old configuration, and replacement can proceed
while that thread exits. Disposal awaits all current and retired workers and
reports retirement failures. Worker identity and request sequence checks reject
stale completions. PCM and energy buffers transfer from the worker to the caller.

The real Bun suite renders all 28 offline voices. Focused tests cover warm reuse,
voice isolation, cancellation, stale errors, host shutdown, registration failure,
failed/delayed retirement, transferred-buffer detachment and repeat output. A
real app worker renders two independent SAM configurations and awaits both nested
threads on quit. That realm's existing missing speech-audio binding still refuses
explicitly; a synthesis binding does not invent an audio playback host.

Agent-browser before/after checks produced identical PCM and energy SHA-256
hashes for SAM, SAM Elf, repeated SAM and eSpeak, with immediate cancellation
preserved. The Speech settings view matched, and its Test speech button reported
no browser errors. These are browser/Bun behavior checks, not proof of a scriptc
worker implementation or a compiled desktop.

## Portable plugin icon PNG encoding

Classic Mac and ICO decoded icons now reuse `compressedPngBytesFromRgba` directly,
without importing the canvas graph or adding an image host seam. The existing
compression host is bound by browser/Bun roots and explicitly by the app-worker
composition; app shutdown releases that binding after nested service retirement,
including when an app's quit hook fails. Invalid dimensions or byte lengths still
return `null`. A valid image in an unbound realm rejects with the named compression
capability error instead of silently losing its icon.

The existing decoders bound icons to 256×256 or less, and the encoder enforces
that same limit. Browser before/after decoded RGBA hashes, including partial and
zero alpha, match for actual classic Mac and ICO decoder output and a maximum-size
gradient. Bun PNG decoding preserves the original straight RGBA bytes, and a real
app worker produces the same pixels. Filer's embedded ICO glyph matches visually.

The existing portable PNG encoder uses filter zero. Its compressed output is
103 bytes versus the canvas encoder's 135 for the 32-pixel Mac fixture, and 798
versus 246 bytes for the 16-pixel partial-alpha ICO fixture. The synthetic
256×256 gradient grows from **27,998 to 209,032 bytes**; using compression avoids
the 262,488-byte stored-DEFLATE output, but does not match the canvas codec's
filter selection. This size limitation remains explicit rather than expanding
this boundary change into a PNG algorithm rewrite.

Twelve local browser runs of that 256×256 case measured synchronous preprocessing
at at most 4.25 ms and the complete asynchronous encode at at most 25.92 ms.
These are bounded local measurements, not a performance guarantee for other
hosts. The PNG algorithms and the separate full desktop baseline are unchanged.

## Typed transfer-ZIP worker host

File exports now use a typed, owned worker service with literal browser, Bun and
nested-app factories. The stored ZIP encoder moved unchanged into a pure module;
the worker no longer imports its client, and the client no longer imports the
encoder or generic browser worker loader. Caller inputs are cloned without a
transfer list, while the worker transfers only its newly allocated ZIP buffer.

Each export owns one worker and settles only after that exact thread retires.
Protocol errors, host errors, posting failures and host abort all take the same
retirement path. If both the operation and retirement fail, the rejection retains
both failures; later replies cannot replace an already selected outcome. A reply
channel failure is reported as a worker error rather than an unobserved promise
rejection. Existing path, depth, duplicate-name and ZIP-size validation is unchanged.

Focused tests cover ownership and failure paths, real Bun worker termination,
nested app exports, and independent Python ZIP decoding. Browser before/after
produced byte-identical 131,484-byte archives containing a binary subview, nested
Unicode names and an empty directory; Python independently verified every path
and payload. The same archive hash passes in Bun, caller buffers remain attached,
and Archiver displays the same entries. The later combined ZIP/app-worker
integration above supplies the preflight measurement; no scriptc native worker
execution is claimed.

## Typed app-worker client host

The app client now uses the existing `MainMessage`/`WorkerMessage` protocol
through an owned worker service. Browser and Bun/test composition supply literal
app-worker entry factories. App entries remain init-message values; nested app
launches still call the desktop registry through RPC, so app realms do not acquire
an additional app-spawning host. Shared buffers retain their existing clone/shared
identity and never enter a transfer list. Ordering, held-frame mailbox delivery,
watchdog policy and staged HMR remain in the shared client.

RPCs register after prior input flushes and sequence allocation but before host
handoff, so a synchronous reply or abort cannot lose a request. A dead worker
rejects pending create/RPCs with the original failure. Retirement is cached and
awaitable even after a crash; explicit termination waits for the exact same exit
barrier. Cleanup failures remain observable, combined with the triggering failure
when both exist. Fire-and-forget service replies report transport failure through
the same death path without creating an unhandled promise rejection.

The real browser before/after Tips app accepts Next Tip and startup-checkbox
input, closes, and reopens with the changed preference. Both inspected Skia
screenshots contain the same tip content, controls and layout. Existing real Bun
coverage exercises app services, held mailboxes and replacement workers; focused
ownership tests cover the new host lifecycle and synchronous handoff edges.
The combined integration above records the actual preflight reduction. This is
a transport cut, not a scriptc app-worker implementation; canvas/drawing and the
remaining generic worker clients still need their own migrations.

## Mesh renderer selected by the host

The concrete mesh-worker adapter is bound by browser and Bun startup, with an
owned, idempotent release. Shared desktop boot no longer imports that adapter.
An unbound realm still throws `MeshView needs a desktop renderer`; the slice
does not supply a substitute mesh renderer. The same concrete implementation
continues to render meshes in both complete desktop hosts.

On the integrated ZIP/app-worker checkpoint, pinned `dbfc88bf8d66` preflight
measures **20 → 14 SC0001 diagnostics**, with no category increasing. The two
mesh adapter diagnostics and four raw-worker helper diagnostics disappear
from the actual graph. Canvas transfer, clocks, audio assets and VFS blob/URL
operations remain. This is still preflight, not whole-desktop lowering.

All four repository gates pass: **14,741 passed, 136 skipped, zero failures**.
Focused mesh ownership, shared boot and import-graph tests pass (11 tests,
96 assertions). The graph gate excludes the concrete mesh adapter from the
slice and retains it in the complete Bun desktop.

A native before/after comparison uses an ANGLE-enabled library whose source
input hashes and library hash match the tested tree. Teapot renders, resizes,
parks when minimized, presents in its taskbar preview, restores, closes and
reopens. Both sessions release every Skia and native WebGL resource. The
existing test now closes through `closeWindow` and reads the native `yw_live`
counter instead of removed methods on `Window` and the composite surface
provider. Those same test corrections were applied to the unchanged reference.
The inspected images show the complete model and window; its animation means
these are visual/lifecycle comparisons, not exact pixel or speed benchmarks.

Browser Skia verification opens the same real OBJ through Viewer after awaiting
the browser startup module. Both inspected captures include the mesh, complete
window chrome, file-size status and desktop. Neither reports browser errors.
The rotation phases differ. Early captures of the boot curtain were discarded.

## File content and integrated audio ownership

Shared VFS instances now receive a private `FileContentHost` for static site
reads and owned readable URLs. Browser and Bun composition supply the real
fetch/Blob implementation with an immutable site root. The VFS retains its
five-minute cache, invalidation and disposal policy. Backend-owned bytes,
verbatim static URLs and inline data URLs keep their existing paths; an
operation needing an absent host throws a named unavailability error.

Concurrent device reads recheck the cache after materializing bytes, so they
reuse the first completed URL owner instead of overwriting and leaking it.
Disposal still drains admitted reads before releasing URLs and backends.
Release failure does not prevent the other owners from being retired.

Integrated with the audio reader change and the mesh checkpoint, actual pinned
`dbfc88bf8d66` preflight measures **14 → 10 SC0001 diagnostics**, with no
category increasing. The remaining diagnostics are canvas transfers (five),
clock properties (three) and `BlobPart` type aliases (two). This is preflight;
the scriptc desktop bindings and executable acceptance gate remain unfinished.
All four repository gates pass on this combined tree: **14,758 passed,
136 skipped, zero failures**, with no retries. Typechecking and test-file
execution each used one worker.

The combined focused suite passes **84 tests / 439 assertions**, including
real HTTP/file reads, MIME/byte preservation, Request/cancellation behavior,
URL reuse/revocation, concurrent ownership, worker retirement and import graphs.

Filesystem browser comparison uses DOM Quick Look on the same real WebP read
through the VFS. Both hosts verify identical bytes, cached URL reuse and
revocation after overwrite. Native comparison additionally reads the actual
bundled PDF through the static-file path, opens its stored copy in Viewer,
verifies the two-page count and retires every native resource. Both inspected
before/after pairs are byte-identical: browser SHA-256
`b2b245e2180e8bcc69c6e593f7a097acdaae14c0376e149114e9adffd90caabc`, native
`7273f6166a6e0c15ffbc260a79aa3ea9bfc53641247e0c5c2f0ee7ffb346b391`.
These comparisons isolate the filesystem change against the mesh checkpoint;
the audio comparisons above independently exercise its reader change.

The unchanged native Quick Look baseline could not serve as a visual check:
its image reader refuses `blob:` URLs and Skia rejects the checkerboard
texture. Those existing gaps remain; native Viewer exercises the supported
PDF path, and browser Quick Look exercises image rendering. Native blob URL
bytes and revocation are verified through real `fetch`, not claimed as native
image-renderer support.

## Drawing worker wire ownership

Shared image operations and drawing clients no longer import the concrete
canvas-transfer bridge. Wren and TypeScript painter clients send the existing
`DrawingTarget`; their browser/Bun factory adapters resolve it into the actual
canvas and frame-port wire message inside the live-worker guard. The obsolete
raw-worker lookup is removed. The existing engine transfer implementation moves
to a concrete adapter module, with no change to its rendering or pacing policy.

On the integrated mesh/audio/VFS checkpoint, actual pinned `dbfc88bf8d66`
preflight measures **10 → 5 SC0001 diagnostics**, with no category increasing.
The five canvas-transfer declarations disappear from the shared graph; three
clock-property diagnostics and two `BlobPart` aliases remain. Lowering has not
started. The graph checks exclude the concrete bridge and wire adapters from
both shared drawing clients and the image-operations entry.

Focused tests pass **44 tests / 228 assertions**, with one skipped native SVG
case. They cover real worker message ordering, byte ownership, missing targets,
serializer failure and exact retirement, existing frame publication/pacing,
and Wren attachment ordering. A real CanvasKit painter additionally verifies
resize/theme pixel readback and rejection after detach. Its fixture settles the
cross-thread rejection explicitly before invoking the matcher: the original
matcher form stalled on both the unchanged reference and candidate, despite
the worker posting its rejection reply.

The **Bun native desktop** comparison opens actual Amp MIDI and Wren Clock.
MIDI reaches SDL, both TypeScript Viz and Wren canvas images advance, and
shutdown leaves zero native/audio resources. Inspected before/after captures
show the complete Amp transport, Viz and Playlist beside Clock's analog,
digital and calendar controls. Clock values and playlist enumeration differ.
These are Bun regression checks, not a scriptc desktop executable.

The **browser Skia** comparison exercises actual OffscreenCanvas/frame-port
publication with the same Amp and Clock. Actual pointer input starts playback
and advances the calendar from November to December. Both inspected captures
show the full controls and nonempty drawings. Committed frame numbers advance
886 → 933 on the reference and 822 → 870 on the candidate; these are liveness
checks, not throughput measurements. MIDI and SoundFont responses have identical
byte counts, and neither session reports browser errors. Both owned browsers
and servers close afterward. Early harness attempts assumed DOM button refs
and synchronous Clock-window creation; those attempts were discarded and the
harness corrected without changing product behavior.

All four repository gates pass on this integrated tree: **14,764 passed,
136 skipped, zero failures**, with no retries. Typechecking and test-file
execution each used one worker.

The shared Wren worker runtime receives its private drawing surface host from
its worker entry. Browser and Bun keep supplying the existing CanvasKit
realization, including its attachment queue, metrics, readback and failed-attach
behavior. The shared runtime itself no longer imports that realization or its
frame-port publisher. A Bun import-graph check measures 70 modules / 595,613
bytes before this cut and 60 / 397,493 after it; this is not a scriptc compile
or desktop result. Focused worker tests cover attaching a real command surface
while a host call is suspended, ordered calls and worker teardown.

The concrete browser/Bun drawing worker still imports the CanvasKit realization and its
vendor glue. A lazy import does not exclude that graph from compilation.
Actual scriptc worker admission needs a literal worker entry with Wasmtime,
a real static-Skia drawing realization and its frame-port transport; this
shared-client cut does not supply or claim those implementations.

## Selected generated Wren bindings

Each VM-owning realm now binds a `GeneratedBindingsSource`. Browser, Bun,
test preload and standalone Wren tool roots supply the complete generated
host table lazily. The slice root supplies real toolkit, clock/timer and
Program adapters from `slice-wren-adapters.ts`. An embedding realm retains
ownership of a source it already bound. The VM worker receives its caller's
bound host methods; it does not load the stdlib or a second source itself.
The separate real VM-local loader still supplies drawing and pure value
modules. A reduced source must supply caller-side host constructors for every
class/value reachable from its bindings. A catalog assertion enforces this:
returning a handle makes its instance methods available but does not supply
its constructor. VM-local descriptors are checked by their own loader/tests.

The complete descriptor/module catalog stays importable. Missing host
capabilities register explicit refusals, including constructors, properties,
value operations and handle methods/events; they have no pretend service
implementation. Normal per-VM overrides can supply a missing capability.
For `refuseUnfaked`, a reduced source refuses to verify a generated override
when it lacks that descriptor's real implementation baseline. This prevents
a partial fake from quietly carrying real methods past sandbox policy. The
complete-source sandbox rules, including Documents factory isolation, remain
unchanged.

Sources own no timers or workers. Releasing a source prevents new acquisition;
already-created VMs keep their own methods and disposal. Root cleanup never
releases a source owned by the test preload. Complete sources do not perform
the reduced source's descriptor-availability scan.

On the verified Wren sync-dispatch branch plus main `3a99919ff` and the Program
disc-installer boundary, this cut reduces the Bun import graph from **1,852
to 1,652 modules**. The graph gate excludes the complete generated host table,
Nostr and the package installer while retaining them in the full Bun graph.
The fast ambient check falls from **247 to 171 diagnostics**. Actual pinned
compiler coverage falls from **190 to 120 SC0001 preflight diagnostics**;
This was measured on the registry branch; the integrated baseline below
supersedes it. These are measurements, not sums of independent reductions.

On that branch, a standalone compile of the source seam was blocked by 22 existing
browser-type diagnostics reached through `ServiceBinding`'s type graph, before
lowering. No native compilation of this seam or of the desktop is claimed.

A fresh-realm test runs real stdlib calls and explicit replacements on both
main-thread and worker VMs, checks named unavailability and missing-baseline
refusal, and checks source release/rebind without revoking existing VMs.
Native Bun Calc with the selected source accepts actual `2 + 3 =` pointer
input and displays `5`; the PDF worker reads both pages. Browser Calc with
the complete source also displays `5`. Both full-desktop screenshots were
inspected against the preceding verified images; their clocks differ.

## Reference verification

The Bun desktop before/after scenario used the same current Skia dylib,
1024×768 geometry, fresh profiles, suppressed welcome/screensaver, and mock
network. Actual pointer input `2 + 3 =` displayed `5`; the PDF worker read
both pages of `documents/welcome.pdf`; both processes exited cleanly.
The full desktop screenshots were byte-identical (SHA-256
`1f1c63fd38f0d406eeda64bba45ef4ba0a737fa36f523c8b33066d890970ae20`).
The repository-pinned agent-browser repeated Calc input in the browser before
and after; both screenshots contain the complete desktop, Calc controls, and
result `5`. These checks establish that extracting composition preserved the
Bun/browser paths; they do not claim the later scriptc slice acceptance gate.
