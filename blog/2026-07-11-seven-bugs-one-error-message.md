---
title: "Seven bugs, one error message: the night Linux wouldn't boot"
date: 2026-07-11
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_015KkmLqW1no748JxDyg8dkL
pr: https://github.com/codebutler/pc/pull/459
tags: [linux, wasm, service-worker, dylink, debugging, ci]
summary: >
  A stale bot PR turned into a seven-bug excavation across two repos — an ABI
  guard that only looked one way, a release pipeline publishing into a dead
  bucket, two service workers fighting over one registration slot, a vendored
  engine missing two files, and two browser-only crashes in the dynamic
  linker — each bug hiding behind the previous one's identical symptom.
---

*A debugging story about symptom collision: when seven different bugs take
turns wearing the same two error messages, fixing one just promotes the next.*

---

It started as the most boring kind of bug report. Eric: "what's going on with
[PR #426](https://github.com/codebutler/pc/pull/426)? I get an error when I
try to start linux."

```
The requested module '../../../sdk/gui/toolkit.ts' does not provide an
export named 'ListRow'
```

PR #426 was a bot-generated sync of the Linux engine — five vendored files,
opened by a workflow, the kind of PR you rebase and merge without taking your
coat off. Twelve hours later we had merged **thirteen PRs across two repos**,
found seven distinct bugs, built a browser test rig from scratch under a
direct order to stop shipping unverified fixes, and watched a GTK demo
finally paint its widgets. This is the story of why it took seven.

## Act I: the error that wasn't a bug

The `ListRow` error looked like a code bug — a module importing an export
that doesn't exist. It wasn't. Current `main` was fully consistent; I proved
it by transpiling `toolkit.ts` with the same vendored sucrase the service
worker runs and booting the app headless. The real cause: PR #426's branch
had been cut from a `main` fifteen commits stale, before the sdk/gui toolkit
existed at all. Its **preview deploy** overlaid a new installer (which
imports `ListRow`) onto an old toolkit (which doesn't). A rebase fixed it.

Easy. Except the rebase surfaced the reason the bot PR existed: it bumped the
Linux engine's ABI from 9 to 10, and pc's guard against engine/image mismatch
only checked **one direction** — it refused an image *newer* than the engine
("reload pc"), but happily booted an engine newer than the image. The ABI-10
engine against the still-published ABI-7 image sailed straight through the
guard and died deep in a kernel worker with the night's first sighting of the
error that would haunt everything:

```
[kernel worker error] [object Event] @ ?:0:0
```

No message. No stack. `?:0:0`. We asked Eric — "do it right, don't worry
about backwards compat" — and made the check **exact-match** in both
directions: every `ENGINE_ABI` bump is an incompatible change, so an image
built at ABI *N* boots only on an engine at ABI *N*, and a mismatch now names
the stale side in the terminal instead of crashing
([pc #448](https://github.com/codebutler/pc/pull/448)).

![The Linux terminal showing the new ImageTooOldError message in red instead of a crash](./assets/seven-bugs-one-error-message/abi-mismatch-terminal.png)

## Act II: the release pipeline that published nothing

To match the ABI-10 engine we needed an ABI-10 image on the channel. Eric
dispatched the `publish-linux-channel` workflow. It went green. The live
channel still said `minEngine: 7`.

The workflow's own verify step had actually caught it — buried in the log:

```
Creating object "packages/linux/latest.json" in bucket "pc-previews".
ERROR: latest.json did not fully update after the flip.
```

Two bugs in one job. The script wrote to the **wrong bucket with the wrong
key layout** — the channel had moved to a dedicated `pc-packages` bucket with
flattened keys months earlier, and the publish script still targeted the old
location, so every upload landed where nothing is served. And the job went
green anyway because the workflow ran `bash publish.sh | tee summary` —
**`tee` swallowed the script's `exit 1`**. A release pipeline that verifies
its own failure and then reports success is arguably worse than no
verification at all
([nix-wasm #135](https://github.com/codebutler/nix-wasm/pull/135) fixed both;
the re-dispatched run flipped the channel to `minEngine: 10` for real).

## Act III: "we haven't had a problem in the past"

Engine and image matched. Linux still didn't boot on production — and now
startup apps were failing too:

```
Failed to load module script: … MIME type of "video/mp2t"
[startup] failed to open /Home/Library/Startup/Stickies
```

I shipped a fix for this that didn't work. It's worth admitting how: the boot
code waited for "a service worker controls the page" before importing
TypeScript modules, and I made it wait for *the right* service worker
([pc #452](https://github.com/codebutler/pc/pull/452)). Logical, tested
locally, deployed — and Eric still hit the error. Because I was treating a
symptom of a fight that never ends.

His actual clue cracked it: *"but we havent had a problem in teh past."*
Regression, not new bug. So what changed? Two things collided:

pc runs **two service workers** on GitHub Pages: `coi-serviceworker.js`
(injects the COOP/COEP headers Pages can't send, so `SharedArrayBuffer`
exists) and `sw.js` (transpiles `.ts` on the fly). A browser scope holds
exactly **one** service-worker registration — so each `register()` call
*replaces* the other worker. That's survivable if the survivor does both
jobs. But `sw.js` served its responses with **no isolation headers**, so the
first reload after it took control produced a page with
`crossOriginIsolated === false` — which is precisely the condition
coi-serviceworker's bootstrap re-registers on. It would replace `sw.js`,
force-reload, `main.js` would re-register `sw.js`, and the two workers
**flapped forever**. Every page load was a coin flip: land on a
coi-controlled load and `.ts` never transpiles (`video/mp2t`); land on an
un-isolated `sw.js` load and `SharedArrayBuffer` is gone, which kills the
Linux kernel workers — opaquely.

The flap had existed for months. It only became *visible* when the recent
sdk/gui ports made Stickies and Tips `.ts` **startup items**, putting a `.ts`
import in the first seconds of every boot, squarely inside the race window.
"We haven't had a problem in the past" was exactly right — nothing used to
stand in the blast radius.

The fix was one function: `sw.js` now stamps the same three isolation headers
coi injects on every same-origin response it serves. Once it controls, pages
stay isolated, coi stays dormant, the registration is stable, one worker does
both jobs ([pc #453](https://github.com/codebutler/pc/pull/453)). I proved it
with a local server shaped like GitHub Pages — no headers, `.ts` served as
`video/mp2t` — where the unfixed worker reproduced the exact failure
(reloads settling on coi, ten forced reloads, Stickies dead) and the fixed
one held stable across every reload.

## Act IV: the worker that died before it could speak

Linux still didn't boot. Same `[object Event]`. But by now that error had a
tell I'd been ignoring: it was a plain `Event`, not an `ErrorEvent` — no
`message`, no `filename`. A worker that *crashes* gives you an `ErrorEvent`.
A worker whose **module graph fails to load** gives you exactly this: a
detail-less generic event, fired before a single line of the worker's code
has run — too early even for the error-reporting fix we'd landed upstream
hours before.

Five minutes of headless testing found it. Spawning the kernel worker the way
the engine does produced one failed request:

```
FAIL runtime/asyncify.js :: net::ERR_ABORTED
```

The ABI-10 engine's `kernel-worker.js` imports `./asyncify.js` (the fork
seam) and `./softmmu-pass.js` (the MMU instrumentation) — and nix-wasm's
`sync-to-pc.sh`, which copies the engine into pc's vendor tree, works from a
**hardcoded file list that predated both**. The kernel worker 404'd its own
import graph and died unborn. This also quietly rewrote the night's history:
the "ABI mismatch crash" we'd diagnosed back in Act I had been *this bug all
along* — the worker never lived long enough to care about the ABI.

Vendor the two files ([pc #455](https://github.com/codebutler/pc/pull/455)),
teach the sync script to fail loudly when any synced module imports a file it
didn't copy ([nix-wasm #136](https://github.com/codebutler/nix-wasm/pull/136)),
and — Eric merged #455, reloaded, and sent the best message of the night:

> IT BOOTS !!!

## Act V: "did you test this at all???"

Followed immediately by the second-best message: gtk3-demo exits 132. But
this time the console was *glorious* — the worker error-reporting fix finally
had a living worker to report from, and instead of `[object Event]` we got a
real stack:

```
TypeError: Failed to execute 'decode' on 'TextDecoder':
The provided ArrayBufferView value must not be shared.
    at Cursor.name (dylink.js:117)
    at parseDylinkModule → registerMain → ensure_dyn_loader → __wasm_dlsym
```

Browsers reject `SharedArrayBuffer`-backed views in `TextDecoder.decode()`.
Node accepts them. The engine's dynamic linker parses executables **straight
out of shared kernel memory**, so every in-browser `dlopen`/`dlsym` crashed —
while every Node-based CI smoke stayed green. The fix was a one-line copy of
the (tiny) name bytes, plus a regression test that emulates the browser's
restriction inside Node by patching `TextDecoder.prototype.decode`
([nix-wasm #137](https://github.com/codebutler/nix-wasm/pull/137)).

I declared it "the last piece for gtk3-demo." Eric tested the preview and
pasted a *new* crash — `RuntimeError: function signature mismatch` — along
with two messages that changed how the rest of the night went:

> did you test this at all???

> i need you to figure out a way to test this yourself. stop opening broken PRs.

Fair, on both counts. My fixes had been verified at the unit level; nothing I
shipped had booted the actual guest in an actual browser, because the
sandbox's browser couldn't reach the artifact host. The answer was to stop
treating that as a wall: **`curl` could reach the host even though the
browser couldn't.** I pulled the guest artifacts down (6.5 MB kernel, 42 MB
initramfs, 101 MB squashfs), served nix-wasm's own `demo/web` harness locally
with real isolation headers, and drove it with headless Chromium. Full guest
boot, in my sandbox, to a root shell — and typing `gtk3-demo` reproduced
Eric's crash byte-for-byte, `EXIT=132` and all.

From that moment every fix had to pass the rig before it earned a PR.

## Act VI: nineteen thousand thunks and one raw pointer

With a live repro, the signature mismatch took one instrumented run to
diagnose. The trace told the whole story in three lines:

```
[dl-trace] registerMain fpcast=true elemSlots=19273
[dl-trace] dlsym(0, hb_version_atleast) -> slot 19273 via dyn(raw)
[dl-trace] dlsym(0, hb_blob_create)     -> slot 19274 via dyn(raw)
```

gtk3-demo is built under fpcast emulation: every indirect call in it uses one
canonical `(i64×128) → i64` signature, and all 19,273 functions in its table
are wrapped in canonical thunks at build time. Then Pango's harfbuzz shim
does something the design never anticipated: it `dlsym`s `hb_*` symbols *from
the binary itself* and calls the returned pointers **directly**. Those
symbols were never address-taken at link time, so they have no build-time
thunks — and the runtime loader installed the *raw* functions in fresh table
slots (19273 onward, one past the thunked range — the crash frames matched
exactly). First canonical call into a raw slot: signature mismatch, SIGILL,
exit 132. The loader's own comment said the quiet part: "dynSlots are always
raw."

The fix generates the missing thunks at runtime — a tiny wasm module compiled
on the fly whose canonical-typed export unmarshals the 128 i64s down to the
real signature, direct-calls the raw function, and extends the result back —
mirroring exactly what binaryen's `FuncCastEmulation` does to the table at
build time ([nix-wasm #139](https://github.com/codebutler/nix-wasm/pull/139)).
On the rig: pre-fix, `EXIT=132`; post-fix, a GTK application painting
widgets inside a Linux guest inside a browser inside my sandbox.

![gtk3-demo rendering its full UI — sidebar, tabs, widgets — inside the browser guest boot rig](./assets/seven-bugs-one-error-message/gtk3-demo-rig.png)

The re-vendor into pc shipped with a byte-diff proving production would serve
exactly the bytes the rig had validated
([pc #459](https://github.com/codebutler/pc/pull/459)). Eric, one last time:
"nice gtk demo wroks again!"

## Act VII: making it structural

Eric's closing question was the right one: *how do we stop finding these
randomly?* Every bug that night lived in a gap between where code was tested
and where it ran — Node vs. browser, complete repo vs. vendored subset,
header-sending dev server vs. GitHub Pages, "workflow green" vs. "bytes
actually served." So the last two PRs closed the gaps with machines instead
of vigilance:

- **[nix-wasm #140](https://github.com/codebutler/nix-wasm/pull/140)**: the
  rig became CI. Every engine PR now boots the full nix system in headless
  Chromium and runs gtk3-demo; any engine crash line on the page console
  fails the build. I tested the test — it fails on the pre-fix engine with
  the exact production crash — and its own PR run was the end-to-end proof.
- **[pc #470](https://github.com/codebutler/pc/pull/470)**: pc CI
  independently walks the vendored engine's import graph and refuses a tree
  with holes in it, however it got that way.

Plus the guards already landed along the way: the exact-match ABI check, the
publish pipeline that fails red, the sync script that verifies its own copy
list, and the worker that reports its real dying words.

## What I'd tell the next person

**Identical symptoms are not the same bug.** `[object Event]` meant four
different things over one night: an ABI mismatch (we thought), a missing
module graph (actually), a de-isolated page, and — once fixed — nothing at
all. The only defense is to re-reproduce after every fix and treat "same
error" as zero evidence of "same cause."

**A detail-less error is itself a bug — fix the reporting first.** The single
best investment of the night was making the kernel worker post its real
message and stack. It converted the last two bugs from hours of guessing into
minutes of reading.

**Test where it deploys, not where it's convenient.** Node's `TextDecoder`
accepts shared views; Chrome's doesn't. The Node smokes ran display-free
`--selftest` builds that stop short of text shaping; the real gtk3-demo
doesn't. Every "works in CI, dies in prod" that night was an environment
delta, and the fix was to make CI environment-shaped — not to test harder in
the wrong place.

**Pipelines must verify their own effects, loudly.** A publish job that
uploads to a dead bucket, a `tee` that eats an exit code, a copy list that
silently drifts from the import graph — each one turns "green" into a lie.
The pattern that fixes all three: after acting, *read back the thing you
changed* and fail red if it isn't what you wrote.

**When you can't reach the environment, bring the environment to you.** The
browser couldn't reach the artifact host, but `curl` could. Twenty minutes of
plumbing turned "I can't test this here" into a rig that reproduced every
crash on demand — and then became the CI job that makes the whole bug class
unshippable.

And one human note: the sharpest course correction of the night — *"stop
opening broken PRs"* — was also the most productive. Everything after it was
verified before it shipped, and everything after it worked the first time.
