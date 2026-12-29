# ANGLE Metal for the Bun GPU host

ANGLE is an external native dependency, not a vendored source tree or an npm
runtime. `manifest.json` pins ANGLE, the required Chromium build dependencies,
GN, Clang and LLVM inspection tools. `native.gn` selects the Metal backend and
its actual dependency closure. No Chromium browser installation is used.

The ANGLE revision matches the original browser-library interoperability proof:
`6dab7c7e742b528fd52233d3cc926e61b1e7d70d`. The recipe follows that revision's
standalone GN/Ninja build. Its pinned `DEPS` supplies all dependency revisions
and GN version; its pinned `tools/clang/scripts/update.py` supplies the compiler
version. Download archives have checked-in SHA-256 values. No upstream source
patches are applied.

Linux builds the same commit over the system's OpenGL ES with
`scripts/native/linux/build-angle.sh`: `linux.json` pins what it needs beside this, and
`native-linux.gn` chooses the backend ([more](../../docs/native-webgl.md#on-linux)).
The package has the notices of what is linked in: ANGLE, Abseil and zlib.

## Build

Requires macOS arm64, Bun, Git, Python 3, curl, unzip, tar, Ninja, and Xcode with
the matching Metal toolchain. Check `xcrun metal --version` before building.
If Xcode reports its Metal component missing, use Apple's supported
`xcodebuild -downloadComponent MetalToolchain`; after first installation,
`xcrun --kill-cache` may be needed to refresh its tool lookup. The build recipe
does not install or change Xcode itself.

```sh
bun scripts/native/build-angle-dependencies.mjs \
  --cache "$HOME/Library/Caches/Yore Native/angle" --fetch --build

# Subsequent builds reuse the source/object cache with no network access.
bun scripts/native/build-angle-dependencies.mjs \
  --cache "$HOME/Library/Caches/Yore Native/angle" --build

# Source/tool/artifact verification only: no downloads or compilation.
bun scripts/native/build-angle-dependencies.mjs \
  --cache "$HOME/Library/Caches/Yore Native/angle"
```

The default is four Ninja jobs; use `--jobs N` deliberately when sharing the
machine with other validation. Fetching requires explicit `--fetch`. Wrong
source revisions, modified tracked sources, corrupted tools, stale manifests,
and changed dylibs fail verification. Unknown/incomplete checkouts are never
reset or deleted; use a new cache or repair your own interrupted checkout.
Do not put the cache inside a Git worktree. Changing source/tool/configuration
pins requires rebuilding, not manually editing a verified manifest.

Outputs are `angle/out/YoreMetal/libEGL.dylib` and `libGLESv2.dylib`. A successful
build atomically publishes `verified-manifest.json`, recording source/config
identity, both library hashes, and compiler/SDK/Metal/Ninja versions. Tool
acquisition separately records hashes of extracted files. Runtime verification
only reads that manifest and the two local dylibs; it never runs build tools or
fetches anything. Toolchain/SDK differences can produce different binaries, so
output hashes are recorded per completed build rather than presented as a
cross-machine bit-for-bit guarantee.

System Apple Clang cannot compile this pinned Chromium build configuration:
it lacks several compiler flags the build requires. The recipe consequently
uses the exact Chromium Clang package and its matching `llvmobjdump` package
(`llvm-otool` is required by the macOS link wrapper), while Xcode supplies the
SDK, system C++ library, linker and Metal compiler. It uses neither Node nor
Node FFI. The generated `build/config/gclient_args.gni` contains the standard
standalone feature values with unrelated Dawn/OpenCL/test checkouts disabled.

## Scope and licenses

The build provides EGL/GLES with ANGLE's Metal backend. OpenGL, Vulkan, WebGPU,
null rendering, frame capture, and test executables are excluded. Yore's WebGL 1
implementation over it, its scope and its parity evidence are described in
`docs/native-webgl.md`.

ANGLE's BSD license is in the pinned checkout's `LICENSE`. Abseil, zlib, SPIR-V
headers/tools and build-tool licenses remain alongside their external sources;
JSONcpp is a pinned GN-graph dependency, not a separately shipped dylib. Any
future distributable must include the applicable dependency notices and satisfy
Apple's toolchain terms. This recipe is development acquisition/provenance,
not signing, notarization, or clean-machine release packaging. The normal
`bun run native:desktop` launcher uses a verified default cache automatically.
