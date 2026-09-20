# Native desktop implementation evidence

Last reviewed: 2026-09-20. Accepted source checkpoint: `75970f66e`.

The [completion plan](./native-desktop-completion-plan.md) remains authoritative.
This record distinguishes accepted implementation checkpoints from incomplete
work. None of the checkpoints below establishes full native desktop completion.
The implementation PR is not open.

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

The next runtime prerequisite is shared semantic Window ownership/policy and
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
startup, child crash, and parent crash. These results remain provisional:
the external harness must validate reported PIDs before using them in cleanup
and retain scenario ownership through all child/evidence assertions. Its
README currently overstates that failure-cleanup guarantee. No helper files
are included in the accepted runtime checkpoint.

### Coordination recovery note

Paseo MCP activity/review-message requests failed with explicit 300-second
timeouts. The bundled CLI is
`/Applications/Paseo.app/Contents/Resources/bin/paseo`; a read-only daemon status
check outside the sandbox also timed out connecting to the configured local
endpoint. The local supervisor remained alive. No daemon or agent was restarted.

Unconfirmed review messages concern the helper harness PID/scenario ownership
above. The runtime parameter-name checker failure was independently resolved
and its gate passed. Resume coordination with the existing agents and inspect
their current state; do not discard their uncommitted helper files or scratch
text work, or infer they stopped solely from the connection timeout.

### Text

Native word-breaking changes remain in scratch source. Corrected browser
measurements establish that enabled ligatures stay intact at fitting widths,
but an actual emergency break requires full glyph reshaping on both sides.
The native regression currently fails at that reshape requirement. Global
ligature disabling and proportional clipping are rejected. Tabs, original-text
index mapping, geometry, and cache reuse across widths remain acceptance work.
No replacement vendor artifacts from this experiment are accepted.

## Remaining completion gates

M0 evidence and M1 host feasibility remain partial. Normal full-registry native
bootstrap, session restart, all durable storage domains, shared multi-root
desktop policy, editing/accessibility, workers, networking, media/content peers,
all 92 apps, packaging, and release verification remain open under M2–M13.
Physical drag/resize, real IME, VoiceOver, LaunchServices, clean-machine, and
online-peer gates require their actual systems. Synthetic checks cannot close
them. The goal stays active until the complete plan is verified and a PR is open.
