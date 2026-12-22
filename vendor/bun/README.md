# Bun (codebutler/bun fork)

Native app bundles (`scripts/native/scriptc/standalone/build-app.ts --bun`)
embed the Bun that runs the build. `build.sh` builds that Bun from a pinned
commit of Eric's fork, https://github.com/codebutler/bun, and prints the
binary's path:

```sh
BUN="$(vendor/bun/build.sh)"
"$BUN" scripts/native/scriptc/standalone/build-app.ts glyphs --bun --bundle Glyphs.app …
```

## Why the fork

The fork adds one generic export, `us_loop_set_idle_wait_v2(wait, wake, ctx)`
(codebutler/bun#1, made per loop in #2). It lets native code supply the
blocking wait of the calling thread's own event loop, and no other (not the
isolated loop `Bun.spawnSync` ticks on the same thread, not a worker's).
Under `YORE_NATIVE_LOOP=appkit` the app loop installs `ys_loop_wait` through
it (`sdk/platform/native/yore-native/src/skia/native_loop.rs`), so Bun
sleeps in AppKit's run loop and input wakes the app at once, with no 8 ms
poll. The ABI version is in the symbol's name: a Bun whose hook has another
signature has no symbol of this name, and the native side says which one it
found.

A bundle built with stock Bun still runs. Its loop finds no hook, logs
`[native-loop] polling: …` once, and keeps today's polling wait. To make
that a build error, package with `--loop appkit` (below).

## The pin

| | |
|---|---|
| Fork tag | `idle-wait-v3` → `414877b2d9eae778f93a59aa328729f4f1661a48` (`BUN_REF` in `build.sh`; branch `idle-wait-on-aa028373c5`) |
| Upstream base | `aa028373c5`, upstream `main` of 2026-12-15 (1.5.0 in development), which compiles ahead of time (`--compile --aot`, marked experimental) |
| Fork PRs | codebutler/bun#1 (v1, tag `idle-wait-v1`), codebutler/bun#2 (v2, tag `idle-wait-v2` on `ff812d4205`, 1.4.6-canary.1), rebased unchanged for `idle-wait-v3` |
| Bootstrap | stock Bun 1.4.5 runs Bun's build scripts; LLVM 23 compiles |

The base is upstream's `main` rather than the release that CI runs. One
fork binary then builds JIT, `--compile` and `--compile --aot` bundles, and
no release has `--aot` yet. The tags count rebases, not hook versions: the
hook's symbol carries its ABI version (`_v2`) and moves only when its
signature or contract does. Each tag points at the PRs' commits replayed on
a newer upstream, so it stays reachable whatever happens to the fork's
`main`.

## The Linux pin

Yore on Linux runs on a build of its own, `build-linux.sh`, made in the Linux
build container:

| | |
|---|---|
| Fork branch | `aot-allow-executable-memory-on-eb769f9e47` → `75599d4d38df3b6bd3d3feba7fc453dcae49cf70` (`BUN_REF` in `build-linux.sh`) |
| Upstream base | `eb769f9e47`, upstream `main` of 2026-12-22 (1.5.1 in development) |
| What it adds | `--aot-allow-executable-memory`, the commits of an open upstream pull request, cherry-picked. Drop the fork here when a release has the flag |

It has no idle-wait hook, which only AppKit's loop uses. The macOS pin moves
on its own.

## The single-file template

`scripts/native/bun-single-file/build-template.sh` relinks a release build of
the fork's `bun-ios` branch, with Yore's natives as static link inputs, into
the runtime that single-file executables are compiled from. The relink needs
codebutler/bun#3, merged as `623741ebad`, which the script checks. That PR
adds `--link-inputs`, `--link-flags-file`, `--exports-file`, `--keep-unwind`
and local `--remap-paths`, and makes an empty `[ext]` drop the dot before it
in asset naming. This is a separate pin from `BUN_REF` above, which `build.sh`
uses for `.app` bundles.

## Building and verifying

`build.sh` refuses to build with any stock Bun but the bootstrap version or
any LLVM but 23, holds a lock (builds share one checkout), and copies the
result into the cache under a temporary name before renaming it. Every
build and every cache hit is verified: `dyld_info -exports` must list
`_us_loop_set_idle_wait_v2` and `bun --revision` must end in the pinned
commit. (`nm` sees nothing in the stripped release binary; the export trie
is what `dlsym` reads.) A cached binary that fails is rebuilt.

## Packaging an app with the fork's Bun

`build-app.ts --bun` embeds the Bun that runs it (`process.execPath`), so run
it with the fork's:

```sh
BUN="$(vendor/bun/build.sh)"
"$BUN" scripts/native/scriptc/standalone/build-app.ts glyphs --bun --loop appkit --bundle Glyphs.app …
```

`--loop appkit` bakes `YORE_NATIVE_LOOP=appkit` into the bundle and fails
the build unless the embedded Bun exports the hook. Without it, a `--bun`
build whose Bun lacks the hook says so on stderr. The bundle's
`Info.plist` records the embedded Bun's `Bun.revision`
(`YoreBunRevision`).

## Rules

- Runtime changes land in the fork first, through a PR within
  `codebutler/bun` (`gh pr create --repo codebutler/bun --base main`).
  Then `BUN_REF` moves to the merged commit. pc keeps no Bun patches.
- Nothing in the fork mentions Yore or pc. Its changes stay generic.
- Never open issues or PRs on `oven-sh/bun`, comment there, or contact its
  maintainers. Reading and fetching it is fine.
