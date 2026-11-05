# Static native Skia ABI

`symbols.ts` derives ordinary FFI calls from the same descriptors as Bun.
`generate.mjs` produces those adapters, the format-7 manifest, and C++ wrappers
for NUL-terminated string arguments. The wrappers copy scriptc's pointer/length
strings before calling the existing ABI. Buffers preserve their byte offset and
length; explicit typed-array narrowing keeps them in scriptc's supported types.

`callbacks.ts` binds the context-bearing accessibility ABI. A replacement is
installed before the previous registration is released. Clear and host close
retire the native callback synchronously before releasing its scriptc closure.
The no-op C release functions only mark that already-completed retirement to
scriptc; they must never clear a slot containing a newer callback.

The actual native host admits one SDL window per process. The probe exercises
replacement on that host, failure at registration, idempotent callback close,
and release after host close, then requires zero remaining native handles.
It also checks raster pixels, an offset Float32Array view and string arguments.
It does not rely on the executable's exit status alone: all expected output
lines must match.

With the Task 0.3 capability probe helpers (#2334, merged upstream) also present
in the checkout:

```sh
bun scripts/native/scriptc/skia/generate.mjs
bun scripts/native/scriptc/skia/prove.mjs /private/tmp/skia-static-api
```

The builder reuses Task 0.3's verified static Skia/SDL archives and compiles the
small bridge sources serially. Its environment variables select the same
pinned toolchain and native caches as that probe. No dependency is downloaded.

The isolated ABI proof has compiled and run with pinned scriptc `dbfc88bf8d66`:
pixels, offset spans, strings, actual AppKit callback replacement/retirement,
and zero native handles all passed. Its dynamic dependencies are macOS system
libraries only. The reusable runner above still needs an end-to-end run in a
checkout containing those probe helpers; the first proof used the same sources
with an explicit scratch build and manifest.

`bindings.ts` connects this ABI to the shared Skia objects. That complete object
layer is **not compiled yet**. Pinned coverage now reaches 6,281 statements with
**18 failed statements and no skipped functions**, compared with the initial
5,546 statements, 68 failures and five skipped functions. The remaining failures
are 17 sites in the unchanged CSS parser and `Function.name` in resource-kind
diagnostics. Neither behavior was replaced or disabled to lower the count.

Numeric helpers use their actual array types, timing retains the same callback,
and byte inputs are checked before selecting their representation. Resource,
surface, picture, recorder and paragraph private state lives in module classes.
The runtime-private owner identity rejects cross-owner resources; API-exposed
constructors still belong to their individual backend. Recorded-picture pixels,
offset byte views, sparse arrays, encoded buffers, disposal and foreign-owner
rejection pass bounded tests against a freshly relinked Bun library containing
the new C context exports. The real AppKit editing/callback test passes 2,245
assertions; five focused pixel, byte-input, color and ownership tests pass 62
assertions. The isolated native callback proof also passes again. The relink
reuses hash-verified bridge and dependency archives and retains only system
dynamic dependencies.

A real Bun desktop comparison against `95032951c`, using the same fresh C
library, enters `2 + 3 =` through the recorder's native input path. Both Calc
screenshots show `5` and match pixel for pixel at 1024 × 768; PDFKit opens the
two-page welcome document and both sessions shut down normally. Lint,
formatting and typecheck pass. The full one-worker repository suite passes
14,641 tests, with 137 skipped and no failures.

ANGLE worker surfaces remain explicitly unavailable in this static adapter.
This is not the desktop/Calc acceptance gate.
