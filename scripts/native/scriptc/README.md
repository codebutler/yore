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
compared). Measured 2026-11-04 on macOS arm64 at the pinned `SCRIPTC_REF`.

| Probe | Result |
|---|---|
| `worker-through-argument` | **The asked form fails; four others pass.** `new Worker(url)` with the URL a function parameter, or an object-table entry (`new Worker(TABLE.child)`), is refused at build time: SC2020 "'this Worker entry point' … has no scriptc lowering yet", hint "the worker entry must resolve to a statically compiled source file". A literal `new Worker(new URL("./x.ts", import.meta.url))`, a `const` alias of that URL, a table of factories each holding a literal, and a `switch` by id returning one all build and run. Task 2.1 takes the fallback: a per-host table of factories keyed by worker id. |
| `worker-shared-buffer` | PASS. A 4 MiB `SharedArrayBuffer` frame with `Atomics.wait`/`notify` round-trips between threads in 0.26 ms a frame natively (Bun 0.31). A `postMessage` copy of the same frame: 0.40 ms natively, 0.73 ms under Bun. |
| `fork-session` | PASS. `child_process.fork()` of a module path re-executes the binary; `process.send` works both ways; arguments start at `process.argv[2]`. |
| `broadcast-channel` | PASS with `node:worker_threads`' `BroadcastChannel` across a worker. The global `BroadcastChannel` is the unimplemented one (SC2020 when constructed, per scriptc's globals docs): import the class. |
| `skia-frame-static` | **PASS.** One Skia frame in an SDL window from a scriptc executable that links a static `libyore-skia.a`, the Skia archives and static SDL3 through a format-7 manifest: 19.6 MB, links only system frameworks, `libc++`, `libobjc` and `libSystem`. The captured PNG and the raw RGBA readback are byte-identical to the Bun run against the dylib; first frame 0.2–0.3 s on both (window and Metal setup). Two scriptc refusals on the way, both avoided without `any`: a `.buffer` read on a union of typed arrays (SC1090) and `ArrayBufferView` (SC2020). Runs outside the sandbox only (no display inside it). Details in its README. |
| `wasm-from-bytes` | **FAILS: the vendored Emscripten glue does not run under scriptc.** It builds (the glue is untyped, so it compiles to the dynamic tier) and fails at run time, at one gap after another (each found by working around the one before in a scratch copy): SC1031, destructuring a dynamic import's namespace (`const{createRequire}=await import("node:module")`, the glue's Node branch); SC2020, calling `createRequire` from that namespace; with the Node branch off, SC1042, `&&` over mixed types (`globalThis.TextDecoder && new TextDecoder()`); then SC2002, a record-shape mismatch on the glue's own import object (`{ env: wasmImports, … }`). The same program under Bun, with the glue given an `instantiateWasm` hook and the bytes, prints the expected lines (glue load 4 ms, run 14 ms). wasm-api.ts itself is not in question (the Linux runtime runs on it). Recording `scriptc coverage`'s wasm output for Wren, Yoga and CanvasKit is moot under D5: no build-time translation. |

## Reproduce

`bun run native:scriptc:types [entry]` is the fast loop: plain `tsc` with
what scriptc type-checks against (`lib.es2025` plus the pinned toolchain's
`packages/compiler/ambient/` declarations; no DOM, no webworker lib). On
`desktop-session.ts` it reported 650 error locations in 3.3 s, covering all
519 of `scriptc coverage`'s preflight, which took 177 s. It cannot see
scriptc's lowering errors, so the coverage ratchet stays the count of record.


`toolchain.mjs` builds Yore's fork of the compiler,
[codebutler/scriptc](https://github.com/codebutler/scriptc), at the commit it
pins (`SCRIPTC_REF`), separately from repository dependencies. It needs Node 24
or later, network access for the clone, pnpm and the codegen helper, and
Homebrew `llvm@22` for the runtime pack. The build is cached under
`~/Library/Caches/Yore Native/scriptc-<ref>` and reused while the pin stays the
same; the script prints the path of the cached `scriptc-cli` wrapper.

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
