# skia-frame-static

Can one Skia frame, drawn in an SDL window, come from a scriptc executable that
links a **static** `libyore-skia.a` and **static** SDL3 through a format 7 FFI
manifest, and does it match the same drawing under Bun (bun:ffi against the
dylib)? **Yes: it builds, links, opens the window, presents, and the two
captures are byte-identical.**

Measured 2026-11-04 on macOS 27.0 arm64 (Retina, scale 2), scriptc 0.4.7
(fork `dbfc88bf`), Bun 1.4.2, Skia `e2def78f` from the verified cache
`pc-agent-skia-1557` (its `sourceCommit` and patch-set hash match
`vendor/skia/manifest.json`), SDL 3.4.16.

## Files

- `frame.ts`: the drawing, shared by both runtimes. It follows
  `sdk/platform/native/skia/ffi.ts`: `ys_host_create` → `ys_host_poll`
  (revision) → `ys_frame_acquire` → draw on the output surface (`info[1]`) →
  `ys_frame_present(…, -1)` → read back, snapshot, PNG → release every handle →
  `ys_host_close`. It clears, draws a red rect, a half-transparent green rect
  over it and a blue circle, then prints sampled pixels and an FNV-1a hash of
  the whole RGBA readback, and writes `<label>.png` / `<label>.rgba` to argv[2]
  or `$TMPDIR/skia-frame-static/out`.
- `contract.ts`: the `SkiaAbi` slice of `abi.h` both implementations satisfy.
  Every C `(pointer, size_t)` pair is one `Uint8Array` argument.
- `abi.ts` + `main.ts`: scriptc. Signature-only `declare function`s bound by
  `ffi.json`.
- `abi.bun.ts` + `main.bun.ts`: Bun. The same descriptors `ffi.ts` uses
  (`buffer`, `buffer_length`).
- `ffi.json`: format 7. 22 bindings over the real ABI with no C shim.
  Libraries: `libyore-skia.a`, the cache's 23 Skia archives and `libSDL3.a`.
  System libraries: `c++` and `objc`. 24 frameworks.
- `build.mjs <outdir> [--run]`: static SDL3 (cmake, the shared build's
  configure line with `SDL_STATIC=ON SDL_SHARED=OFF`), `libyore-skia.a` (the
  dylib's 13 sources from `build-skia-ffi.mjs`, compiled one object each with
  its flags minus `-dynamiclib`, without ANGLE), the dylib via
  `build-skia-ffi.mjs`, a link dir that holds the manifest's relative paths,
  then `scriptc build main.ts --ffi`. Heavy artifacts are cached in
  `$TMPDIR/skia-frame-static/cache`. The last stdout line is the executable.
  `--run` runs both, compares stdout/PNG/RGBA, and fails if either run or comparison fails.
- `expected.txt`: the Bun run's output without `time ` lines. Both runtimes
  produce it exactly.

## Results

| | |
|---|---|
| Static SDL3 build | 43 s, `libSDL3.a` 4.6 MB |
| `libyore-skia.a` | 13 objects, 0.94 MB, 7.9 s |
| `scriptc build` | 2.4 to 4.7 s, no errors or warnings, `LC_BUILD_VERSION` minos 14.0 |
| Executable | 19,593,384 bytes (17.8 MB after `strip`). It links only system frameworks, `libc++`, `libobjc` and `libSystem`. |
| Dylib (Bun reference) | `libyore-skia.dylib` 25.0 MB, plus `libSDL3.0.dylib` 2.9 MB |
| Window | Opened and was visible after present (`ys_host_poll` hidden flag 0). The probe holds it for 500 ms and closes it. `closed: live 0` means every handle was released. |
| PNG | 800×600, 4005 bytes. **Byte-identical** between Bun and native. |
| Raw RGBA readback | 1,920,000 bytes. **Byte-identical**, FNV-1a `cdd3d94f`. |
| Presents before the first frame | 1 in every run (never `2`, no backpressure) |

Time to first frame is measured in process, from the start of `runFrame` to the
return of the first successful `ys_frame_present`:

| | host_create | first frame | total, including the 500 ms hold | process start to first line |
|---|---|---|---|---|
| Bun | 164–186 ms | 204–233 ms | 777–816 ms | 33–44 ms |
| native | 158–246 ms | 197–303 ms | 747–971 ms | 9–17 ms |

