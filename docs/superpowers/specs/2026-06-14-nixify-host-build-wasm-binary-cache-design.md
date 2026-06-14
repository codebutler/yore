# Nixify the linux-wasm host build — a flake replacing `build.sh`, with the wasm32-linux-musl binary cache as its headline payoff

**Date:** 2026-06-14
**Status:** Design — kickoff of #141. Consumer side (in-guest substitution wiring) deferred to a follow-on spec.
**Refs:** #141 (the plan this implements), #139 (the in-guest Nix port — the cache's eventual consumer), #129 / #131 (the `build.sh` + release-asset infra this replaces).

---

## 1. Purpose & scope

Stand up a single Nix flake that becomes the **source of truth for the linux-wasm host build** — the patched LLVM/wasm-ld toolchain, the musl sysroot, the kernel (`vmlinux.wasm`), userspace (busybox / initramfs), and the guest-tools (`clang.wasm`, `wasm-ld.wasm`) — **and**, as the payoff that motivates doing it now, a **producer for a real Nix binary cache of `wasm32-linux-musl` packages** that in-guest Nix (#139) substitutes from.

**Why now.** #141's trigger condition is met: #139 **Gate 0 is GO** and **Layer 3 is proven** (Nix builds C from source in-guest with clang + wasm-ld). #141 states the flake "pays for itself twice": (1) reproducible host builds of the kernel/userspace artifacts, and (2) *the same derivations emit the store paths real in-guest Nix substitutes* — i.e. this cache.

**In scope (this spec):** the flake architecture; the toolchain derivations (the "big lift"); the wasm package stdenv + a curated package set + the binary-cache output; the determinism contract; host- vs guest-cache hosting; and a phased implementation whose Phase 1 is the source-built toolchain.

**Out of scope (follow-on specs):** the consumer wiring (the `file://` substituter mounted in-guest, `nix.conf`, `pc-init`); OPFS store persistence across reloads; and full-nixpkgs-for-wasm (the #9 "likely non-goal").

---

## 2. Core decisions (locked during brainstorming)

- **Real Nix, `file://` cache.** In-guest Nix's own C++ substituter reads a real binary cache (narinfo + `nar.xz`, real nixbase32 store paths) over `file://` off a VFS-mounted directory. **No network, no JS reimplementation of Nix.** The guest has no socket egress; it reaches the host only through the 9P-mounted VFS, and `file://` substitution needs exactly that.
- **Input-addressed, real `nix copy`.** Deterministic store paths from pinned inputs. `ca-derivations` (content-addressed) noted as a future multi-arch upgrade (§5).
- **Source-built toolchain — NOT an FOD import.** The toolchain is a real Nix derivation graph. This is what unifies the build and *removes* the "two toolchains" divergence concern: there is no second toolchain to keep bit-compatible because Nix becomes the one source for the kernel, the guest `clang.wasm`, and the packages alike. (FOD-import of the existing `linux-wasm-toolchain` release asset is retained only as a transitional fallback / host-substituter seed — see §7.)
- **Idiomatic nixpkgs machinery, externally scoped.** Pinned nixpkgs supplies the build-platform stdenv, `wrapCCWith` / `wrapBintoolsWith`, `mkDerivation`, and `nix copy`. We do **not** expect all of nixpkgs to cross to this exotic target (the #9 non-goal); we curate a package set.
- **`overrideCC` stdenv for the package layer**, not a full `crossSystem` bootstrap (§4.2). Native build tools (bash/make/coreutils) drive our wasm clang as `$CC`; autotools gets `--host=wasm32-unknown-linux-musl`. Full `crossSystem` dependency-splicing is a possible later migration, not v1.

---

## 3. The derivation graph (what replaces `build.sh`)

From #141, made concrete:

```
                  ┌─ llvm-wasm   (patched LLVM fork + wasm-ld)    ← the "big lift"
   toolchain ─────┤
                  └─ musl-sysroot-wasm  (patched musl, cross-built by llvm-wasm)
                          │
        ┌─────────────────┼──────────────────────────────┐
        │                 │                               │
  kernel-headers    wasm-stdenv (cc/bintools wrappers)   guest-tools
        │                 │       (clang.wasm, wasm-ld.wasm)
  vmlinux.wasm            │
        │           wasm package set: zlib, sqlite, libsodium, xz, …
  busybox-wasm            │
        │           binary-cache   (nix copy --to file://./nix/nix-cache)
  initramfs.cpio.gz
```

Each box is a **sandboxed derivation**; `nix build .#initramfs` rebuilds exactly what changed. The statefulness bugs `build.sh` keeps hitting (e.g. the overlapping-patch reverse-check that #136 fixed) **cannot exist** — derivations build in clean sandboxes. Upstream sources are already SHA-pinned in `build.sh`, so converting fetches to `fetchgit`/`fetchurl` is mechanical.

---

## 4. Components

### 4.1 Toolchain (Phase 1 — the big lift)

- **`llvm-wasm`** — builds the joelseverin LLVM fork at the pinned `LLVM_REF` with the wasm-ld linker-script patch. Decompose `build.sh`'s `ensure_llvm` / `all-llvm` into a proper sandboxed derivation. Output: `clang`, `wasm-ld`, etc. (This is what `build.sh` currently fetches as the `llvm-<sha12>-linux-x64.tar.zst` release asset.)
- **`musl-sysroot-wasm`** — musl at its pinned ref + pc's `vendor/linux-wasm/patches/musl/*` (page-size seeding, etc.), cross-built by `llvm-wasm` for the `wasm32_nommu` variant. Output: the `{lib,include}` sysroot.
- **Determinism anchor:** both pinned by source ref + patch set; their derivation outputs anchor every downstream store path.
- **Cost & mitigation:** the LLVM build is ~2–2.5h. It is built **once** and **substituted** thereafter (§7 host build-cache), so only the first builder pays. The project rule "never compile the patched LLVM from source in a session" is honored by **seeding the host substituter** so sessions substitute rather than build.

### 4.2 cc / bintools wrappers (the cc-wrapper — task #2, done idiomatically)

```
wasm-stdenv =
  overrideCC nativeStdenv (wrapCCWith {
    cc        = llvm-wasm;                       # the patched clang
    bintools  = wrapBintoolsWith {
      bintools = llvm-wasm;                       # wasm-ld
      libc     = musl-sysroot-wasm;
    };
    extraBuildCommands = ''...inject the flags below...'';
  });
```

The wrapper translates Nix's `wasm32-unknown-linux-musl-cc` into the real invocation:

- **Compile:** `--target=wasm32-unknown-unknown -D__linux__ -D_GNU_SOURCE -D_LARGEFILE64_SOURCE -fPIC --sysroot=<musl> -matomics -mbulk-memory -O2`
- **Link (dylink ABI + signal exports):** `-Wl,-shared -Wl,-Bsymbolic -Wl,--no-entry -Wl,--export-all -Wl,--import-memory -Wl,--shared-memory -Wl,--max-memory=4294967296 -Wl,--import-table -Wl,--no-merge-data-segments -Wl,--export-if-defined=__set_tls_base -Wl,--export-if-defined=__libc_handle_signal -Wl,--allow-undefined-file=<allow.txt>`

(The "real clang target is `wasm32-unknown-unknown` + `-D__linux__`, while the Nix triple is `wasm32-unknown-linux-musl`" gap is exactly what the wrapper bridges — the Nix triple is the correct `--host=` for autoconf to assume linux+musl.) With this stdenv, `mkDerivation`'s configure/make/install phases "just work" and `buildInputs` propagate `-I/-L` automatically — tasks #3/#4 fall out of standard nixpkgs behavior instead of bespoke shell.

### 4.3 The wasm package set (the headline — the compiled-packages store)

Port the `scripts/linux-demo/nixdeps/build-sysroot.sh` leaf libraries into `nix/pkgs/*.nix` `mkDerivation` recipes: **zlib, sqlite, libsodium, xz, libarchive, …** (the proven-in-guest #139 set), growing toward Nix's own dependencies (curl, git2, boost) as later additions. Each is a real input-addressed derivation; `buildInputs` wiring gives dependents headers/libs.

### 4.4 The binary cache (producer)

`nix run .#populate-cache` ≈ `nix copy --to file://$repo/nix/nix-cache $(nix build .#wasmPackages.all --print-out-paths)` → a real binary cache: `nix-cache-info`, `<hash>.narinfo`, `nar/<...>.nar.xz`. `require-sigs = false` (same-origin, trusted; optional signing in §6). Committed under `nix/nix-cache/` (or generated + published, §7).

### 4.5 Kernel / userspace / guest-tools (Phase 3 — retire `build.sh`)

`vmlinux.wasm` (kernel + `pc.config`, built with `llvm-wasm` + `kernel-headers`), `busybox-wasm`, `initramfs.cpio.gz` (`pc-init` + inittab — seconds, no compiler), and the guest-tools `clang.wasm` / `wasm-ld.wasm` (cross-built by the toolchain). These mirror `build.sh`'s `kernel` / `userspace` / `initramfs` subcommands as derivations. Once they reproduce the committed artifacts, `build.sh` becomes a thin wrapper or is retired.

---

## 5. Determinism contract (why substitution actually hits)

- **Input-addressed paths** = a pure function of `{ pinned nixpkgs rev, toolchain derivation outputs, the recipe, the pinned build platform }`.
- The guest's **in-guest Nix evaluates the same flake → computes the same store paths → substitutes** them from the `file://` cache. It only *evaluates and fetches*; it never *builds*, so it needs no host tools present.
- **Build-platform pin (the subtlety):** input-addressed *cross* paths depend on the build platform's tool store paths, so producer and guest-evaluator must agree. v1 pins `buildPlatform = aarch64-linux` (this host); the producer builds there and the guest evaluates under the same pin. A future multi-arch/CI producer should adopt **`ca-derivations`** (content-addressed — paths are hashes of *outputs*, independent of build platform), the clean long-term fix. Treated as a future upgrade, not v1.

---

## 6. Trust / signing

A same-origin, fully controlled cache → **`require-sigs = false`** is acceptable and simplest. Optional hardening: generate a cache key pair, sign narinfos, and pin the public key in `nix.conf`. v1 = `require-sigs = false`; signing is a later toggle.

---

## 7. Cache hosting — two distinct caches, do not conflate

- **Guest binary cache (the payoff):** a committed static `file://` cache, mirrored into the guest VFS, served same-origin. **Zero infra.** This is what in-guest Nix substitutes from.
- **Host build cache (so sessions/CI don't rebuild the ~2h LLVM):** reuse #131's existing `linux-wasm-toolchain` GitHub-release-asset pattern as a Nix substituter via a small fetcher (#141's "keep abusing the GH release as a substituter"); or S3 / paid Cachix later (the repo is private, so free Cachix is out). Seeding this is part of the Phase 1 deliverable so the toolchain is substituted, not rebuilt, per session.

---

## 8. Phasing

- **Phase 1 — toolchain derivations** (`llvm-wasm` + `musl-sysroot-wasm`) + host build-cache seeding. The big lift; the path-stability prerequisite. **Gate:** `nix build .#toolchain` yields a working cross clang/wasm-ld (cross-builds a `hello.wasm` that runs in-guest), and the host substituter serves it so a fresh checkout does not rebuild LLVM.
- **Phase 2 — `wasm-stdenv` + package set + binary cache** (the headline). **Gate:** `nix build .#wasmPackages.zlib` cross-compiles; `nix run .#populate-cache` emits a valid binary cache; store paths are stable across two evaluations.
- **Phase 3 — kernel/userspace/guest-tools derivations.** Verify they reproduce the committed artifacts; reduce `build.sh` to a wrapper / retire it.
- **Phase 4 (separate spec) — consumer.** `file://` substituter mounted in-guest, `nix.conf`, `pc-init`; the end-to-end "`nix build` substitutes a cached package in the browser" demo.

The package cache (the user's north star — "build wasm target packages now so they're ready") lands at the end of **Phase 2**; Phase 1 is the foundation that makes those package paths stable rather than throwaway.

---

## 9. Verification

- **Phase 1:** cross-build a trivial C program with `.#toolchain`'s cc → run it in-guest via an existing `scripts/linux-demo/exec-*.mjs` harness.
- **Phase 2:** build zlib/sqlite; assert outputs are well-formed wasm dylink modules; assert store-path stability (two `nix path-info` runs match); validate the cache (`nix store verify` / narinfo parse).
- **Phase 3:** byte-compare (or behavior-compare via `smoke.mjs` / `exec-cc.mjs`) Nix-built `vmlinux.wasm` / `initramfs.cpio.gz` against the committed artifacts.
- **Honest constraint:** CI is currently **down**; Phase 1/2 verification runs **locally on this host**. Do not gate progress on CI.

---

## 10. Risks

- **LLVM packaging is the dominant cost/risk** — an intricate, stateful build decomposed into sandboxed derivations. Mitigate by mirroring `build.sh`'s exact steps + pins, and by seeding the host substituter so it is a one-time cost.
- **Migration validation (Phase 3):** Nix-built artifacts must match the committed ones, or be cut over deliberately. This is the *real, one-time* form of the "divergence" concern — not an ongoing risk once `build.sh` is retired.
- **Cross-arch determinism** — deferred to `ca-derivations`.
- **Scope:** this is a multi-week effort; the phases are independently valuable and shippable, and the cache (Phase 2) is reachable without finishing Phase 3.

---

## 11. Open questions (to settle at implementation)

- **Build-platform pin** = `aarch64-linux` (this host) — confirm. Determines whether an x86 CI can reuse the same paths without `ca-derivations`.
- **Host build-cache hosting:** GH-release-as-substituter (zero infra, reuse #131) vs S3 — pick in Phase 1.
- **Flake location:** repo-root `flake.nix` vs `vendor/linux-wasm/flake.nix` (#141 leaves it open).
- **`nixpkgs` pin:** which rev/channel, tracked in `flake.lock`.
