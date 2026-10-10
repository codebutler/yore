# Native desktop implementation evidence

Full-effort checklist: [master epic #1264](https://github.com/codebutler/pc/issues/1264).
PR #1221 is the shared GPU desktop foundation milestone; remaining application
and OS parity is tracked separately in that epic.

## Shared window presentation checkpoint — 2026-10-04

The document/modal/sheet mount fork has been removed. Both hosts now use the
same semantic mount transaction, document title/close policy, dialog ownership,
input admission and grouped-window geometry. Browser effects live in
`renderer/dom/desktop-window-root.ts`; the native peer uses retained toolkit
surfaces. `createDesktopRuntime` no longer accepts `browserPresentation`.

The real Metal/SQLite regression draws in Brush, quits with awaited save, and
reopens in a fresh process with the same file ID and exact PNG bytes. It also
exercises a sheet's actual button through shared pointer routing, modal backdrop
dismissal, grouped positioning, Text's explicit editor rejection, and zero native
resources after shutdown. This input is synthetic, not physical HID or IME.
Browser Text edit/save/quit/reopen passes; Brush's compared window pixels are
unchanged from `d9880b421`. Full evidence and remaining capability boundaries:
[native window presentation](native-window-presentation.md).

The dated foundation checkpoint below is historical where it describes document
presentation as unsupported. Native text editing, filename entry, version
sessions, full Brush/Text acceptance and OS parity remain separate milestones.

## Shared GPU desktop checkpoint — 2026-09-29

The current branch uses one `shell/desktop-runtime.ts` owner and one
`shell/boot.ts` feature sequence in browser and native. The native host uses
compiled pinned Skia through Bun FFI and SDL3/Metal. Normal frames do not use
CanvasKit, CPU frame transport, or GPU readback. The browser remains on its
existing rendering path. Shared drawing callers retain their used API and Brush
straight-RGBA semantics.

Verified integration includes all nine desktop icons, original grid, categorized
Start menu, Quick Launch, task buttons, tray, clock, and Show Desktop. AppKit
OS-queued input through SDL opened Start → Accessories → Calculator and produced
`7 + 2 = 9`. This is not physical HID acceptance. Diagnostic screenshots are
explicit GPU-frame captures, not WindowServer screenshots.

Two measured costs were corrected: native preference reads no longer perform
SQLite/SDL work per color lookup, and shared plain paragraph painting retains a
bounded set of shaped paragraphs. The unchanged 60-second CPU shell scenario
passed in 29.9 seconds. One contended sequential native A/B measured Calculator
paint at 18.8 → 4.0 ms and Calculator plus Sticky at 25.3 → 5.5 ms; pixels matched
outside the clock. These measurements are not a quiet-machine latency baseline.

Three final fresh-process runs at 1024×720 logical / 2048×1440 backing paired
48 input-to-present frames per mode. Calculator median/p95 was 28.70/35.09 ms
with 3.20 ms median paint; Calculator plus Sticky was 28.31/36.13 ms with
4.01 ms median paint. All three exited naturally with zero resources. External
VM and other-worktree load remained high, so these are explicitly contended,
tracing-enabled measurements, not a quiet baseline or physical HID test.

Real common-boot shutdown now disposes VNet's TCP/IP stack and the browser-owned
file broadcast channel. A native correctness run exited naturally with status 0
and empty tracked timer/channel/resource/handle sets. No forced exit, unref, or
blanket timer cleanup is used.

Native IME, selection clipboard, accessibility, and modal/sheet/document/cluster
presentation parity remain incomplete. An actual current `--app brush` launch
rejects at document-window admission; Brush byte tests pass independently.
Existing catalog inventory and historical
Brush acceptance below do not establish every application's current GPU-host
compatibility. See the current [desktop manual](./native-desktop-manual.md) for
launch requirements and supported verification.

## Integration update — 2026-09-26

[PR #1219](https://github.com/codebutler/pc/pull/1219) integrates the native
foundation with the current `apps/`, `sdk/`, and `shell/` tree. The integration
source revision is `80028e2182f99ca4bee4b6fce7b864b3a45e8869`.

The shipped catalog now contains 94 entries. The inventory is rebaselined at
that exact revision, retaining source paths in every dependency evidence key.
Its regular checker is self-contained for shallow CI checkouts;
`bun scripts/renderer/check-native-desktop-inventory.mjs --verify-baseline`
additionally reproduces the snapshot from the recorded git revision. The prior
92-app baseline and review ledger remain in git history. Inventory inclusion
continues to mean dependency evidence, not native app acceptance.

Packaged SDL Brush drawing and fresh-process reopen passed against the merged
sources using `YoreNativeHelperPhase2SDLBrushPR1219Final2.app`. Both processes
preserved the same inode, path, PNG bytes, and pixel hash, retired their surfaces,
and reached natural EOF without retained mappings or processes. Browser Brush
was compared with unchanged `main`, then drawn, saved, reloaded, and reopened.
The package derives its required fonts from the current shared font manifest.

Browser storage retains the current IndexedDB schema 5 and its session/version
features. The native SQLite backend uses its own schema 1 and the document
operations tested by Brush; browser packed-history/session parity is not claimed.
Physical input, outside-window capture, native keyboard/IME, accessibility,
rename, sharing, export, and destructive-confirmation UI remain unproven or
unavailable. The [manual instructions](./native-brush-manual.md) describe the
bounded test session.

The [completion plan](./native-desktop-completion-plan.md) remains authoritative.
The historical checkpoints below record their original revision and scope;
their old catalog counts and API paths do not describe the integrated tree.
None establishes full native desktop completion.

## Historical source checkpoints

C2 is accepted in `957bcef76`: the unfiltered catalog and normal runtime can
open two production Calculator roots on one CPU Skia surface, with shared
window policy assigning their order. Root verified 13 tests (135 assertions)
and inspected the lifecycle rasters. All 28 Calculator regression PNGs remained
identical. This establishes the CPU composition, not native desktop bootstrap.

Subsequent accepted checkpoints add authoritative held-key receipts and
renderer-owned cancellation (`a6e5d8ffb`), replaceable frame targets with explicit
ownership outcomes (`09ac39596`), and cross-root cancellation snapshots
(`30f2ed6fd`). Root independently reran their focused regressions. The frame
target agent reported a passing bare all-tree run of 3,591 tests, superseding
the earlier timeout observations for that checkpoint.

Pointer/wheel routing is accepted in `546f2c260`. Recovery blocks input through
geometry publication; exact route and stream identities preserve reentrant
replacement acquisitions while cleaning failed deliveries. Operation guards
exist only during active calls. Root reran 159 focused tests (836 assertions)
and independently compared all 28 Calculator PNG hashes with the accepted
baseline. The agent reports 3,482 aggregate tests passing, plus lint, format,
and typecheck. Keyboard routing is at seam review; the native-to-shared input
adapter is not implemented by this slice.

Keyboard disposition is accepted in `51d673a82`: default suppression and
propagation stopping are separate values, and browser local-host precedence
uses those values. Root reran 16 focused tests (101 assertions); the agent
reports 3,484 aggregate tests passing and a browser Calculator launch. Exact
key-sequence routing remains unfinished. Games retaining held keys and the
QEMU/v86 and animation Shift release paths require explicit integration;
ordinary broker handler registration has no general cancellation callback.

Exact broker sequence ownership is accepted in `fdf303748`. `pushRoute`
creates a per-sequence owner; bulk cancellation detaches captured routes before
callbacks, and terminal propagation stopping cancels skipped owners without
fabricating key-up. Root reran 33 tests (160 assertions); the agent reports
3,638 aggregate tests passing and all lint/typecheck/format gates green.
Legacy `push` cancellation is explicitly a no-op for handler-owned held state.
Semantic focus still resolves per event, and local browser and desktop brokers
remain separate sequence authorities. Those integration gaps are not closed.

Per-route broker leases are accepted in `120f777b6`, with root verification of
42 tests (196 assertions). Initial retirement prevents discovering lower
handlers; repeat/up retirement preserves already captured peer routes. The
next bounded cut integrates exact semantic focus receipts and coordinator
operation journals. Browser lane composition remains separate unfinished work.

Semantic broker routing is now accepted in `34647eb1d`: exact focus, lead,
attachment, and coordinator receipts prevent held-key redirection and stale
cleanup. Nested terminal delivery finalizes route-local operations even after
the broker lease completes. Root reran 107 tests (425 assertions), verified
all 28 Calculator PNG hashes unchanged, and inspected browser key-activation
evidence. The agent reports 3,530 configured aggregate tests passing and green
lint/format/typecheck gates. Browser local/desktop composition and native key
adaptation remain unfinished; direct renderer dispatch is transitional debt.

Native input transport and geometry supersession are accepted in `f79c52079`.
Actual SDL geometry is authoritative; forced rollback was removed. Monotonic
generations retire obsolete offers and frames under the two-mapping cap. Root
independently passed the corrected packaged matrix at
`/private/tmp/yore-native-resize-root-verified`, the 1,585-assertion state test,
and normal/allocation-rejection Calculator probes at
`/private/tmp/yore-native-calc-root-final`. The helper-crash probe recognizes
both clean EOF and the exact truncated-frame outcome from SIGKILL without
weakening decoder or cleanup requirements. Source and bundled Calculator
hashes were verified as distinct representations recorded by packaging.
Native-to-shared input delivery and catalog bootstrap remain unfinished;
physical input, live resize, IME, and accessibility remain open gates.

The private admitted-value adapter is accepted in `6e5c461f7`. Root verified
56 adapter/router/Skia tests (295 assertions). Geometry replacement cancels
old routes before publication; activation/resync retries retain exact binding
ownership. EOF and failures commit terminal state before independently
attempting cancellation, deactivation, and owned cleanup. Batch callback retries
are deferred; nested ingress fails closed instead of silently dropping an
admitted tail. This adapter is not yet wired into the packaged catalog runtime.

C1 is accepted in `e79e47079`. DOM and Recording use one normal-window
construction, cache, registration, and process-ownership transaction. The
constructed window system owns accepted show/hide/close decisions; browser
presentation retains effects and physical removal. The real 92-app catalog
Calculator lifecycle passes under Recording with 19 controls and no retained
roots or timers. Modal, sheet, and document realization still needs migration.

The exact inventory review covers 59 factory migrations: 55 replace the entry
`gui-app` edge with `toolkit-app`; four retain it and add `toolkit-app`.
Each adds one erased type edge. Root reran all 14 inventory tests (40 assertions)
and the checker (92 apps, 537 frozen evidence records, 59 reviewed deltas).
The frozen baseline is unchanged. Root also reran 31 focused composition/window
tests (183 assertions). The agent reports the configured aggregate passing
3,419 tests and 38,630 assertions, plus lint, format, and typecheck. This does
not close the separate bare all-tree timeout investigation.

SDL presentation is accepted in `6f7d1cf8c`; production Calculator BGRA
presentation is accepted in `1f1525c46`. The pinned SDL source build and private
helper reuse the existing transport and generation ownership. Root independently
reran pattern/fault and Calculator normal/allocation-failure probes and inspected
the complete Calculator surface bitmap. Live idle preserves an accepted surface,
produces no rendering/submission growth, then responds to one explicitly
programmatic invalidation. These are not physical-input or full desktop proofs.
The earlier AppKit host remains comparison evidence, not the selected next host.

Private input codecs and recovery state are accepted in `fc15b6d2f`. Root reran
493 assertions. Queue admission precedes state confirmation, geometry activation
is explicit, and this slice admits only mouse identity 1. SDL event-loop and
transport integration is now authorized as a separate bounded slice; renderer
cancellation and physical input are not yet accepted.

Next runtime checkpoint is C2: the same catalog, runtime, factory context, and
window policy with multi-root CPU Skia realization. No second lifecycle or
filtered catalog is permitted. The native agent owns private input integration;
the runtime agent is preparing the Skia seam for review before edits.

Text remains scratch-only. Word-breaking ordinary-layout and baseline-comparison
checks are agent-reported; root independent Docker execution remains blocked by
automatic approval review pending the requested user authorization. No workaround
or vendor integration is authorized. Browser tab measurements corrected the
proposal: Chromium justification expands tabs, and finite zero/negative tab
intervals require defined handling. Native tab implementation, complete mapping,
and range/hit/paint equivalence remain open.

The dated sections below retain earlier checkpoint evidence and limitations;
this section supersedes their next-step statements.

## Accepted checkpoints

| Commit | Implemented result | Evidence and limit |
|---|---|---|
| `9f3805bcc` | CPU Calculator waits for the `ui`, `mono`, and `display` font roles. | Five scenarios and 28 PNGs passed. This exercises the production retained view, not normal desktop bootstrap. |
| `3276b2fb1` | Frozen 92-app inventory and AST dependency drift checker. | 537 evidence records; the artifact is explicitly `partial-m0-evidence`. It does not establish that all runtime dependencies are portable. |
| `4c1fee84f` | Private AppKit addon presents the unchanged Calculator tree through CanvasKit BGRA pixels. | Native view bitmap, resize, and lifecycle probes passed. The bitmap is not a WindowServer screenshot; physical input is unverified. |
| `0b024dca9` | Kernel and Skia reject unsupported retained surfaces before mount/mutation effects. | Focused suite: 92 tests, 610 assertions; full suite: 3,484 tests passed. All 28 Calculator PNGs matched accepted baselines. Sixteen domain kinds still require implementation. |
| `1dfff11f8` | Native cleanup ownership, worker rejection, structural editing/accessibility probes, and self-contained feasibility bundle. | Root independently reran lifecycle tests with WindowServer access. GC-first and environment-cleanup-first orders passed. Structural publication is not real IME or VoiceOver evidence; direct bundle execution is not Finder launch or release validation. |
| `36763f28d` | Pure frozen catalog and registry types; runtime registration uses its own ordered catalog copy. | Focused suite: 10 tests, 410 assertions. Agent reported all four repository gates passing, including 3,488 tests and 38,808 assertions. Root reviewed source, relocation hashes, focused checks, and whitespace. |
| `75970f66e` | Constructed application runtime owns records, catalog overlay, resources, services, subscriptions, and cancellation. The browser registry binds that same implementation. | Root verified 19 runtime/catalog tests and 452 assertions, lint, formatting, and full typecheck. Aggregate: 3,503 passes and one migration-test timeout. That operation also exceeded its 15-second limit using the committed pre-extraction registry (51.4 seconds, zero migration changes); the aggregate run is not claimed green. |

The catalog relocation is admitted only for exact reviewed source hashes.
`docs/native-desktop-inventory.json` still reproduces the original frozen
baseline; future catalog or dependency changes require review.

## Work in progress

### Runtime ownership

The registry implementation now lives in a constructed runtime with owned
process records, dynamic catalog entries, services, subscriptions, scheduling,
and pending operations. The legacy browser exports temporarily bind one
concrete instance. There is no mutable current-runtime lookup or parallel
policy implementation.

WindowHandle dependencies remain explicit migration debt until shared window
policy uses semantic Window identity. The mount-only host and mandatory factory
context depend on that policy extraction; no fake context or handle facade is
accepted in the interim.

Root reproduced and verified the fix for a lifecycle defect: load a
dynamic app, request quit, kill it, reload the same id, then let the old quit
timer fire. The old implementation called `onQuit` on the replacement instance.
Record identity now protects that replacement. Additional tests cover pending
load cancellation, late settlement, unpublished factory/HMR cleanup, failed
initial launch rollback, concurrent launch ownership, and teardown reentrancy.

The B1 semantic identity slice is accepted in `caafe5c33`: runtime rosters,
mount results/callbacks, and per-window instance/document registries use
semantic `Window`. Close settlements distinguish retained and detached
lifetimes; direct detach publishes after disconnect disposal. Exact-record
window ownership rejects stale or foreign settlements before notification or
cleanup. Root reran 31 focused tests (127 assertions) and inspected Calculator
and Run Browse-sheet screenshots; the agent reports all configured repository
gates passed, including 3,380 aggregate tests. Browser mount/cache realization
still uses private peers and is not a native bootstrap claim.

The next runtime prerequisite is constructed shared Window ownership/policy and
its mount-only host, followed by real factory contexts and composition. The
current extraction does not make the normal Calculator or desktop launch path
browser-free.

### Native host transport

The in-process AppKit pump remains a feasibility baseline. An AppKit main
process supervising Bun is the next host experiment, to isolate Bun execution
from AppKit tracking. Phase one covers only closed transport messages,
handshake, heartbeats, bounded queues, and deterministic shutdown. It does not
yet carry pixels, input, editing, or accessibility projections.

Early review identified descriptor collision/adoption, idle writable polling,
and final-message/EOF ordering bugs. The corrected build's source hashes match
the inspected 199-assertion protocol result and five passing integration
scenarios: normal shutdown, delayed child exit after EOF, low-descriptor
startup, child crash, and parent crash. The harness now validates reported PIDs
and retains ownership through acceptance and measured cleanup. Root's first
rerun exposed asynchronous child-exit observation; the corrected schema-3
harness passed an independent rerun, including malformed-READY sentinel safety
and post-exit acceptance failure. Evidence is recorded at
`/private/tmp/yore-native-helper-phase1/root-phase1-review.json`.
The bounded transport slice is accepted in `fb16dba32`; window/pixel integration
remains a subsequent reviewed slice, and M1 remains incomplete.

### Coordination recovery note

Paseo MCP activity/review-message requests failed with explicit 300-second
timeouts. The bundled CLI is
`/Applications/Paseo.app/Contents/Resources/bin/paseo`; a read-only daemon status
check outside the sandbox also timed out connecting to the configured local
endpoint. The local supervisor remained alive. No daemon or agent was restarted.

Coordination recovered on September 20: activity reads and follow-up dispatches
to all three existing agents succeeded without a daemon restart. The helper
harness PID/scenario ownership corrections above were redelivered. The runtime
agent is preparing the bounded shared-window extraction for seam review; the
text agent is investigating bounded local shaping before further implementation.
Uncommitted helper files and scratch text work remain preserved.

### Text

Native word-breaking changes remain in scratch source. Corrected browser
measurements establish that enabled ligatures stay intact at fitting widths,
but an actual emergency break requires full glyph reshaping on both sides.
The agent now reports passing focused reshaping, geometry, hit-testing, paint,
and width-reuse regressions, but the implementation is not admitted: 32, 64,
and 128 ligatures required 32, 64, and 128 whole-paragraph reshapes and took
7,769, 24,788, and 82,560 microseconds respectively. This scaling requires a
bounded local shaping approach before production acceptance. Root has not yet
independently reproduced these latest results. Global ligature disabling and
proportional clipping remain rejected. Deterministic shaping-failure coverage,
tabs, and lossless source-index mapping remain acceptance work. No replacement
vendor artifacts from this experiment are accepted.

## Remaining completion gates

### September 22 resumption

Usage-limit interruptions stopped B2 window policy and scratch text work. All
three existing Paseo agents have now received continuation tasks. Root completed
the previously blocked native lifecycle rerun successfully and accepted the
transport extraction in `8db1a99b3`. The buffer ownership state machines were
accepted earlier in `f47677337`. Neither checkpoint creates a helper-hosted
AppKit window: the next native slice integrates real shared mappings and
checksummed pattern frames before presentation.

B2 is accepted in `88632e800` after correcting ambient scheduler lookup,
disposal, stale-registration/settlement, and throwing-input cleanup defects.
The constructed `DesktopWindowSystem` owns semantic roster, activation,
owners, generations, timers, and settlements. Root reran 38 focused tests
(176 assertions) and inspected browser Calculator and Run Browse evidence.
The five CPU Calculator scenarios remain 28/28 PNG byte-identical. Lint,
format, and typecheck passed. The configured aggregate run had 3,383 passes
and one platform-import timeout; that test passed alone. Repeated investigation
also reproduced its timeout in isolation and found cold child-process contention,
not a changed B2 platform dependency. The aggregate gate is not reported green.

The shared-memory pattern integration is accepted in `3aa856050`. The existing
helper and addon now exercise actual three-slot mappings, independent pattern
checksums, two-generation retirement, transactional backpressure, and crash/EOF
cleanup. Review corrections covered pre-allocation capacity reservation,
original descriptor CLOEXEC, unlink-failure ownership, and JavaScript result
allocation before copy-lease acquisition. Root independently reran the corrected
pattern harness successfully. This checkpoint has no AppKit surface. The next
native slice presents these frames through one private AppKit view before
connecting production Calculator rendering.

C1 is beginning with exact-record factory contexts and explicit composition.
The target is the real 92-app catalog launching Calculator through the normal
runtime with a Recording host, followed by the same journey on a CPU Skia host.
Browser construction cycles must be removed explicitly; a lazy environment
proxy or second shared lifecycle implementation is not an acceptable bridge.

Text work remains scratch-only. Inspection of Blink's greedy candidate and
unsafe-edge reshaping approach replaced the exhaustive-prefix proposal. A
native prototype is authorized, with production fallback, RTL, source indices,
geometry, failure recovery, and work-count evidence required before admission.
The current scratch checkpoint passes focused shaping and geometry probes, but
root review found whole-paragraph copies and Unicode/index allocations hidden
behind per-fragment shaping counters. Admission requires bounded scratch
ownership and measurements across many short lines, plus automatic ordinary
paragraph-layout integration. No vendor artifacts have been replaced; tab
stops remain separate unfinished work.

M0 evidence and M1 host feasibility remain partial. Normal full-registry native
bootstrap, session restart, all durable storage domains, shared multi-root
desktop policy, editing/accessibility, workers, networking, media/content peers,
all 92 apps, packaging, and release verification remain open under M2–M13.
Physical drag/resize, real IME, VoiceOver, LaunchServices, clean-machine, and
online-peer gates require their actual systems. Synthetic checks cannot close
them. The goal stays active until the complete plan is verified and a PR is open.

### September 26 continuation: Brush

The richer-app CPU gate now exercises Reversi through the unfiltered catalog,
including pointer moves, the real AI timer, retained hide/show, and quit/recreate.
This exposed and fixed exact process ownership of hidden windows. Packaged
native Reversi is not claimed.

Brush graphics now use actual CanvasKit Surface, Canvas, Paint, and Image APIs
in browser and CPU hosts. This follows the explicit product decision to reuse
CanvasKit rather than maintain a parallel drawing-command translation layer.
The host owns surface allocation, presentation, replacement, and disposal;
Brush owns drawing objects and its flood-fill algorithm. Existing specialized
worker, camera, mirror, and engine canvases remain separate. The superseded
pixel-editor implementation was removed from this working checkpoint.

Root reran 20 focused graphics/widget tests (75 assertions) and inspected the
browser PNG showing a saved stroke after exact-path reload/reopen. Subsequent
corrections give single-click stamps exact filled pixel footprints and restore
artwork after a failed two-surface resize. Root inspected the corrected browser
image and reran the graphics regressions; those pass. Save-test synchronization
and the exact Brush dependency review ledger were subsequently corrected.
This is a graphics pilot, not completed native
Brush acceptance. Large-canvas latency and count-only undo memory remain open.

Durable native storage now has a SQLite adapter beneath the shared userFS
transaction engine. Fresh-process reopen and committed/uncommitted crash probes
are recorded in `/private/tmp/yore-native-sqlite-durability-NajHjn/`. The VFS
dispatcher is instance-owned, with permanent browser compatibility exports and
an explicit native SQLite instance. Root reran the instance/follow tests after
disposal and stale asynchronous notification fixes: 8 tests, 28 assertions.

App factory contexts now receive the existing VFS operations without init or
dispose. Runtime disposal awaits accepted asynchronous quit hooks while their
exact scopes remain current, then independently attempts all owned cleanup.
Brush serializes immutable PNG writes and retains debounced failures for its
awaited close/shutdown path. Root reran the runtime/document/Brush checkpoint
(46 tests, 279 assertions), then reran the save-chain regression after fixing
a newer encode failure abandoning an older pending write (3 tests, 32
assertions). General quitApp/maybeQuit teardown remains immediate; document
beforeClose must finish persistence before those paths release the window.

Brush now uses process-scoped mounts and lifecycle, with shared document
draft/close policy installed explicitly by native composition. Unavailable
destructive confirmation refuses close; it never authorizes deletion. Root
independently reran the full-catalog CPU draw/shutdown/fresh-process reopen test
with document close tests: 6 tests, 50 assertions. Evidence is preserved at
`/private/tmp/yore-native-brush-cpu-hXoBT3/`. The saved inode, path, PNG body hash,
and decoded pixel hash survive the fresh Bun process. This is synthetic router
input and CPU rendering, not yet SDL-hosted Brush evidence.

Restoration markers are now scoped by VFS/app, restored opens are awaited, and
disposed confirmation cannot resume save/deletion. Root reran the corrected
document and fresh-process CPU tests: 7 tests, 55 assertions.

Packaged SDL Brush draw/save/reopen acceptance passed using
`YoreNativeHelperPhase2SDLBrushReview3.app` and the full 92-app catalog.
Combined evidence is `/private/tmp/yore-native-brush-sdl-review5-combined.json`.
Root inspected both 2048x1440 SDL-owned surface images: tools, size choices,
palette, artwork, and status are present. Draw versus reopen differs only in
the pointer-coordinate status text (pixel rectangle 204,888 to 285,907).
The distinct child processes reopened the same SQLite inode and path with
identical PNG body hash and decoded pixel hash. These are separate hashes;
the body hash starts `60eb2a85`, while the pixel hash starts `61deb36b`.
Both runs retired their mappings, exited naturally, and added no backing files.
Input was injected at the shared router, not physical SDL input. These images
are SDL-owned bitmaps, not WindowServer screenshots. Same-bundle catalog and
direct Calculator regressions also passed according to the recorded probes.

The manual launcher is now `bun run native:brush`; instructions and the separate
persistent test profile are documented in `docs/native-brush-manual.md`.
The current-source `YoreNativeHelperPhase2SDLManualBrushFinal1.app` passed
native-synthetic drawing, fresh-process PNG reopen, and OS-window close with
awaited saves, VFS drain, natural EOF, and no remaining helper/child process.
Physical input and outside-window capture remain unproven.

Native title-menu, rename, sharing, export, and confirmation UI remain
unavailable. This checkpoint does not establish native keyboard, IME,
accessibility, or full desktop completion.


## Teapot example migration — 2026-10-10

[PR #1577](https://github.com/codebutler/pc/pull/1577) removes standalone Teapot
from the catalog. The 92-entry inventory is rebaselined at
`9a058116c956f9840df156b8fbff8323bee3af4c`, and `--verify-baseline` reproduces
that source snapshot. Earlier review records remain in git history.
Wrench's example embeds the model as OBJ and uses the public TypeScript
`MeshView`; its worker uses the shared browser/native WebGL surface transport.
The native GPU regression fixture now opens that control with the embedded
model. This inventory update records dependencies, not new native acceptance.
