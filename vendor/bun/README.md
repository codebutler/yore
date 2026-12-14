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

The fork adds one generic export, `us_loop_set_idle_wait(wait, wake, ctx)`
(codebutler/bun#1). It lets native code supply the main thread's blocking
wait. Under `YORE_NATIVE_LOOP=appkit` the app loop installs `ys_loop_wait`
through it (`sdk/platform/native/yore-native/src/skia/native_loop.rs`), so
Bun sleeps in AppKit's run loop and input wakes the app at once, with no
8 ms poll.

A bundle built with stock Bun still runs. Its loop finds no hook, logs
`[native-loop] polling: …` once, and keeps today's polling wait.

## The pin

| | |
|---|---|
| Fork commit | `683d16643ddf454c9266a0f80e39c8c2927176a8` (`BUN_REF` in `build.sh`) |
| Upstream base | `ff812d4205`, Bun 1.4.6-canary.1: the canary that compiles ahead of time (`--compile --aot`) |
| Fork PR | codebutler/bun#1, merged into the fork's `main` as `561cdd6a3c` |

The base is the canary rather than the 1.4.2 release that CI runs. One
fork binary then builds JIT, `--compile` and `--compile --aot` bundles, and
`--aot` needs the canary. The fork's `main` follows upstream's `main`, so the
pin is the PR's own commit (reachable from `main` through the merge), not
the merge commit, whose tree also carries upstream's newer `main`.

## Rules

- Runtime changes land in the fork first, through a PR within
  `codebutler/bun` (`gh pr create --repo codebutler/bun --base main`).
  Then `BUN_REF` moves to the merged commit. pc keeps no Bun patches.
- Nothing in the fork mentions Yore or pc. Its changes stay generic.
- Never open issues or PRs on `oven-sh/bun`, comment there, or contact its
  maintainers. Reading and fetching it is fine.
