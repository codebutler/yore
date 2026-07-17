# vendor/stuffit — StuffIt (.sit) decoder (wasm)

`stuffit.wasm` decodes classic Macintosh **StuffIt** archives — both the old
`SIT!` format (StuffIt 1.x–4.x) and StuffIt 5.0 — preserving each entry's data
fork, resource fork, and Finder type/creator/flags. The Archiver app uses it
so `.sit` files unpack into real Mac records (`forks.rsrc` + `macType`/
`macCreator`), the same single-record-with-xattrs model as MacBinary (see
`docs/classic-mac-vfs-plugin-plan.md`).

## Provenance

- **Upstream:** [benletchford/stuffit-rs](https://github.com/benletchford/stuffit-rs)
  — a Rust StuffIt parser/decompressor. License: MIT OR Apache-2.0 (both
  copied here as `LICENSE-MIT` / `LICENSE-APACHE`).
- **Pinned commit:** `913149c4f77bb97c2852c66501f27833248f3842`.
- **Compression methods supported:** 0 (store), 13 (LZ+Huffman — the
  real-world workhorse), 14 (deflate), 15 (Arsenic / arithmetic coder).
  Older classic-only methods (1 RLE90, 2 LZW, 3 Huffman, 5 LZAH) and the
  newer StuffIt X (`.sitx`) container are **not** covered by upstream; a
  `.sit` using one of those, or a `.sitx`, fails to open with an error rather
  than producing garbage. Encrypted archives are not supported.

## What's in here

- `shim/` — a tiny Rust `cdylib` (`stuffit-wasm-shim`) that wraps the upstream
  crate in a flat C ABI callable from JS: a bump allocator (`sit_alloc`/
  `sit_free`), `sit_open`/`sit_close`, scalar metadata getters
  (`sit_type`/`sit_creator`/`sit_flags`/`sit_mtime`/`sit_data_ulen`/
  `sit_rsrc_ulen`/`sit_name_ptr`+`sit_name_len`/`sit_is_folder`), on-demand
  fork decompression (`sit_fork` + `sit_out_len`, borrowing into a one-slot
  cache), and last-error strings. No wasm-bindgen — the JS loader
  (`js/stuffit/`) instantiates the module and calls these exports directly.
  This is the **editable source**; `stuffit.wasm` is a build output.
- `stuffit.wasm` — the committed build artifact (runs as-is).
- `build.sh` — rebuild recipe. Clones the pinned upstream, drops `shim/`
  beside it (its `path` dependency), builds `wasm32-unknown-unknown` release,
  and (if `wasm-opt` is present) `-Oz`-optimizes into `stuffit.wasm`.

## Rebuilding

Needs the Rust toolchain (NOT in the default dev container — install per
session):

```sh
rustup target add wasm32-unknown-unknown
bash vendor/stuffit/build.sh
```

Never hand-edit `stuffit.wasm` — edit `shim/src/lib.rs` (or bump `PIN` in
`build.sh`) and rebuild. To pull upstream fixes, update `PIN` to the new
commit and re-run `build.sh`.
