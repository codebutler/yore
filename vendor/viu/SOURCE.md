# viu — generated source provenance

Rebuild with `bash vendor/viu/build.sh`; do not edit this generated file.

- CLI: [codebutler/viu](https://github.com/codebutler/viu/tree/fede0cd794346676ae748322c6f36a907b1497a3), exact commit `fede0cd794346676ae748322c6f36a907b1497a3`.
- Original CLI: [atanunq/viu](https://github.com/atanunq/viu), version 1.6.1, base `5733be5f8b18c54495123725e7f13cc5ec23ee68`.
- Renderer: [codebutler/viuer](https://github.com/codebutler/viuer/tree/b25fd0a7529b5a8be8dce09713d14c50a2d5f4c9), exact commit `b25fd0a7529b5a8be8dce09713d14c50a2d5f4c9`.
- Original renderer: [atanunq/viuer](https://github.com/atanunq/viuer), version 0.11.0, base `ed329e5c01d0aa0f65eae25fdb34e8cb87e5eac5`.
- Toolchain: Rust `1.98.0`, `wasm32-wasip1`, release profile, committed Cargo.lock.
- Artifact SHA-256: `cb2859022d49abc6b4e8dbf45855602e27e8423e41429b45b9605122e73992fc`.
- License: viu/viuer MIT; dependency notices in `THIRD-PARTY-LICENSES.txt`.

The generic WASI source port uses environment-based terminal capabilities,
standard ANSI cursor commands, direct Kitty transfers, and PWD initialization.
Native builds retain their original terminal and signal handling. No GLib,
ImageMagick, npm package, or application-specific WASM imports are required.

See [README.md](README.md) for usage, limits, and the fork-first update procedure.
