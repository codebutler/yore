# vendor/pdfium — PDFium, compiled to WebAssembly

`pdfium.wasm` is Yore's PDF engine on every host. It opens documents (with
their passwords), reads their outlines and text, and draws pages. The
browser, the native macOS desktop, iOS and packaged apps all run this one
module in a worker (`sdk/platform/pdfium/`).

## Provenance

- **Upstream:** [PDFium](https://pdfium.googlesource.com/pdfium/), Chromium's
  PDF library. License: BSD-3-Clause (`licenses/pdfium.txt`).
- **Build:** the prebuilt `pdfium-wasm.tgz` from
  [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries).
  Its build scripts are MIT (`LICENSE`).
  - Release: `chromium/8218` (PDFium 161.0.8218.0; `VERSION`), published
    2026-12-20.
  - Archive sha256: `9e28d3110d90ff6b44a9f81e0c38ee12a5eebc8bc86254653ed07ba49a1397d7`.
  - GN arguments: `args.gn`. No V8 and no XFA; a complete static library with
    Rust enabled.
- **Third-party licenses:** `licenses/` holds those of FreeType, HarfBuzz,
  ICU, libjpeg-turbo, OpenJPEG, LittleCMS, zlib, Abseil, the Rust standard
  library and the rest, as shipped in the archive. Credits list them all
  (`sdk/system/apps/credits.ts`, `pdfium`).

PDFium is not built from source here.

## What is vendored, and what is not

- `pdfium.wasm` is the module, used as shipped (5.6 MB).
- The archive's emscripten glue (`lib/pdfium.js`) is **not** vendored. It is
  a classic script that installs a `Module` global, an in-memory file system
  and a TTY. `sdk/platform/pdfium/wasm.ts` is the module's loader instead. It
  supplies the 37 imports the module needs: the file-system calls answer
  "no such file", stdout/stderr go to the console, and setjmp/longjmp follows
  emscripten's `invoke_*` protocol. A release that imports something new
  fails to instantiate, naming the import.
- The headers are not vendored. The exports the engine calls are listed in
  `wasm.ts`, and their signatures are in the release's `include/` headers.

## Fonts

The build has no system fonts. Fonts a PDF embeds draw as they should. A
font it only names (the standard 14, or a common family) draws with PDFium's
built-in Foxit fonts. CJK text in a font the PDF does not embed has no font
to draw with.

## Refreshing

Edit `release`, `url` and `sha256` in `fetch.sh`, then run it:

```sh
bash vendor/pdfium/fetch.sh
```

It downloads the archive, verifies its sha256, and replaces `pdfium.wasm`,
`LICENSE`, `VERSION`, `args.gn` and `licenses/`. Afterwards:

- run `bun test sdk/platform/pdfium`;
- update this file and the version in `credits.ts`;
- check that `credits.ts` lists every file in `licenses/`.
