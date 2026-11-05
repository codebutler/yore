# Desktop/Calc slice: S.1 and S.2 boundaries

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
`slice-coverage-baseline.json` records this result. These are measurements of
this branch, not sums of independent host-boundary reductions.

A standalone compile of the source seam itself remains blocked by 22 existing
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
