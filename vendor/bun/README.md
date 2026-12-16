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
| Fork tag | `idle-wait-v2` → `8de7b3a400c5af3dfc90bd48048daaed752aeac8` (`BUN_REF` in `build.sh`) |
| Upstream base | `ff812d4205`, Bun 1.4.6-canary.1: the canary that compiles ahead of time (`--compile --aot`) |
| Fork PRs | codebutler/bun#1 (v1, tag `idle-wait-v1`), codebutler/bun#2 (v2, merged into the fork's `main` as `bb41c74681`) |
| Bootstrap | stock Bun 1.4.5 runs Bun's build scripts; LLVM 23 compiles |

The base is the canary rather than the 1.4.2 release that CI runs. One
fork binary then builds JIT, `--compile` and `--compile --aot` bundles, and
`--aot` needs the canary. The fork's `main` follows upstream's `main`, so the
pin is the PR's own commit (reachable from `main` through the merge), not
the merge commit, whose tree also carries upstream's newer `main`. The tag
keeps it reachable whatever happens to `main`.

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