The two runtimes take the same time to the first frame. That time is window
and Metal setup inside the library. The native executable starts about 25 ms
sooner. The wall-clock totals of the runs (Bun 809–1170 ms, native 934–989 ms)
are within noise of each other.

## Refresh after strict indexed access (2026-11-05)

Rebuilt against main `0702299fa` with the same pinned compiler and cached
Skia/SDL sources. The probe now reads the PNG dimensions with a bounds-checked
`DataView`; fixed-size ABI spans and bounded hash-loop reads retain their
known index invariants. The executable is 19,593,208 bytes, and `otool -L`
still lists only system frameworks and `/usr/lib` libraries.

Both runs exit zero, print every expected line, present once, release all
handles, and produce the same 800×600 frame. Visual inspection confirms the
dark background, red rectangle, translucent green rectangle and overlap,
and blue circle. PNG SHA-256 on both runs is
`ac65b3854ea7fcccb7522c3f7f7ad94d4d7c406e9894e9a8cb4f94d72d3a5870`;
RGBA SHA-256 is
`2409e29287fbf9535b81f7515f01c3a015e1bc4cc88fc129fbcd85d4de115a4a`.
First-frame timing under concurrent repo checks was 388 ms Bun / 351 ms
native; these noisy rerun timings do not replace the original quiet-run range.

## What it took (findings for the real desktop's manifest)

- **scriptc lowering.** Two forms of a shared helper failed, and both errors
  are recorded verbatim. A helper that views any typed array as bytes:
  ```
  frame.ts:14:18 - error SC1090: reading 'buffer' on a union-typed value (every arm must be an
  object/record with a same-typed field 'buffer'; narrow first: …) is not supported yet
    const bytesOf = (view: Float32Array | Float64Array | Int32Array) =>
      new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  ```
  ```
  frame.ts:15:18 - error SC2020: 'ArrayBufferView<ArrayBufferLike>' is part of the standard
  library types but has no scriptc lowering yet
  ```
  The generic fix is to allocate each span as a `Uint8Array` first and make
  the typed view over its `.buffer`. This compiles on both runtimes.
- **`ys_error` without a shim.** Format 7 has no string returns. `ys_error` is
  bound as a `pointer` return (bigint), and libc copies the text out: `strlen`
  (`pointer` → `u64`) then `bcopy(src, dst, len)`, whose trailing `(dst, len)`
  is one `mutable-bytes` span. The `error probe:` line exercises this path, and
  it reads `"stale handle"` on both runtimes.
- **The link needed no `-ObjC` and no `-force_load`.** `file-receive.mm` holds
  one category, `NSFilePromiseReceiver (Yore)`. The Skia archives have none. The
  category is in the executable anyway, because `metal.o` references
  `file-receive.o`. A future source whose only content is a category would be
  silently dropped from a static archive, because the manifest cannot pass
  `-ObjC`. If that happens, list that object directly in `libraries`.
- `system_libraries: ["c++", "objc"]` is required because scriptc links with a
  C driver. `iconv` is not needed.
- `size_t` maps to `u64` (a `bigint`) in format 7. This probe needs none,
  because every `size_t` in the ABI is the length half of a span, and a
  separate `size_t` parameter (`ys_pixels_read`'s stride) would be `u64`.

## Caveats

- The window needs the window server. Inside the Seatbelt sandbox,
  `ys_host_create` fails with `The video driver did not add any displays`.
  Both runs were made outside it.
- `main.bun.ts` finds the dylib through `YORE_SKIA_DYLIB`, or through the
  symlink `build.mjs` leaves at `$TMPDIR/skia-frame-static/libyore-skia.dylib`.
  Run the build and the Bun entry in the same environment, because the
  sandboxed and unsandboxed `$TMPDIR` differ. This was verified as the runner
  will do it: `node build.mjs <fresh dir>`, then `bun ./main.bun.ts` and the
  printed executable with no arguments, all in one unsandboxed shell with the
  probe directory as cwd. Both matched `expected.txt`, and their default-path
  PNGs were byte-identical.
- "Visible" is SDL's window flag after present, not a screen capture. The
  captured frame is a snapshot of the presented output texture.
- The pixel numbers assume a scale-2 display (800×600 device pixels). On a
  scale-1 display `expected.txt` would differ, but both runtimes would still
  match each other.
