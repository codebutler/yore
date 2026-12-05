# scriptc feasibility probes

These probes retain Yore's UI implementation. They do not switch the desktop
runtime or use Vercel Native SDK. The target is a native executable that needs
no extraction or adjacent non-system libraries.

## Results: macOS arm64

The compiler is Yore's fork, [codebutler/scriptc](https://github.com/codebutler/scriptc),
at `56054ee` or later. scriptc 0.4.7 from npm hits an internal compiler error on
module-scope array patterns over a function pair (codebutler/scriptc#1 fixes it).

- **Static FFI works.** `drag.ts` imports the unchanged toolkit drag math and
  calls a C function linked from an archive. The executable prints
  `{"snapped":24,"offset":-0.25,"eased":23.75}`. `otool -L` lists only
  `/usr/lib/libSystem.B.dylib`; `nm` shows `yore_scriptc_check_drag` defined in
  the executable and no `dlopen` or Node-island symbols. A copy ran from an
  otherwise empty directory with an empty environment except `PATH` and `HOME`,
  under a sandbox denying all writes and networking. This establishes no
  extraction for this probe, not for the desktop.
- **The reactive seam compiles.** `sdk/std/signal.ts` runs on
  `sdk/std/internal/reactive.ts`, a TypeScript port of Solid's reactive core
  that replaced the vendored Solid bundle. scriptc types a JavaScript import
  from the JavaScript itself, ignoring a declaration twin, and inferred the
  bundle's `[getter, setter]` pair as an array of one function type, so the
  bundle could not compile. `signals.ts` now builds to an executable linking
  only `libSystem` whose output matches Bun's. A fuzz program over the whole
  API (400 seeds, 70,102 reactive events) also prints the same trace digests
  natively and under Bun.
- **Widget construction is blocked at type checking.** `widgets.ts` uses the
  real Box and Button classes and passes under Bun. scriptc reports 14 SC0001
  errors: eight missing `Worker` declarations, five implicitly typed worker
  error callbacks, and one missing `OffscreenCanvas`. These occur in the
  reachable source/type graph before native lowering. No coverage percentage
  or successful rendered UI is claimed. Adding the entire DOM declaration
  library in a separate scratch probe caused conflicts with scriptc's builtins;
  a dedicated host declaration boundary is needed instead.

The next gate is constructing the real widgets: the toolkit reaches `Worker`
and `OffscreenCanvas` directly, which belongs behind a host-bound seam.
Only after that succeeds should we port the Bun FFI adapter to scriptc's static
FFI, link Skia and SDL statically, embed assets, and exercise rendering, input,
resize, worker shutdown, and the no-extraction constraint. The existing desktop
also has dynamic JavaScript/vendor loading and workers that require separate
compatibility work. A successful arithmetic/FFI executable does not settle those.

## Capability probes (plan Task 0.3)

`bun scripts/native/scriptc/probes/run.mjs [probe …]` builds each probe in
`probes/<name>/` with the pinned toolchain, runs it under Bun and natively,
and compares both with its `expected.txt` ("time " lines are reported, not
compared). The command exits nonzero if any build/run fails or output differs;
`runProbes()` still returns all results. Refreshed 2026-11-05 on macOS arm64 at
`SCRIPTC_REF=dbfc88bf8d66b1600626bd6ba54711f01ef7c338` after integrating main
`0702299fa`, including its strict indexed-access checks. At
`SCRIPTC_REF=e4723960314777a6eb19f896f685e2538cf10345` (scriptc#5's
dynamic Promise and thenable adoption) after integrating main `b9c0f5b94`,
`host-result`, `worker-through-argument`, `worker-shared-buffer`,
`broadcast-channel` and `typed-worker-service` pass on macOS arm64.
`fork-session` is refused at type checking (SC0001 on `process.disconnect()`, which
may be undefined) by both this pin and `dbfc88bf`; the Skia, Yoga and Wasmtime
probes were not rerun.

The pin is now `SCRIPTC_REF=097fcb60f079658b30ffc0dd152145f3a10cc261`, on the
fork's `packaged-apps-checker` line: upstream ScriptC 0.4.17 (scriptc#7), private
fields that construction reaches before their declaration (#8), class arms in a
union held by the checked-dynamic value (#9) and #5 ported onto that line (#10).
At this pin, an entry whose nearest tsconfig is the repository root is checked
together with files outside its import graph (`sdk/platform/renderer/dom`,
`scripts/e2e/fixtures`, `vendor/linux-wasm`, …) and fails with about 145
errors; which project selection rule causes it is not yet pinned down. Each
probe therefore has its own `tsconfig.json` naming its entry, as `real-files`
already did. **Not yet migrated or verified at this pin:** `build-probe.mjs`
(`drag.ts` fails with 146 errors), `signals.ts`, `calc/build.ts`,
`glyphs/build.mjs`, and the `skia-frame-static`, `wasm-from-bytes` and
`yoga-layout` probes (the Skia and Yoga FFI profiles used for Glyphs were
built by the previous pin).
Refreshed 2026-12-05 on macOS arm64 (Node 26.13.1): `host-result`,
`worker-through-argument`, `worker-shared-buffer`, `broadcast-channel`,
`typed-worker-service` and `real-files` pass; `fork-session` is still refused
at type checking for the same `process.disconnect()`. The Skia, Yoga and
Wasmtime probes were not rerun. `coverage.mjs` likewise compiles its entry
through a temporary project holding only that entry. The slice baseline was
re-recorded at this pin: 7 preflight errors, all one `declare const console`
spelling in `shell/` that scriptc's globals do not type. The previous pin
reports the same 7 plus 5 more on the same tree.

For `wasm-from-bytes`, first build the static Wasmtime library as described in
`probes/wasmtime/README.md`, then set `YORE_NATIVE_ROOT` to the directory holding
`yore-native-target/release/libyore_native.a`. The Skia probe needs its documented
Skia/SDL caches and access to the window server. Its build runs before the Bun
reference so the reference dylib is prepared even on a fresh output directory.
Use `node scripts/native/scriptc/probes/skia-frame-static/build.mjs <scratch> --run`
to additionally enforce PNG and RGBA byte equality.

| Probe | Result |
|---|---|
| `worker-through-argument` | **The asked form fails; four others pass.** `new Worker(url)` with the URL a function parameter, or an object-table entry (`new Worker(TABLE.child)`), is refused at build time: SC2020 "'this Worker entry point' … has no scriptc lowering yet", hint "the worker entry must resolve to a statically compiled source file". A literal `new Worker(new URL("./x.ts", import.meta.url))`, a `const` alias of that URL, a table of factories each holding a literal (selected through a runtime id parameter, with both keys exercised), and a `switch` by id returning one all build and run. Task 2.1 takes the fallback: a per-host table of factories keyed by worker id. |
| `worker-shared-buffer` | PASS. A 4 MiB `SharedArrayBuffer` frame with `Atomics.wait`/`notify` round-trips between threads in 0.26 ms a frame natively (Bun 0.31). A `postMessage` copy of the same frame: 0.40 ms natively, 0.73 ms under Bun. |
| `fork-session` | PASS. `child_process.fork()` of a module path re-executes the binary; `process.send` works both ways; arguments start at `process.argv[2]`. |
| `broadcast-channel` | PASS with `node:worker_threads`' `BroadcastChannel` across a worker. The global `BroadcastChannel` is the unimplemented one (SC2020 when constructed, per scriptc's globals docs): import the class. |
| `skia-frame-static` | **PASS.** One Skia frame in an SDL window from a scriptc executable that links a static `libyore-skia.a`, the Skia archives and static SDL3 through a format-7 manifest: 19.6 MB, links only system frameworks, `libc++`, `libobjc` and `libSystem`. The captured PNG and the raw RGBA readback are byte-identical to the Bun run against the dylib; first frame 0.2–0.3 s on both (window and Metal setup). Two scriptc refusals on the way, both avoided without `any`: a `.buffer` read on a union of typed arrays (SC1090) and `ArrayBufferView` (SC2020). Runs outside the sandbox only (no display inside it). Details in its README. |
| `wasm-from-bytes` | **PASS through the typed Wren loader and Wasmtime (D5).** Both runtimes print the same loop sum, sorted list, UTF-8 host reply and reversed binary reply, and complete 2,002 suspending host calls. The current probe replaces the earlier failing Emscripten-glue experiment; no glue or scriptc wasm translation is used. It reads the wasm from disk through the host seam; `.incbin` asset transport remains Phase 6. The strict indexed-access follow-up fixes bounded reads in `wasm-api.ts` and rejects an unknown host function id. |

## Reproduce

`bun run native:scriptc:types [entry …]` is the fast TypeScript loop. It uses
`lib.es2025` plus scriptc's ESNext slices and pinned ambient declarations, with
no DOM or automatic `@types`. It inherits the first entry's nearest project
config, including `noUncheckedIndexedAccess`, `noImplicitOverride`, unused,
return and switch checks. A test verifies those flags and that unrelated
project roots and DOM declarations stay out. It returns the compiler's exit
status, including launch/config failures.

On the full `desktop-session.ts` graph after main `0702299fa`, it reports 700
TypeScript diagnostics in roughly 6–10 s on the shared machine. These are the
remaining platform-boundary migration work, not a passing desktop compile.
The old graph's comparison covered all 519 preflight locations in a 177 s
coverage run. Counts have changed since then: do not use that comparison as a
current coverage claim. This fast loop skips JavaScript diagnostics and cannot
see scriptc's lowering rules (SC1090, SC2020, etc.); the coverage ratchet remains
the count of record.

`toolchain.mjs` builds Yore's fork of the compiler,
[codebutler/scriptc](https://github.com/codebutler/scriptc), at the commit it
pins (`SCRIPTC_REF`), separately from repository dependencies. It needs Node 24
or later, network access for the clone and pnpm, and Homebrew `llvm@22`,
`cmake` and `ninja`. Both the runtime pack and LLVM codegen helper build from
the pinned checkout; a matching npm package version does not guarantee the
helper contains that commit's fixes. The build is cached under
`~/Library/Caches/Yore Native/scriptc-<ref>` and reused while both the pin and
preparation recipe match. Existing same-ref caches with an npm helper are
rebuilt once. The script prints the cached `scriptc-cli` wrapper's path.


```sh
work=$(mktemp -d /tmp/yore-scriptc.XXXXXX)
export SCRIPTC=$(node scripts/native/scriptc/toolchain.mjs)
"$SCRIPTC" --version
SCRIPTC="$SCRIPTC" bun scripts/native/scriptc/build-probe.mjs "$work/build"

mkdir "$work/isolated"
cp "$work/build/drag" "$work/isolated/drag"
(
  cd "$work/isolated"
  env -i PATH=/usr/bin:/bin HOME="$work/isolated" \
    /usr/bin/sandbox-exec \
    -p '(version 1) (allow default) (deny file-write*) (deny network*)' ./drag
)

bun scripts/native/scriptc/signals.ts
bun scripts/native/scriptc/widgets.ts
"$SCRIPTC" build scripts/native/scriptc/signals.ts -o "$work/signals"
"$work/signals"
# This gate still fails; retain its diagnostics.
"$SCRIPTC" build scripts/native/scriptc/widgets.ts --print=diagnostics \
  -o "$work/widgets" > "$work/widgets.json"
```

`sandbox-exec` cannot create its sandbox from some already sandboxed environments;
run that verification from a normal terminal. Do not treat an unsuccessful
sandbox launch as a successful no-extraction test.

scriptc's CLI describes `--node-islands=off` as **report-only**. It is not
sufficient evidence of an engine-free build. Inspect the resulting executable
and run with writes denied; reject any requirement for a libnode sidecar or
runtime extraction.

References: [native FFI](https://scriptc.dev/docs/ffi),
[native program objects](https://scriptc.dev/docs/native-objects),
[CLI](https://scriptc.dev/docs/cli).

## Desktop/Calc slice

The default coverage entry is now `slice-session.ts`, with its own baseline.
See [S.1 status, graph gates, and measured S.2 blockers](slice.md). The slice
uses the real shell and Calc WAP; native scriptc host bindings remain explicitly
unavailable until S.3/S.4. The Bun desktop remains the full reference build.

## Persistent preference host

`preferences.ts` implements the real native storage contract through statically
linked SQLite, using the Bun desktop's existing database filename and schema.
Its shared policy has no Bun/V8 imports. The retained [differential probe](probes/preferences/README.md)
checks existing data, transaction rollback, notifications, lifecycle and
cross-process/cross-runtime persistence against the unchanged Bun host.
This is an independent host unit; `slice-session.ts` still refuses the missing
desktop host composition.
