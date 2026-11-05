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

After the Task 0.3 capability probes (#2334) are present:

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
libraries only. The reusable runner above still needs an end-to-end run after
#2334 lands; the first proof used the same sources with an explicit scratch
build and manifest.

`bindings.ts` connects this ABI to the shared Skia objects. That complete object
layer is **not compiled yet**. Its first coverage run reached lowering with 68
failed statements, principally local classes with private fields, generic
helpers, typed-array unions, and vendored CSS parser constructs. The subsequent
ABI buffer narrowing was verified in the isolated native proof; the complete
object-layer coverage has not been rerun. ANGLE worker surfaces remain explicitly
unavailable in this static adapter. This is not the desktop/Calc acceptance gate.
