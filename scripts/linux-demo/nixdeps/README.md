# nixdeps — wasm32-linux-musl build recipes for the Nix port (#139)

`build-sysroot.sh` cross-compiles the **Layer-1 leaf dependencies** of the
in-guest Nix port (issue #139) to the `wasm32-linux-musl` guest ABI and
assembles a `sysroot/{lib,include}` that later layers link against. Each library
here is a *leaf* — no heavy dependencies of its own — and each has been verified
running in-guest (exec'd from pc's VFS over 9P under the NOMMU cooperative
kernel) via the matching `exec-*.mjs` harness in this directory.

This is the reproducible form of what issue #139's dependency ladder needs
before Nix itself can be cross-compiled. The lower rows of the table (openssl
`libssl`, curl, boost_url, git2 stubs) are the **Layer-2** deps specific to Nix
itself; the rest are the Layer-1 leaves.

## What it builds

| Library | Version | Recipe | Verified in-guest |
|---------|---------|--------|-------------------|
| zlib | 1.3.1 | object list → `libz.a` | deflate/inflate roundtrip |
| bzip2 | 1.0.8 | object list → `libbz2.a` | compress/decompress roundtrip |
| xz / liblzma | 5.4.6 | autotools (`--host` cross) | preset-0 encode/decode |
| libsodium | 1.0.19 | autotools | Ed25519 sign/verify + BLAKE2b |
| sqlite3 | 3.45.1 | amalgamation → `libsqlite3.a` | SQL + 9P file I/O + fcntl locking |
| brotli | 1.1.0 | object list → `libbrotli{common,dec,enc}.a` | compress/decompress roundtrip |
| libarchive | 3.7.4 | autotools (uses zlib/bz2/lzma) | ustar tar write/read roundtrip |
| openssl (libcrypto) | 3.3.2 | `Configure linux-generic32 no-asm` → `libcrypto.a` | SHA256 + MD5 official vectors |
| editline | 1.17.1 | autotools → `libeditline.a` | links (readline/add_history); REPL line editor |
| blake3 | 1.5.4 | portable backend → `libblake3.a` | official empty + "hello world" vectors |
| toml11 | 3.8.1 | header-only (C++) | parse + typed lookup |
| nlohmann_json | 3.11.3 | header-only (`json.hpp` + `json_fwd.hpp`) | parse/dump (C++ path) |
| openssl (libssl) | 3.3.2 | same `Configure` → `libssl.a` | curl's TLS links `-lssl` |
| curl | 8.11.1 | autotools (openssl+zlib) → `libcurl.a` | https GET roundtrip (binary cache) |
| boost_url | 1.90.0 | C++ src → `libboost_url.a` | URL parse (Nix store URLs) |
| libgit2 | stubs | fail-at-runtime stubs → `libgit2.a` | links (a local nix-build never fetches git) |

Sources are fetched from canonical upstreams and **sha256-pinned** (see the
`fetch` calls); the build is hermetic against the pinned bytes.

Each library was exercised under the live NOMMU kernel during development. The
in-guest test pattern (see `exec-prog.mjs` for the canonical shape): build a
tiny round-trip test program against the library's `.a`, seed the resulting
`.wasm` into a `MemVfs`, boot the kernel, `exec` it from `/mnt/pc/Home`, and
assert its stdout + exit code.

## Usage

Needs the linux-wasm cross toolchain (the same one that builds the kernel /
guest clang — see `vendor/linux-wasm/SOURCE.md`). Stock apt `clang-18` also
works for these user libs.

```sh
LW_INSTALL=/path/to/linux-wasm/install \
REAL_LLVM=$LW_INSTALL/llvm/bin \
scripts/linux-demo/nixdeps/build-sysroot.sh           # all deps
scripts/linux-demo/nixdeps/build-sysroot.sh zlib xz   # a subset
```

Output lands in `$OUT/sysroot` (default `./out/sysroot`). The sysroot and source
cache are **not committed** — they are reproducible from this script.

## ABI notes (why the recipes look the way they do)

- **Guest C link flags**: `-Wl,-shared -Bsymbolic
  --no-entry --export-all --import-memory --shared-memory --import-table
  --no-merge-data-segments` plus `--export-if-defined=__set_tls_base
  --export-if-defined=__libc_handle_signal` (mandatory for any guest binary that
  may receive a signal — the host bridge calls those musl symbols on delivery;
  `--export-all` drops them as hidden). `-Bsymbolic` keeps `extern` data refs
  from becoming unsatisfiable `GOT.mem.*` imports.
- **Autotools deps** build through a `wcc` CC wrapper carrying both the compile
  *and* link flags (configure's "can the CC produce executables?" test must
  link). Because the guest link is `-shared` (musl's wasm TLS needs the
  `-shared`-synthesized `__tls_*`), configure mis-detects functions musl lacks,
  so each autotools recipe passes `ac_cv_func_*=no` overrides (libsodium's C11
  secure-zero fns; libarchive's Windows/BSD fns).

- **C++ deps** (boost_url) compile against the static libc++/libc++abi/libunwind
  from `$CXXRT` (`cxx-$VARIANT`) with `-fwasm-exceptions`. Boost.URL is built from
  the **full Boost 1.90.0 release** (sha-pinned) so the URL sources and their
  header deps come from one pinned tree — NOT the host apt `libboost-dev`, whose
  version varies and silently broke CI when older than the url module. The full
  `boost/` header tree installs into the sysroot so Nix's own `boost::url`
  compile resolves it there too.
- **git2 is stubbed, not built**: Nix references libgit2 only for
  `builtins.fetchGit`, which a local `nix-build` never invokes. The stubs
  (`../nixbuild/git2-stubs.c`, generated from the apt libgit2 headers) satisfy the
  link and fail loudly if ever called — far cheaper than cross-building git2.

Full rationale and the proven-dep history live in the issue-#139 notes; the
Layer-2 (Nix itself) dependency map is tracked alongside. With this script's full
dep set, `nix.wasm` cross-compiles from the recipe in `../nixbuild/`.
