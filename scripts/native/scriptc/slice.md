# Desktop/Calc slice: S.1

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

S.1 initially reported **190 SC0001 preflight diagnostics** with pinned
scriptc `dbfc88bf8d66`. Lowering has not started.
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

After the compression/type-boundary step, the ratchet is **152 preflight diagnostics**, down from 190. The fast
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

## S.2: text PDF export

The current ratchet is **128 preflight diagnostics**, down from 152 after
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
