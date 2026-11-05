# scriptc feasibility probes

These probes retain Yore's UI implementation. They do not switch the desktop
runtime or use Vercel Native SDK. The target is a native executable that needs
no extraction or adjacent non-system libraries.

## Results: macOS arm64, scriptc 0.4.7

- **Static FFI works.** `drag.ts` imports the unchanged toolkit drag math and
  calls a C function linked from an archive. The executable prints
  `{"snapped":24,"offset":-0.25,"eased":23.75}`. `otool -L` lists only
  `/usr/lib/libSystem.B.dylib`; `nm` shows `yore_scriptc_check_drag` defined in
  the executable and no `dlopen` or Node-island symbols. A copy ran from an
  otherwise empty directory with an empty environment except `PATH` and `HOME`,
  under a sandbox denying all writes and networking. This establishes no
  extraction for this probe, not for the desktop.
- **Our reactive implementation does not compile unchanged.** `signals.ts`
  passes under Bun, including update and disposal checks. scriptc reports
  SC1090 for `createRoot`, `solidGetOwner`, `createSignal`, and `createMemo`,
  plus two dependent SC2004 errors. A separate minimal `.mjs` + `.d.mts`
  reproduction also fails SC1090; without the adjacent declaration it compiles.
  This is narrower than evidence that Solid's runtime is unsupported. A scratch
  copy pointing directly at the same Solid source without its declaration,
  removing `createSignal<T>`'s type argument and annotating the disposer,
  gets further but fails SC2003 converting the inferred getter into `() => number`.
  None of those exploratory rewrites were applied to the framework.
- **Widget construction is blocked at type checking.** `widgets.ts` uses the
  real Box and Button classes and passes under Bun. scriptc reports 14 SC0001
  errors: eight missing `Worker` declarations, five implicitly typed worker
  error callbacks, and one missing `OffscreenCanvas`. These occur in the
  reachable source/type graph before native lowering. No coverage percentage
  or successful rendered UI is claimed. Adding the entire DOM declaration
  library in a separate scratch probe caused conflicts with scriptc's builtins;
  a dedicated host declaration boundary is needed instead.

The next gate is compiling the reactive seam and constructing the real widgets.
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
# The following compilation gates currently fail; retain their diagnostics.
"$SCRIPTC" build scripts/native/scriptc/signals.ts --print=diagnostics \
  -o "$work/signals" > "$work/signals.json"
"$SCRIPTC" build scripts/native/scriptc/widgets.ts --print=diagnostics \
  -o "$work/widgets" > "$work/widgets.json"
```

`sandbox-exec` cannot create its sandbox from some already sandboxed environments;
run that verification from a normal terminal. Do not treat an unsuccessful
sandbox launch as a successful no-extraction test.

scriptc 0.4.7's CLI describes `--node-islands=off` as **report-only**. It is not
sufficient evidence of an engine-free build. Inspect the resulting executable
and run with writes denied; reject any requirement for a libnode sidecar or
runtime extraction.

References: [native FFI](https://scriptc.dev/docs/ffi),
[native program objects](https://scriptc.dev/docs/native-objects),
[CLI](https://scriptc.dev/docs/cli).
