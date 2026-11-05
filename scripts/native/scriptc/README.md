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

## Reproduce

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
