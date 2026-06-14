# nixbuild — compiling & linking Nix to wasm32-linux-musl (#139 Layer 2)

This directory captures the **Layer 2** of the in-guest Nix port (issue #139):
taking the Nix source and **compiling + linking it to a `wasm32-linux-musl`
`nix.wasm`**, on top of the Layer-1 dependency sysroot
(`../nixdeps/build-sysroot.sh`).

**Status: the build gates are cleared.** Nix 2.34.7 *configures* (meson),
*compiles* (whole codebase), and *links* to a valid `nix.wasm` for wasm32. The
only unresolved symbols are the network/git fetch deps (`curl_*`, `git2_*`),
which are not needed for a local `nix-build` and are stubbed. What remains is
runtime bring-up (exec in-guest) and the Layer-3 stdenv — tracked in #139.

## The key finding: build the *guest* Nix with stock clang-21

Nix uses C++20/23 features (deducing-this recursive lambdas, `constexpr
std::string`) that crash or are unsupported by the **clang-18** the linux-wasm
*kernel* toolchain pins (`joelseverin/llvm` `wasm-18.1.2`). But guest user
programs are compiled by **stock apt clang** — independent of that kernel fork —
so the guest Nix build just uses a newer compiler:

- **`clang-21` + `lld-21`** (apt). The wrapper points clang at the linker with
  `--ld-path=/usr/bin/wasm-ld-21`. The kernel build is untouched (still LLVM-18).
- clang-21 fixes the deducing-this / l-value codegen crashes wholesale; the lone
  libc++-18 `constexpr std::string` limit is handled by patch `0005`
  (`constexpr`→`inline`, keeps `std::string`, no ripple).

Measured compile rate (clang-21, with dep headers): libutil 65/69, libstore
80/84 — the residuals were ad-hoc-include artifacts, not real failures. The full
tree links (see below).

## Patches (`patches/`)

Seven small source patches (≈180 lines total). The first four remove Nix's
*compiled*-boost dependencies (only header-only boost — small_vector, unordered,
format — then remains, satisfiable from `libboost-dev`); the rest are wasm/libc++
fixes:

| # | File | What |
|---|------|------|
| 0001 | `libutil/serialise.cc` | drop **boost.coroutine2** — the `sourceToSink`/`sinkToSource` stream adapters reimplemented with eager buffering (wasm has no fcontext fiber backend; eval-gc.cc's other coroutine use is GC-gated, off when `gc=disabled`) |
| 0002 | `libutil/file-system.cc` | drop **boost.iostreams** + **boost.filesystem** — `readFile` already has a streaming fallback; the `mapped_file_source` mmap path is pointless on NOMMU |
| 0003 | `libstore/local-gc.cc` | `boost::regex`→`std::regex` (the only **boost.regex** user) |
| 0004 | `libstore/gc.cc` | drop an unused `<boost/regex.hpp>` include |
| 0005 | `libstore/.../binary-cache-store.hh` | `constexpr`→`inline` for two `static std::string` members (libc++-18 can't persist heap-backed constexpr strings) |
| 0006 | `libstore/http-binary-cache-store.cc` | explicit `uint64_t`→`size_t` cast (wasm32 `size_t` is 32-bit; braced-init narrowing) |
| 0007 | `libutil/unix/file-descriptor.cc` | `#define SYS_close_range 436` (musl-wasm lacks the syscall number) |

boost.url is the one *compiled* boost module Nix genuinely needs (RFC URL
parsing in `libutil/url.cc`); it is cross-built into `libboost_url.a` rather than
patched out.

## Reproduce (after building the Layer-1 sysroot)

Prereqs (apt): `clang-21 lld-21 meson ninja-build bison flex pkgconf
libboost-dev libcurl4-openssl-dev libgit2-dev nlohmann-json3-dev` (boost ≥1.87,
curl ≥8.17, git2 ≥1.9 — recent apt satisfies Nix's floors). Plus the Layer-1
sysroot from `../nixdeps/build-sysroot.sh` and a clang-21 C++ wrapper carrying
the dylink ABI (the `-r` relocatable/prelink branch must drop the
shared-memory/dylink flags and pull `-lunwind -lc++abi`, since wasm-ld `-r`
can't emit unresolved TLS relocations).

1. Fetch Nix 2.34.7; apply `patches/*.patch`. Copy boost/curl/git2/nlohmann/
   `archive.h` headers **into the sysroot** (not host `/usr/include` — glibc leak).
2. Cross-build `boost_url` (`boostorg/url` `boost-1.90.0`, `find src -name '*.cpp'`
   — incl. `src/grammar/`) → `libboost_url.a`.
3. `meson setup` with `wasm32-cross21.ini`, `-Dunit-tests=false -Dbindings=false
   -Ddoc-gen=false -Dbenchmarks=false -Djson-schema-checks=false
   -Dlibexpr:gc=disabled -Dlibstore:seccomp-sandboxing=disabled
   -Ddefault_library=static`. Wire boost as a manual dep (header dir + link
   `libboost_url.a`) and negate Nix's `-Werror=suggest-override/undef/...` (boost
   headers aren't warning-clean).
4. `ninja` builds all 290 objects. **Link directly** — bypass meson's per-lib `-r`
   prelink (it can't resolve cross-TU `thread_local`s like `nix::unix::interruptCheck`
   under wasm TLS) by linking every `.o` into one executable:
   `wcxx21 @objs.txt -L<sysroot>/lib -lsqlite3 -lsodium -lbz2 -llzma -lz
   -lbrotli{enc,dec,common} -larchive -lcrypto -lblake3 -leditline -lboost_url
   -o nix.wasm`. Undefined ⇒ only `curl_*`/`git2_*` (+ `_Unwind_Backtrace`,
   multithreaded-xz) — stub or build real curl/git2 (openssl+zlib are ready).

## Remaining (toward a *running* Nix — #139)

- `-O2 -s` rebuild (the `-O0 -g` `nix.wasm` is ~316 MB — too big for the guest's
  RAM; release+strip shrinks it by ~10×).
- Resolve curl/git2 (build real for wasm, or fail-at-runtime stubs).
- Exec `nix.wasm` in-guest with a `/nix` store; debug the runtime.
- Layer 3: the wasm32 stdenv (building packages from source in-guest).

## Runtime: it runs in-guest 🎉

`nix.wasm` executes on the linux-wasm NOMMU kernel:

```
~ # nix --version
nix (Nix) 2.34.7
~ # nix eval --expr '1 + 2'
3
~ # nix eval --expr 'builtins.toJSON { a = [1 2 3]; b = "hi"; }'
"{\"a\":[1,2,3],\"b\":\"hi\"}"
```

From the linked `nix.wasm`, the runnable binary is:

1. **Strip** — `llvm-strip` takes `-O0 -g` from ~316 MB to ~25 MB (debug info is 93%); fits the guest, no `-O2` rebuild needed.
2. **curl** — built real for wasm32 (autotools, `--with-openssl=<sysroot> --with-zlib=<sysroot>` against the built `libcrypto.a`+`libssl.a`). Isolate pkg-config to the sysroot and strip the host-auto-detected `USE_GSASL` from `lib/curl_config.h`.
3. **git2** — `gen-git2-stubs.py` derives fail-at-runtime stubs from the headers (git2 isn't used for a local build). Note: 3 *address-taken* `git_{reference,branch,tag}_name_is_valid` functions surface as `GOT.func` imports (not in the direct-call undefined set) and must also be stubbed, or instantiation fails. For the few funcs with current+deprecated header variants, use the preprocessed (`clang -E`) active signature.
4. **misc** — `misc-stubs.c`: `_Unwind_Backtrace`, `lzma_stream_encoder_mt`, `lzma_cputhreads` (liblzma was built `--without-pthreads`).
5. **Relink** with `-lcurl -lgit2 -lmiscstub -lssl` ⇒ zero undefined imports beyond the kernel host set ⇒ self-contained.
6. **Exec** — `../exec-nix.{html,mjs}` seeds `nix.wasm` into a `MemVfs`, boots the kernel, and runs `/mnt/pc/Home/nix --version`.

**Remaining (Layer 3):** a `/nix` store + the wasm32 stdenv to `nix-build` a derivation from source in-guest (the #139 goal), plus functional polish (real git2, networking, GC).
