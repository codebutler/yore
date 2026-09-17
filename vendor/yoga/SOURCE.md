# Yoga with current grid integration

Base: official react/yoga main at
`f42d532527974a4504e644f6836946ad108d4133`.
Grid algorithm: PR 1865 at
`e97b4fd5ccd7df2ba30dc6211fb3bd7bf06d4294` (MIT, same upstream license).

`current-grid.patch` adds the proposal's four grid algorithm source files and
layout dispatch to current upstream. It preserves upstream's newer lazy grid
style storage, flex changes, and C/WASM bindings. New typed grid setters use the
current C API rather than restoring embind. Explicit recursive `Node.dispose()`
supplements upstream finalization, unregisters callbacks and the GC finalizer,
and detaches native nodes before releasing them.

Build adjustments: recursively include grid sources; export HEAPU16 alongside
upstream heap views to satisfy Emscripten's big-endian helper/Closure compiler.
The resulting bundle embeds WASM and has no runtime network dependency.

Rebuild: `bash vendor/yoga/build.sh [cached-upstream-source.tar.gz]`.
Requires Python 3 (upstream enum generation), Bun 1.4.2, TypeScript 7.0.2 (repository), Emscripten 6.0.9, CMake, Ninja.
The script applies readable source changes, builds the artifact, emits official
declarations including the new methods, and runs the grid geometry probe.
Never edit the generated bundle or declarations.

Validated: equal tracks, span wrapping, intrinsic rows, nested flex/grid,
resize, reorder, padding, and idempotent disposal. Against the previous
`983008479dc44b64503071c9ee8d76c6704ff309` pin, the integration also passed
718 JavaScript upstream/proposal tests (25,360 assertions). That historical
result has not been rerun against this refreshed bundle. Replay with
`bun scripts/renderer/check-yoga-upstream.mjs <current checkout> <grid checkout>`.
The fixed-minimum track correction and its regression probes are documented in
`GRID-PATCH.md`. Single-track fixed/flexible auto-fill columns are implemented by the source patch
and typed bindings; see `GRID-PATCH.md`. Max-content tracks are supported through regenerated enums and native intrinsic
sizing. Calculated Grid tracks preserve a percentage coefficient and absolute
point offset in a Grid-only sizing function, so intrinsic axes use Yoga's native
two-phase percentage resolution. The typed binding rejects non-float32 values
and unsupported calculated `minmax()` bounds before mutating a track list.
Min-content automatic rows and column-subgrid host contributions use resolved
inline-width measurement. Minimum-inline contributions/column tracks remain work
in progress.
This is a newly rebuilt dependency, not the historical v2 fork/binary.

Upstream revision `f42d532527974a4504e644f6836946ad108d4133`
includes the flex first-pass fair-share correction behind
`Errata::FlexFirstPassUsesRunningTotals`. Yoga enables that compatibility
erratum on new configs by default. The private retained-layout adapter clears
only this bit when it creates a config, activating the corrected distribution
while preserving Yoga's other defaults. The current native source suite passes
909 tests.
