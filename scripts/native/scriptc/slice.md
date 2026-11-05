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

Pinned scriptc `dbfc88bf8d66` reports **190 SC0001 preflight diagnostics**,
recorded in `slice-coverage-baseline.json`. Lowering has not started.
The ambient-types fast check reports 246 diagnostics in 7.1 seconds, including
knock-on errors scriptc filters; it is a useful edit loop, not the ratchet.

The compiler's largest areas are filesystem 44; platform vendors 34; platform
audio 21; Nostr 14; GUI internals 10; packages 10. The missing names include Worker
(23 including suggested-name errors), document (12), location (10), several
audio node types, and compression streams. There are also 22 implicit-any
parameter errors. S.2 should move browser implementations behind host seams
and tighten these contracts; adding DOM declarations would hide the boundary
instead of fixing it. S.3 then supplies the reachable worker hosts.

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
