# unkernel and wland

Yore loads the browser SDK from `dist/web.mjs`. Keep its chunks and wasm sidecars at their relative URLs. The single-CPU kernel includes the kw base initramfs and the ext4 data-disk template. The wland engine and its stream adapter live in `wland/`.

## Rebuild

The checked-in artifacts were built on arm64 NixOS and arm64 macOS (see "Build environment" below), not on x86-64. `vendor/unkernel/build.sh` is written for a Linux host with Git, clang ≥21 and LLVM tools, CMake, Ninja, GNU Make, GCC, flex, bison, bc, Python 3 with PyYAML and Mako, e2fsprogs, Meson, pkg-config and the usual GNU shell utilities. Install Zig 0.16.0, Node with JSPI, pnpm 12.14.0, Bun, Rust with the wasm32-unknown-unknown target, and shasum. The fork downloads and verifies the kernel source, patched linker inputs, Binaryen 133, Emscripten 6.0.13 and guest dependencies. Its `.agents/toolchain.md` describes these inputs.

The build prints its scratch directory. Set `BUILD_DIR` to choose an empty directory on a case-sensitive filesystem. For a split-host build, use `build.sh fetch`, run the commands in `native()` on the build hosts, and run `build.sh package` with the same `BUILD_DIR` after copying the native outputs back. Packaging verifies the source refs, reads the ABI from the compiled kernel, and writes the hashes in SOURCE.md.

To update, change the two fork commits in build.sh, rebuild from clean source, then run:

```sh
bun test vendor/unkernel/pin.test.ts scripts/vendored-engine-imports.test.js
```

## Build environment for the checked-in runtime

* On arm64 NixOS, clang 21.1.7 compiled the patched Linux tree. The linker used the fork's LLVM 22.1.8 patch series and Binaryen 133 lowered the result. The emulator archive came from a clean Zig 0.16.0 JIT build. The release initramfs uses the BusyBox APK pinned in `guest/base/pins.sh`.
* On arm64 macOS, Emscripten 6.0.13 built virglrenderer from the tag and patches in `gl/wasm/pins.sh`. The macOS tool archive for that build is `mac/<EMSCRIPTEN_BUILD>/wasm-binaries-arm64.tar.xz` on the same release host (SHA-256 `3d8ced05935fbef5b3edda4252dce260004860bf8d579617f13d417338aa4cac`). Extract it into `vendor/toolchain/emscripten-6.0.13` in the fork before running `gl/wasm/build.sh all`. Use physical paths and GNU tar, findutils and coreutils for the base and data-disk builds.
* The Vulkan translator used Rust 1.100.0-nightly (f7d782a3b) with the fork's Cargo.lock. The SDK used Node 26.13.1 and the fork's frozen pnpm lockfile. Bun 1.4.5 bundled the two wland browser entries.
