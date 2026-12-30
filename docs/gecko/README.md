# Gecko refresh and Puter upstream updates

This work updates the community Firefox-in-Wasm port used by Surf. The
`codebutler/firefox-wasm` repository is a downstream embedding fork; it did
not originate the Wasm port.

Current Surf builds pin the compressed WASM and data disc alongside their
module glue. Follow the [Gecko module build instructions](../../vendor/gecko/SOURCE.md)
to build and publish a matching pair. The candidate ISO and promotion workflow
documented below target the earlier desktop loader.

For the shared YoreNet HTML document pipeline, reader themes, navigation,
and browser verification procedure, see [YoreNet documents in Surf](./yorenet.md).

The [two-peer verification report](./candidate-19cd322-yorenet-peers.json) adds
98 passing checks for the Puter/theme candidate through real relay discovery
and WebRTC. Publisher and reader use independent browser profiles and distinct
identities on one host; this is not a cross-NAT traversal test.

## Engine session (read before validating a candidate)

The candidate packaging gate checks `dist/gecko.js` for Emscripten `missing function:`
imports before building the ISO. Its [baseline](../../scripts/gecko-stubs-baseline.txt)
contains 37 names extracted from the verified `surf-gecko-candidate-765a993`
release (wrapper `765a99367e05bc55002aeadee6023a5d623c8c2c`, candidate disc
`10cbd74a7922188631175c7597b6c3889edd38bf272f715b3054a6c596833fc5`).
To regenerate the list after verifying a candidate with an intentional stub
change, substitute that candidate's release tag for `TAG` and run:

```sh
TAG=surf-gecko-candidate-765a993
curl --fail --location "https://github.com/codebutler/firefox-wasm/releases/download/$TAG/gecko.js-v0.0.9.tar.gz" -o /tmp/gecko-stub-baseline.tar.gz
tar -xOzf /tmp/gecko-stub-baseline.tar.gz gecko.js/dist/gecko.js \
  | grep -o 'missing function: [A-Za-z0-9_$.]*' \
  | sed 's/^missing function: //' | sort -u > scripts/gecko-stubs-baseline.txt
```

Since 2026-10-16 Surf runs Gecko in a worker engine session on every renderer
(`sdk/lib/gecko/session.ts`; see
[the Skia migration plan](../legacy-engine-skia-plan.md)). The probes were
written for the page-hosted engine. `scripts/e2e/gecko-probe-setup.mjs` now
reaches the engine through the session's own worker protocol instead:
`globalThis.geckoProbeEngine` sends ordinary `cmd` messages
(`evalChrome`, `load`, `save`, `setTheme`) with ids the session never mints,
records the session's `call` requests in `geckoProbeCallbacks`, merges the
probe's `env` into the boot message, and keeps the transferred placeholder
canvas for on-screen coordinates. `geckoProbeSockets` traces every socket the
engine opens through the session: connect requests and answers, each chunk's
size and first bytes, and closes.

Ported and run against the worker session: `surf-ipv6-probe.mjs`,
`surf-gecko-errors-probe.mjs` (new), `surf-gecko-inputs-probe.mjs` (default
mode), `surf-gecko-scrollbars-probe.mjs` and `surf-gecko-reload-probe.mjs`.
Still page-hosted and not yet meaningful: the saves, repaint, lifecycle and
stream-mode inputs probes, which read engine internals (the save map, the
Emscripten module, frame hooks) that now live in the worker. The placeholder
canvas cannot be read back, so probes take desktop screenshots instead of
`toDataURL()` captures.

## Scoped IPv6 candidate 4b7af3b

The [scoped IPv6 wrapper work](https://github.com/codebutler/firefox-wasm/pull/16)
(#13–#16 in the fork) preserves numeric IPv6 scope IDs to the embedder's
transport (`tcpTransport.supportsScopes`), looks interface names up live
through `scopeIndex` for guest `if_nametoindex()` and `getaddrinfo()`, and
returns the target libc's errno values across the socket bridge. Master
[build 38790638332](https://github.com/codebutler/firefox-wasm/actions/runs/38790638332)
is preserved as release
[`surf-gecko-candidate-4b7af3b`](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-4b7af3b)
and packaged by [run 38941648080](https://github.com/codebutler/yore/actions/runs/38941648080)
as [candidate `4b7af3b`](./candidate-4b7af3b.json):
`a0e404c566b4aa1b1e260c9b22acec1bdced3f0c8dbc3aeaaacc29f5f65e6a4d`
(70,582,272 bytes, optimized). Puter remains pinned to `f08e4aa`.

Each run below used the same server and harness with the live image
`a00c548` as the control. The [parity summary](./candidate-4b7af3b-parity.json)
records both images' numbers:

- [Two-profile YoreNet HTTP](./candidate-4b7af3b-ipv6-peers.json) over real
  WebRTC: 18/18 for both (named, keyed, literal IPv6 and friendly names; fonts,
  relative links, GET forms).
- [Socket errors and scopes](./candidate-4b7af3b-errors.json)
  ([control](./candidate-4b7af3b-errors-live-control.json)): 5/5 for both. The
  engine receives the host's live scope catalogue (`lan`=1, `yorenet`=2). A
  refused connection and an unknown `yore.internal` name end on Gecko's
  `connectionFailure` page.
- [Pickers, uploads and fonts](./candidate-4b7af3b-inputs.json): 33/33 for both.
- Native scrollbars: 14 checks pass on both, then both stop at the same probe
  step.
- [Upgrade from the live disc plus six reloads](./candidate-4b7af3b-upgrade-local.json)
  and a [fresh install](./candidate-4b7af3b-fresh-install-local.json) retain the
  exact candidate hash.

A desktop browsing its own site (single-browser IPv6 probe) stalls on some
subresources with either image: 5 of 30 connections for the candidate and 7 of
35 for the live image received the response head and nothing after it. The
defect reproduces with raw `hostConnect` and no Gecko:
[#1799](https://github.com/codebutler/yore/issues/1799). Leaving the
connection-refused page also stalls with both images:
[#1800](https://github.com/codebutler/yore/issues/1800). The later fix makes
`hostConnect` refuse an unbound port on this desktop's gateway immediately;
the error page and the following navigation now each settle in about a second.

**Scoped URLs are not supported.** Firefox's URL parser follows the WHATWG URL
grammar, which has no IPv6 zone identifiers. `http://[fe80::1%251]/`,
`%25lan` and `%1` are all rejected by `new URL()`, and Surf opens no socket
for them. Scope support therefore reaches guest sockets (the fork's NSPR and
WasmFS fixtures) and pc's `hostConnect(…, scopeIndex)`, but not HTTP
navigation.

## Resume, arguments and GC-hazard candidate dd9faf4

Fork master `dd9faf4` adds patches 0020–0028 to 0015–0019. Most of them close
GC and resume hazards in the experimental wasm JIT, the stale-pointer family of
#2185 and #2192. Only 0021 fixes a bug that hits with the JIT off; 0020 changes
no behaviour, and 0028's race needs a JIT deopt resume.
- **0020** ([firefox-wasm#22](https://github.com/codebutler/firefox-wasm/pull/22))
  deletes the unlocked per-function call table left in `js::RunScript`'s
  observe block (#2190). Since 0016 only the main thread reached it, so the
  race was already gone; this removes the table.
- **0021** ([#23](https://github.com/codebutler/firefox-wasm/pull/23)) caps
  interpreter nesting on the host stack (#2137). With the JIT off, a recursion
  that re-enters the interpreter through a native (`apply`, an accessor, a
  Proxy trap, a sort comparator) overflowed V8's stack with an uncatchable
  `RangeError` and killed the thread. It now ends in a catchable
  `InternalError`.
- **0022** ([#24](https://github.com/codebutler/firefox-wasm/pull/24)) stages
  GC-current actuals for arguments objects and rest arrays. Previously a GC
  between entry and the allocation left raw stale parameters there (#2192's
  read site).
- **0023** ([#25](https://github.com/codebutler/firefox-wasm/pull/25)) moves the
  argument bookkeeping past the actuals. Its slots 8–10 overwrote actuals 8–10
  in calls with 9 to 16 arguments, which gave wrong `arguments` and rest
  results. It has nothing to do with the GC.
- **0024** ([#26](https://github.com/codebutler/firefox-wasm/pull/26)) hands a
  deopt-resumed frame its arguments object (#2198). Before it, a frame resumed
  past `JSOp::Arguments` read another call's formals through stale stack memory.
  The shell repro returned the wrong value 500 times in 300,000 calls.
- **0025** ([#27](https://github.com/codebutler/firefox-wasm/pull/27)) makes a
  deopt resume read a traced snapshot of the spill, one per nesting depth. A GC
  or nested resume during the resume can no longer leave its script,
  environments, callee or arguments object stale. A frame with no env root gets
  a constant or the global lexical environment, never an untraced local, and
  debuggee code no longer runs in the JIT.
- **0026** ([#28](https://github.com/codebutler/firefox-wasm/pull/28)) turns off
  compaction while JIT frames are live, and re-keys the JIT's script tables
  when the GC moves scripts (#2185).
- **0027** ([#29](https://github.com/codebutler/firefox-wasm/pull/29)) stages the
  real CallObject for mapped arguments objects. The JIT had given them a null
  call slot, and the next full GC died marking it (#2185's
  `processMarkStackTop` crash).
- **0028** ([#30](https://github.com/codebutler/firefox-wasm/pull/30)) makes
  PBL's deopt-resume hand-off per thread (#2197). A DOM or service worker that
  entered a function in that window took the main thread's resume environment.
  It then failed `ContextChecks` in `InitFunctionEnvironmentObjects`, or a class
  check read the other runtime's cell out of bounds. #2197's original
  `setAliasedBinding` death, seen with the JIT off, is a different cause and
  stays unexplained.

The fork's `patches/README.md` has the design and the measurements.

The candidate disc is
`96f0eb3b7025b029123145875f287786d26c9e4abf4d5b37738b32186cd64111`
(70,582,272 bytes), wrapper `dd9faf40ca228b2c8bb13cc8a9250cf881e51283`
([build 41352255424](https://github.com/codebutler/firefox-wasm/actions/runs/41352255424),
release [`surf-gecko-candidate-dd9faf4`](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-dd9faf4),
[packaging run 41362913476](https://github.com/codebutler/yore/actions/runs/41362913476)).
It supersedes `10cbd74a` (wrapper `765a993`, 0015–0019), which was validated
but never promoted.
[Validation](https://github.com/codebutler/yore/issues/1930#issuecomment-6566285142):
- JIT on: 0/24 app-thread and 0/24 worker deaths on YouTube home → watch → home.
  All 24 reached every title, and 515 host-stack suspensions were all survived.
- JIT off: 0/24, all titles reached.
- JIT on with `GECKO_WJ_VALIDATEHELPER=1`: 0/12.
- The recursion page ends in catchable `InternalError`s in both modes.
- `surf-gecko-probe`, all four cases: 13/16. The three failures are the headless
  `<select>` popup checks, and `10cbd74a` fails the same three on the same
  harness.

At #2185's earlier rate of about 1 in 12 to 32 loads, 24 clean JIT-on loads
lower the estimate but do not prove the family gone.

Promotion is Eric's step (`gecko-promote.yml` with this image hash, the
current `56cd1239…` and the validation link).

The JIT stays off by default (`yore.gecko.wasmJit`). Open issues:
- #2203 (closed 2026-12-21, not reproduced): YouTube's watch app sometimes throws `insertBefore` on a non-Node and
  never finishes building. It happened in 2 of 61 JIT-on loads across two discs
  and 0 of 32 JIT-off. That is too few to say it needs the JIT. A recount on
  `runtime-2` (2026-12-20, below) found 0 in 23 JIT-on and 0 in 11 JIT-off
  loads, so it stands at 2 of 84 JIT-on, both on the diagnostic disc.
  `scripts/e2e/surf-gecko-youtube-count.mjs BASE OUT jit|nojit|jit-validate N`
  repeats the count; it reads the engine's own log, including
  `yore.gecko.socketDebug`'s connection trace.
- #2197 stays open. 0028 fixes the resume hand-off race that a diagnostic disc
  caught, but the original service-worker death was seen with the JIT off,
  which that race does not explain.

## Host-stack charge, unwind and worker-ref candidate 765a993

With the experimental wasm JIT on, YouTube killed the app pthread in every
trial (#1930). BotGuard's recursion alternates JIT and PBL frames, and the
JIT's depth guard charged only its own frames, so V8's stack overflowed with
an uncatchable `RangeError` at half the guard's budget. Fork patch 0015
([firefox-wasm#18](https://github.com/codebutler/firefox-wasm/pull/18))
charges PBL→JIT edges and PBL activations to the guard. Before a deep PBL
activation it probes the real host stack and reports a catchable
`InternalError` instead of overflowing. It also restricts the JIT to the
main runtime.
[firefox-wasm#19](https://github.com/codebutler/firefox-wasm/pull/19) adds two
patches:
- **0016** closes the remaining worker routes into the JIT's state: GC root
  tracing, fuse-pop invalidation, depth calibration, and an unlocked static
  map in `js::Interpret` (#2190).
- **0017** fixes the out-of-bounds read that was still killing the thread
  (#2185). PBL's cross-activation unwind re-raised the exception with a stack
  capture after its exit frame was popped, walking a stale frame pointer, and
  for a caught exception it replaced the exception with `undefined`.

[firefox-wasm#20](https://github.com/codebutler/firefox-wasm/pull/20) adds
**0018**. It makes PBL's unwind carry per thread, because a DOM worker's catch
could clear or replace the main thread's saved exception. It clears the
carried values together with the flag. The headroom over-recursion report has
a normal stack again: 0015 had made it stackless after a crash that turned out
to be 0017's re-raise. `GECKO_WJ_OVERSTACKLESS=1` keeps the stackless form.

[firefox-wasm#21](https://github.com/codebutler/firefox-wasm/pull/21) adds
**0019**, which fixes the background-worker deaths of #2129.
`CacheWorkerRef::RemoveActor` (DOM Cache) removed the actor from its list
inside `MOZ_DIAGNOSTIC_ASSERT(...)`. This build deliberately compiles
diagnostic asserts out: the pinned `build/defines.sh` leaves
`EARLY_BETA_OR_EARLIER` empty. So the removal never ran. Destroyed actors stayed
listed, and worker shutdown made virtual calls into freed memory, which ended
the worker with `null function` or `function signature mismatch`. 0019
removes unconditionally and asserts on the result.

The fork's `patches/README.md` has the design and the measurements.

The candidate disc is
`10cbd74a7922188631175c7597b6c3889edd38bf272f715b3054a6c596833fc5`
(70,516,736 bytes), wrapper `765a99367e05bc55002aeadee6023a5d623c8c2c`
([build 41194481832](https://github.com/codebutler/firefox-wasm/actions/runs/41194481832),
release [`surf-gecko-candidate-765a993`](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-765a993),
[packaging run 41203269340](https://github.com/codebutler/yore/actions/runs/41203269340)).
It supersedes `dcea9656` (wrapper `da86cfc`, 0015–0018) and `3638db83`
(wrapper `7e89da6`, 0015–0017), neither of which was promoted.
[Validation](https://github.com/codebutler/yore/issues/1930#issuecomment-6543982821):
- JIT on: 0/12 app-thread deaths. All 12 loads reached the watch title, and
  39 headroom reports in 11 loads were all survived.
- JIT off: 0/5.
- Worker deaths: 1 of 17 loads, down from 12–15 of 16 on 0018 builds, and
  none at the #2129 site (see open issues).
- The recursion page ends in catchable errors with the JIT on.
- `surf-gecko-probe`, webgl-first with the JIT on and webgl2-first with it
  off, matches `dcea9656`.

The JIT-on death rate on YouTube went from 12/12 on `56cd1239` to 3/12 with
0015 and 0016 but no 0017. A named diagnostic build with 0017 switched off
died 2/8, both in the re-raise. On the pre-merge 0018 build, 3 of 40 JIT-on
loads still died, all in the GC stale-pointer family of #2185, so the clean
12 above does not show that family gone.

Promotion is Eric's step (`gecko-promote.yml` with this image hash, the
current `56cd1239…` and the validation link).

The JIT stays off by default (`yore.gecko.wasmJit`). Open issues:
- #2185 and #2192: one stale-pointer family with the JIT on, about 1 in 12
  to 32 loads. The post-barrier verifier (GC zeal 5) runs clean in the shell
  and in the browser, so it is not a missing barrier. #2192's
  "cross-compartment" value turned out to be a stale pointer. A diagnostic build
  caught it: an object allocated last in a nursery chunk was moved by a minor
  GC that ran inside the out-of-line fallback of the JIT's inline call-object
  allocation, and the pre-GC pointer was then stored into a fresh one-element
  array. The stale copy is not in a dominating local. A/B runs on the JIT's
  rooting of values that arrive through a join are under way.
- #2137: a JIT-off recursion under JSPI still overflows. The probe is a JS
  import, so it cannot measure the wasm secondary stack.
- #2197: one worker death in the 17 validation loads, at a different site: a
  service worker's event handler, running in PBL, read out of bounds in
  `EnvironmentObject::setAliasedBinding` (a stale environment on a thread
  where the JIT does not run). Seen once so far.

`scripts/e2e/surf-gecko-probe.mjs` reports `jitDisabled` from the engine's
options again (`opts.env`); it read a stale module field and always reported
the JIT as on.

## Live channel

Since #2815 the desktop installs the `gecko-runtime` disc `runtime-2`
(`feecf07b…`, 60,882,944 bytes). Its engine is the prebuilt release
`surf-gecko-candidate-9c32d59` (`9c32d59fd048dcf39e997fce82cf6f16a80c2794`,
which is `dd9faf4` with 0015–0028, plus module loading, HiDPI and inline IME;
see `vendor/gecko/SOURCE.md` for the vendored wrapper). The legacy `gecko`
channel, which older desktops read, now points at `4f4cc67a…` from the same
release. The history below predates both.

On `runtime-2` (Surf, headless Chromium on macOS, DOM renderer, DPR 1, host
load average 88–140), the YouTube counter's home → watch → home runs gave:

| Arm | Valid runs | #2203 signature | App-thread deaths |
|---|---|---|---|
| JIT on | 23 of 26 | 0 | 1 |
| JIT off | 11 of 12 | 0 | 0 |

Invalid runs: three timed out in Setup, and one lost its watch navigation to
YouTube's own home-page `?themeRefresh=1` reload. That run predates the
counter's home settle and its `superseded` rule, and was reclassified by hand.
The JIT-on death (#2889) was the app pthread (`em-pthread-20`) failing with `memory
access out of bounds`, about 6 s after the watch title. Surf showed "Gecko
engine stopped", and the counter's next navigation started a new engine. The
lightweight thread trace captured no stack. JIT-on runs logged 24–62 compile
lines and JIT-off runs none. YouTube's own content errors reached the log in
both arms, so a TypeError would have been counted. 144 connections to video-CDN
hosts (`rrN---sn-….googlevideo.com`) failed to resolve and 185 opened. The
failed names tried also return NXDOMAIN from public resolvers.

[Promotion run 40239312347](https://github.com/codebutler/yore/actions/runs/40239312347)
published the theme-assets candidate on 2026-10-25 UTC. The live ISO is
`56cd12395585e589567bc12386f0222c27917ec8e68951768c19d43cedea2be1`
(70,582,272 bytes), with wrapper `d3420929988e9e2a2e9de820199286323e40a915`
([firefox-wasm#17](https://github.com/codebutler/firefox-wasm/pull/17),
[build 40228669959](https://github.com/codebutler/firefox-wasm/actions/runs/40228669959),
release [`surf-gecko-candidate-d342092`](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-d342092))
and Puter engine `f08e4aa189eb02015568aea1085dab77a187c330`. The wrapper serves
`setTheme` images from `resource://embed-theme/`, so pages whose CSP `img-src`
omits `data:` keep the scrollbar arrows, select arrow and checkbox marks (see
[Native scrollbars](#native-scrollbars)). The scrollbar probe
[passed 20/20](./candidate-d342092-scrollbars.json) under `img-src 'self'`, and
news.ycombinator.com showed its arrows on the Skia renderer
([validation](https://github.com/codebutler/yore/pull/1944#issuecomment-6404110188)).
After promotion, a fresh client resolved the live channel to this hash. The
previous image stays available for rollback at
`history/a0e404c566b4aa1b1e260c9b22acec1bdced3f0c8dbc3aeaaacc29f5f65e6a4d.json`.

The paragraphs below describe earlier live images and are kept as history.

[Promotion run 38950426077](https://github.com/codebutler/yore/actions/runs/38950426077)
published the [scoped IPv6 candidate](#scoped-ipv6-candidate-4b7af3b) on
2026-10-16 UTC. The live ISO is
`a0e404c566b4aa1b1e260c9b22acec1bdced3f0c8dbc3aeaaacc29f5f65e6a4d`
(70,582,272 bytes), with wrapper `4b7af3b52006a6a63215e42a39eb58963a73c64d`
and Puter engine `f08e4aa189eb02015568aea1085dab77a187c330`. After promotion,
a [fresh installation](./candidate-4b7af3b-live-fresh.json) and an
[upgrade from `a00c548` plus six reloads](./candidate-4b7af3b-live-upgrade.json)
went through the real live channel with native fetch and no manifest override,
and both retained the exact promoted hash. The previous image stays available
for rollback at
`history/a00c548b030ec62748ef7e1480339859e9f7654c85583056c16e0c9a1183fb21.json`.

[Promotion run 37516602117](https://github.com/codebutler/yore/actions/runs/37516602117)
published the combined native-save and YoreUI scrollbar disc on 2026-10-06 UTC.
The live ISO is
`3e3a598aa56403bd06a343a845aaf3e8d9999f0a186ec74de9f8e8446b5315ed`
(70,451,200 bytes), with wrapper `2c370e93129aec638bab7f0b3c13638c3e745b14`
and Puter engine `f08e4aa189eb02015568aea1085dab77a187c330`. The tested wrapper
has the same tree as merged engine `490ac0750b91252b1574443967bbfe73cdb33d58`.
[Release evidence](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-2c370e9)
and the [exact pointer](./candidate-2c370e9.json) identify the verified bytes.

On deployed Surf, the public image passed 144 checks:
[18 scrollbars](./candidate-2c370e9-scrollbars.json),
[57 browser/WebGL/form-theme and engine replacement](./candidate-2c370e9-browser.json),
[23 saves](./candidate-2c370e9-saves.json),
[33 pickers/fonts](./candidate-2c370e9-inputs.json), and
[13 redraw checks](./candidate-2c370e9-repaint.json), with zero pixel mismatches
and no resize. The real [fresh installer](./candidate-2c370e9-fresh-install.json)
and [production upgrade plus six reloads](./candidate-2c370e9-upgrade-production.json)
retained the exact candidate hash. These pre-promotion tests substitute only the
channel manifest; the ISO download, installer UI, integrity verification and
engine stay real. [Local upgrade/reload evidence](./candidate-2c370e9-upgrade-local.json)
uses the production-shaped development server.

After promotion, [fresh installation](./candidate-2c370e9-live-fresh.json) and
[upgrade plus six reloads](./candidate-2c370e9-live-upgrade.json) passed against
the real live channel with native fetch and no manifest override. Both retained
the exact promoted hash. The archived rollback pointer matches the previous
live pointer byte for byte.

The previous redraw image remains available for rollback at
`history/36fb928b440e960a1d79faa65c6a9cc59edf6210e60383b173dc3a4cc43158d6.json`.
Its [historical release evidence](https://github.com/codebutler/yore/pull/1450)
and [pointer](./candidate-dbc43e5.json) remain available.
The [picker/font release](https://github.com/codebutler/yore/pull/1419) and
[installer report](./candidate-616ead7-installers.json) retain their historical
results, including the separate discovery and startup investigations.

Surf uses Gecko as its only browser engine; the start and connection screens
are native YoreUI widgets. The package installs on first navigation.
Earlier candidate sections below retain their pre-promotion state as history.

## Native save bridge

Surf's Save Page, Save Link, Save Image and Save Media actions use the privileged
engine `save()` command. Ordinary attachment responses and `download` links use
Gecko's helper-app launcher and transfer observer, retaining the original
response rather than fetching it again from the host. The minimal GRE supplies
these components in `EmbedSaves.sys.mjs`; it does not load Firefox's download UI.

The generic `onSave(request, { signal })` callback asks shared YoreUI to choose
a YoreFS destination. The selected path remains in a host-owned closure. Gecko
receives only its basename and writes to a unique temporary guest directory.
On completion, bounded binary chunks cross the bridge and a worker assembles
the Blob before the host writes it. Errors reach a Save Failed dialog. Existing
files require replacement confirmation; folders cannot be replaced by a save.
A path changed during the download requires fresh confirmation.

Save Page is explicitly **HTML only**: it serializes the loaded document with
absolute links, without bundling its external resources. Resource saves retain
the current document's principal, referrer and cookie settings. Navigation or
owner disposal withdraws pending UI and rejects late destination replies.
This is buffered saving, without a background download manager or streaming API.

The save probe uses actual guest pointer input, the shared destination picker,
read-only disc errors and VFS byte readback:

```sh
node scripts/e2e/surf-gecko-saves-probe.mjs \
  http://127.0.0.1:8845 /tmp/candidate.json /tmp/gecko-saves
```

`GECKO_PROBE_ISO_URL` selects an exact local image. Append `baseline` against the
shipped host/engine to record its former no-op Save Page action. The probe
enables compositing, keeps launch flags stable and explicitly shows scrollbars.
Set `yore.gecko.saveDebug=1` for chooser, destination and write-stage diagnostics.
This bridge requires its rebuilt engine disc and is included in the live image above.

The [optimized engine build](https://github.com/codebutler/firefox-wasm/actions/runs/37495531080)
is wrapper `ab76c8440ecff675131b94688dc86837290c3c8d`, still on Puter
`f08e4aa189eb02015568aea1085dab77a187c330`. Its locally packaged ISO is
`e5c56e1553dc43f0e9d3830584e31d80993fe8450cff458f49e0a0df9b66f4a9`
(70,451,200 bytes). This hash identifies local packaging, not a published disc.

Local browser validation passed [23 save checks](candidate-ab76c84-local-saves.json),
[33 picker/font checks](candidate-ab76c84-local-inputs.json), and
[13 composited redraw checks](candidate-ab76c84-local-repaint.json). The save
checks include Unicode filenames, empty and binary payloads, an 8 MiB SHA-256
comparison, reopening saved HTML, overwrites, read-only and folder errors,
content-driven navigation and independent window lifetimes. The first candidate
`c1bce58` failed helper-app downloads because it read the final target instead
of the completed `.part` file; it is superseded by `ab76c84`.

The approved [prerelease](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-ab76c84)
and [immutable packaging run](https://github.com/codebutler/yore/actions/runs/37509468125)
produce [candidate `ab76c84`](candidate-ab76c84.json),
`ab3b34c1d5388d689a9efcea051d7fd6742e2948781dc20b11f02d80a8b84914`
(70,451,200 bytes). The downloaded release archive matches the tested archive
byte for byte, and the public disc passes SHA-256 verification. This save-only candidate
was not promoted; the combined save/scrollbar release above supersedes it.

Using the public image URL directly, the exact published disc passed
[23 save checks](candidate-ab76c84-saves.json),
[33 picker/font checks](candidate-ab76c84-inputs.json), and
[13 composited redraw checks](candidate-ab76c84-repaint.json). All seven redraw
samples matched the rendered surface with zero pixel mismatches and no resizes.
The save picker was visually checked in light and dark accent themes, including
the settled read-only error dialog.

## Native scrollbars

The headless engine's default Android scrollbar backend reserves 6px gutters
without visible desktop controls. Wrapper `2c370e93129aec638bab7f0b3c13638c3e745b14`
selects the desktop drawing backend, 16px scrollbars, single end arrows and
non-overlay behavior. Gecko still owns scroll layout, input and hit testing.

The host's UA stylesheet styles anonymous XUL scrollbar parts using the same
YoreUI palette, opacity values, borders and shared chevron artwork as desktop
scrollbars. Keep the outer scrollbar's native appearance: removing it collapses
the gutter. Theme and accent changes update existing pages and embedded frames.
Page-authored `scrollbar-width: none` and `overflow: hidden` remain effective.

The theme's images (the scrollbar chevrons, select arrow and checkbox marks)
must not be `data:` URLs. Gecko charges a UA sheet's image loads to the page's
document, so a page whose CSP `img-src` omits `data:` (Hacker News) blocks them.
Engines with `codebutler/firefox-wasm#17` expose `themeAssetBase`. pc then sends
the art as `setTheme` assets, served from the CSP-exempt
`resource://embed-theme/`; older engines keep the inline URLs. The scrollbar
fixture sends `img-src 'self'`, so in candidate mode the probe now fails on any
engine without theme assets (every disc before #17). Use `baseline` mode to
measure an older image. The probes change the accent through Appearance's
`setAccent`: `data-accent` on `<html>` is now written by the preferences store,
not read, so setting it changes nothing.

```sh
node scripts/e2e/surf-gecko-scrollbars-probe.mjs \
  http://127.0.0.1:8847 /tmp/candidate.json /tmp/gecko-scrollbars
```

The probe explicitly disables agent-browser's scrollbar hiding, measures page,
nested, textarea and iframe gutters, and drives real arrow, drag, wheel and
keyboard input. Append `baseline` to capture the shipped engine for comparison.
The [baseline](candidate-2c370e9-scrollbar-baseline.json) measured 6px gutters.
The [early diagnostic run](candidate-2c370e9-scrollbar-diagnostic.json) passed
18 checks using explicit temporary preferences. The
[optimized engine build](https://github.com/codebutler/firefox-wasm/actions/runs/37499193719)
then passed [all 18 checks from a fresh start](candidate-2c370e9-local-scrollbars.json),
without diagnostic preference changes. The long-page screenshot confirms a
16px minimum thumb length.

The [local disc manifest](candidate-2c370e9-local.json) identifies ISO
`f27976797e262e048fa5875a35ee3a66bab1942085fb602280a8ca13f35e2bf4`
(70,451,200 bytes). It describes local packaging, not a published candidate.
The same artifact passed [23 native save checks](candidate-2c370e9-local-saves.json)
and [13 composited redraw checks](candidate-2c370e9-local-repaint.json), plus
[55 browser and form-theme checks](candidate-2c370e9-local-browser.json).
Use `GECKO_PROBE_ISO_URL` with a served local ISO for these local manifests; their
content-addressed URLs have not been published.
This change follows the native save bridge (#1456), is tracked by #1465,
and is included in the combined live image above.

## Installer and reload verification

`scripts/e2e/surf-gecko-reload-probe.mjs BASE OLD_POINTER|fresh EXPECTED_POINTER OUT`
checks the real installer and exact persisted disc bytes. Upgrade mode performs
six further desktop/engine reloads. `GECKO_PROBE_CANDIDATE_CHANNEL=1` selects a
candidate manifest after desktop boot, without substituting any ISO bytes.
Omit it after promotion to verify the actual live channel and native fetch.
`GECKO_PROBE_STARTUP_DIAGNOSTICS=0` disables the optional startup observer;
`GECKO_PROBE_KEEP_OPEN=1` preserves a failed session for investigation.

The [plain-desktop control](./candidate-2c370e9-startup-control.json) reproduced
#1458 with no Gecko installed: agent-browser 0.38.2's CLI `reload` returned the
older, non-isolated bootstrap document, with no driver relaunch. A full navigation
and then `location.reload()` in the same session both booted a newer isolated
document. The probe now requests a real page reload through agent-browser and
asserts advancing `performance.timeOrigin` and cross-origin isolation before
opening Surf. It neither reconnects the debugger nor forces a paint. This
isolates the failure to the driver's reload path; the internal CDP cause remains
a driver follow-up. Failed production attempts are retained in
[the startup investigation report](./candidate-2c370e9-startup-failure.json).

## IPv6 socket release

The [IPv6 wrapper fix](https://github.com/codebutler/firefox-wasm/pull/5) corrects
WasmFS endpoint storage, enables native IPv6 in NSPR's Emscripten build, and
removes the obsolete IPv6-disable preference. DNS keeps its synthetic address
mapping. The first candidate, `c1ce7fa`, is rejected: it corrected WasmFS but
still failed at NSPR's IPv6-to-IPv4 emulation layer.

The corrected [optimized build](https://github.com/codebutler/firefox-wasm/actions/runs/37397727673)
and [packaging run](https://github.com/codebutler/yore/actions/runs/37403656314)
produce [candidate `0d638b2`](./candidate-0d638b2.json),
`374b5b554b6e3dc1f438d059d7ca8f4772469dc20d378574efcacd7d54827cce`
(70,516,736 bytes). Puter remains pinned to `f08e4aa`.
This historical image has been superseded by the redraw release described above.

The exact image passes [13 local HTTP-address checks](./candidate-0d638b2-ipv6.json)
and [14 checks with an independent publisher](./candidate-0d638b2-ipv6-peers.json).
Both full magic DNS forms and literal IPv6 URLs render the publisher's page,
load its fonts, follow relative links and submit GET forms. The peer run uses
real WebRTC and virtual TCP between separate browser profiles on one host;
it does not establish cross-NAT behavior.

[Other regressions](./candidate-0d638b2-regressions.json) pass 57 browser/WebGL/theme
and same-page upgrade checks, 33 picker/font checks, 30 YoreNet document checks,
and ordinary external HTTPS. The wrapper passes 28 unit/native-sanitizer tests,
six actual WasmFS socket cases, and twelve blocking/nonblocking NSPR cases.
See [HTTP-address verification](./yorenet.md#http-addresses-and-the-socket-bridge)
for the baseline, rejected candidate, native tracing, and probe commands.
The host-side follow-up fixes friendly HTTP hostname routing and the discovery
probe cleanup race; see [HTTP-address verification](./yorenet.md#http-addresses-and-the-socket-bridge).

## Host follow-ups and reload verification

The host now awaits discovery-probe cleanup and routes friendly HTTP names
through the server roster, checking their full key against the destination
IPv6 identity. The normal-preflight, independent-publisher probe passes
[20 checks](./host-followups.json); no engine rebuild is needed.

The earlier startup stall was reproduced during repeated desktop reloads with
agent-browser 0.36.0. The page heartbeat stayed responsive, no Gecko worker
had started, and module/plain-JavaScript/cross-origin fetches all stalled.
The server answered directly in about 1 ms. Both Chrome 154.0.8037.57 and
154.0.8037.98 reproduced it; ten module-only reloads without Gecko passed.
Terminating the old workers before reload did not prevent it. Detaching the
automation debugger released the blocked requests and the unchanged page
finished starting Gecko without a reload.

The repository now pins agent-browser 0.38.2, whose maintained release includes
CDP transport fixes. The same upgrade and six subsequent desktop/Gecko reloads
passed [all seven starts](./host-reloads.json) with no detach/reconnect or
product workaround. This establishes the
fix for the reproduced automation stall; it is not proof about every possible
user-reported freeze. The probe saves heartbeat, worker and completed-module
observations alongside screenshots for any recurrence:

```sh
node scripts/e2e/surf-gecko-reload-probe.mjs \
  http://127.0.0.1:8845 docs/gecko/candidate-19cd322.json \
  docs/gecko/candidate-0d638b2.json /tmp/gecko-reload
```

The first pointer seeds an older installed disc. After a full reload clears
all provisioning overrides, the normal update UI fetches the live channel.
The probe verifies the installed hash and native fetch path after six more
reloads. This is a live-channel test: the expected pointer must identify the
image currently published, and its version must differ from the old pointer.

## Canvas frame commits

Surf's Gecko canvas can have current pixels while the desktop still displays an
older window snapshot. With HTML-in-canvas enabled, worker-owned OffscreenCanvas
presents must explicitly invalidate their compositing host. Resizing happens to
refresh that snapshot, masking the missing commit signal.

The [repaint baseline](./repaint-baseline.json) against shipped `0d638b2` reproduced stale typing,
textarea selection, document selection and a checkbox. Typed text differed from
the actual engine canvas by 801 pixels, textarea selection by 6,102 and document
selection by 4,800. One explicit host invalidation reduced the typed-text
difference to zero without resizing. With the outer compositor disabled, the
same shipped engine passed [all 11 checks](./repaint-direct-control.json) with zero pixel differences.

[Wrapper PR #7](https://github.com/codebutler/firefox-wasm/pull/7) adds an optional
`onFrame` callback after a GPU present or software pixel upload. GPU subscribers
continue receiving commits beyond the historical 600-present startup cap;
directly displayed canvases retain that cap. The renderer subscribes only when
compositing is active and routes commits through `invalidateHostedDescendant`.
Disposal suppresses late callbacks. There is no host polling or synthetic resize.
The wrapper change requires a rebuilt disc; passing an option to the shipped
wrapper alone does not enable it.

The pixel probe uses actual mouse/keyboard input and compares desktop screenshots
with the engine canvas. It checks focus, typing, textarea and document selection,
a checkbox, autonomous animation after 600 presents, and unchanged viewport size
and resize count:

```sh
node scripts/e2e/surf-gecko-repaint-probe.mjs \
  http://127.0.0.1:8845 /tmp/candidate.json /tmp/gecko-repaint
```

Use `GECKO_PROBE_COMPOSITOR=0` for the direct-presentation control, or append
`baseline` to reproduce the stale pixels and one-invalidation repair on the old
disc. `GECKO_PROBE_ISO_URL` selects a local exact candidate image. The default
probe explicitly enables Chromium's `CanvasDrawElement` feature and verifies
that the requested renderer is active. Before opening Surf, persistent debug
flags `yore.gecko.presentDebug=1`, `yore.gecko.chromeDebug=1`, and
`yore.canvas.hostDebug=2` trace renderer presents, received frame commits, and
the host invalidation/paint path respectively.

The [optimized build](https://github.com/codebutler/firefox-wasm/actions/runs/37464207840)
produces [candidate `dbc43e5`](./candidate-dbc43e5.json), ISO
`36fb928b440e960a1d79faa65c6a9cc59edf6210e60383b173dc3a4cc43158d6`.
Its [composited pixel report](./candidate-dbc43e5-repaint.json) passes all 13
checks: every sampled region has zero pixel differences, notifications continue
through present 799, and no resize occurs. The
[direct-presentation control](./candidate-dbc43e5-direct.json) passes all 11 checks
with zero pixel differences. These runs install the exact public disc from
[packaging run 37468178565](https://github.com/codebutler/yore/actions/runs/37468178565),
whose download and packaged binary hashes were independently verified. The
initial local ISO had a different container hash but identical full provenance
and engine-file hashes; the published image was tested separately.

Two earlier direct-control attempts reset to `about:blank` before loading Surf:
the probe's inherited launch arguments replaced its opening command's flags.
An independent CLI reproduction changed the launch hash and reset the tab when
given an empty arguments environment. The probes now keep the same launch
arguments on every command, including lifecycle checks that expose `gc()`.
The published runs above use that corrected harness.

The browser and picker probes also wait up to five seconds for their normal guarded
host-control clicks to succeed. With compositing enabled, the prompt appeared in
the accessibility snapshot before the driver considered it hit-testable; two
earlier runs stopped after 31 passing checks with an occlusion rejection. The
retained browser showed the prompt correctly, and the same guarded click later
succeeded. The wait records its retries and never bypasses occlusion or forces
focus, painting, or resizing. Reopening the date picker exposed the same actionability
race. The picker probe also observes the end of the existing asynchronous sheet
exit animation after navigation, instead of asserting disappearance from one
immediate snapshot. Earlier attempts are retained in the regression report.
The pixel probe does not use these helpers.

The YoreNet probe's former CSS-only resize changed its window DOM to 880×740
while the actual compositing host remained 760×520. A submitter-override click
therefore landed below the visible window and looked like a navigation timeout.
The probe now drags the real resize handle, verifies that the window and host
sizes agree, records click rectangles, and rejects clicks outside the visible
host. This isolates those two repaint-candidate timeouts; it does not establish
the cause of the older navigation failures recorded under lifetime cleanup.

One [earlier local lifecycle attempt](./candidate-dbc43e5-lifecycle-first-attempt.json)
stopped at the bounded heap-collection check after closing one of two audio-playing
windows. Workers, sockets, audio, queues and module references were released.
An unchanged repeat and the [published-disc run](./candidate-dbc43e5-lifecycle.json)
both passed all 79 checks with compositing enabled; those passing repeats do not
explain the earlier missed collection. The [broader published-disc matrix](./candidate-dbc43e5-regressions.json)
passes 246 checks: WebGL 1/2 first with and without JIT, live themes and same-page
disc upgrade, native pickers/fonts, magic DNS/literal IPv6, and YoreNet documents.
Together with the pixel and lifecycle runs, the published image passes 349
browser checks. The candidate is not live.

## Engine lifetime cleanup

The shipped `0d638b2` wrapper leaves its Wasm runtime running after Surf closes:
the [lifecycle baseline](./cleanup-baseline.json) counted 39 live engine workers
both before and after closing the window. Its audio context also remained
running after close. Its module and worker-script URL remained reachable as
well. This is separate from the automation reload stall described above.

[The cleanup wrapper](https://github.com/codebutler/firefox-wasm/pull/6) gives
each engine a terminal disposal hook, available even while initialization is
pending. It terminates pthreads and the main-thread mailbox wait, closes
transport and media resources, removes input listeners, cancels paint callbacks
and commands, and revokes its worker-script URL. Clock and audio state belong
to each runtime. Late native prompt and picker replies cannot write into the
terminated heap. Pending filesystem-provider operations cancel on disposal;
their late replies cannot allocate, write results, or wake stopped threads.

Surf retains the starting engine so a window closed during boot can destroy
it. Closing also aborts host dialogs and releases network callbacks, including
ones whose connection has not completed. Persistent tracing is available with
`localStorage["yore.gecko.lifecycleDebug"] = "1"` before opening Surf.

This is a terminal stop, not graceful XPCOM shutdown: pending profile writes
are not guaranteed to flush. Native pthread storage is not manually freed
while worker termination may still be in progress; the complete runtime becomes
eligible for collection after its producers and external references are gone.
The imported factory and immutable bundle assets remain in the page's module
cache; disposal releases the resources owned by each engine instance.

Candidate [`8b45a0c`](./candidate-8b45a0c.json) is rejected. It terminates the
workers, but its GL cleanup assumes an array where the pthread build uses an
object table. The resulting exception interrupts URL cleanup and can trigger
the desktop error screen. Build `bb56954` fixes that error, but repeated reopen
retains the third engine's heap. A Chromium heap snapshot identifies this path:
`initialize` allocation-site feedback → object shape → Emscripten export getter
→ runtime context → shared heap. Dictionary-backed module options fix that
retention while keeping the Object methods required by the pthread loader.

Final source `7f6cd97` has a successful
[optimized build](https://github.com/codebutler/firefox-wasm/actions/runs/37452169520)
and [packaging run](https://github.com/codebutler/yore/actions/runs/37455415812).
The [published candidate](./candidate-7f6cd97.json) is
`ef5535814ba1d250d9474b0d80635b971d07774b8f15c553005086b8b3446788`
(70,516,736 bytes). It passes all
[79 lifecycle checks](./candidate-7f6cd97-lifecycle.json), including collection
of every closed instance's current shared heap. The final published-disc
[regression matrix](./candidate-7f6cd97-regressions.json) passes 246 checks:
WebGL/WebGL2 with and without JIT, live themes, same-page upgrade, native
pickers/fonts, IPv6/magic DNS, YoreNet documents, and external HTTPS.

Earlier untraced YoreNet runs timed out during navigation: twice with the
candidate and once with the shipped engine on the updated host. Three
shipped-engine/unchanged-main controls and a cleanup-engine/unchanged-main
control passed, as did traced and final untraced replays on the updated host.
The cause remains unisolated. The record preserves those failures and controls;
the passing replay does not establish that the intermittent navigation issue
is fixed. The live channel is unchanged.

The repeatable probe uses a packaged engine and real window teardown:

```sh
node scripts/e2e/surf-gecko-lifecycle-probe.mjs \
  http://127.0.0.1:8845 /tmp/candidate.json /tmp/gecko-lifecycle
```

The YoreNet probe accepts `GECKO_PROBE_CHROME_TRACE=1` to enable the existing
host transport/navigation log. Use `GECKO_PROBE_CHROME_TRACE=buffer` to capture
transport events in `transport.json` without printing every location poll.
On failure it captures the guest document,
engine/queue state, console, and screenshot before closing the browser.

For a locally built disc, set `GECKO_PROBE_ISO_URL` to its served URL; the
installer still verifies the supplied pointer's hash and size.

It covers repeated reopen, closing one of two windows with active audio,
closing during Wasm fetch, pending connection/prompt/file-picker cancellation,
a filesystem provider that never replies, failed startup, and recovery.
It counts workers by their engine-specific script URL and uses a
weak reference plus Chromium's exposed test GC to check shared-heap collection.
Pass `baseline` as a final argument to record the shipped leak without
asserting cleanup. Reports and screenshots stay in the chosen output directory.
Set `GECKO_PROBE_KEEP_BROWSER=1` to preserve a failing session for diagnostics;
the report records its session name. The pinned agent-browser has no heap
snapshot command (`heap` returns `Unknown command: heap`), so the retention
diagnosis used a local CDP HeapProfiler snapshot of its isolated session.
Navigation, interaction, screenshots, and state checks still use agent-browser.

## Native input picker refresh

The [wrapper changes](https://github.com/codebutler/firefox-wasm/pull/3) are merged.
Their first native candidate compiled, but runtime verification rejected it:
the date actor moved to a `moz-src:///` URL, the response used an `nsIVariant`
getter unavailable to JavaScript, and bitmap Noto Color Emoji crashed WebRender.
[Runtime corrections](https://github.com/codebutler/firefox-wasm/pull/4) use the
correct actor URL, a scriptable response string, and Noto COLRv1 vector emoji.
They also select Gecko's native color-picker component and register the app
shell in windowless mode so the startup service and upload-history lookup work.
The [replacement build](https://github.com/codebutler/firefox-wasm/actions/runs/37375596679)
and [immutable packaging](https://github.com/codebutler/yore/actions/runs/37378675982)
succeeded. The unmodified optimized image passed the runtime checks above and
is now live; the runtime-correction PR is merged.

The follow-up adds an `onPicker(request, { signal })` embedding callback.
Privileged components implement `nsIFilePicker` and `nsIColorPicker`; date/time
inputs use Mozilla's date editor actor and a host calendar dialog. Gecko keeps
activation checks, value validation, `FileList`, form submission, and trusted
`input`/`change`/`cancel` events. The host returns selections through those native
interfaces rather than replacing elements or synthesizing content events.

The Yore dialogs inherit the owning window's accent and light/dark environment.
Dates support `date`, `time`, and `datetime-local`, including minimum, maximum,
step, clearing, and cancellation. The same calendar now backs `promptDate`.
File selection supports single and multiple files, including empty/binary
files, MIME types, timestamps, and HTML `accept` hints. Only selected file bytes
and base names cross into Gecko; Yore filesystem paths stay in the host.
Directory inputs use the owning window's folder dialog, then require a separate
upload confirmation. Nested file names, empty/binary contents, and Unicode paths
retain browser `webkitRelativePath` and multipart form behavior. Selecting an
empty folder or encountering an unreadable entry shows a picker error and leaves
the input unchanged. Native save-picker mode is not implemented.

The [folder candidate](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-6326689)
uses wrapper commit `63266891a3366079ad4ba76b2151665d63ccad99` from
[build 38687311744](https://github.com/codebutler/firefox-wasm/actions/runs/38687311744).
The [immutable packaging run](https://github.com/codebutler/yore/actions/runs/38689113247)
published its exact ISO at 74,514,432 bytes with SHA-256
`27cbb1aac50cd387ce22ebf7e04b9331e36f34956c3b266670a8af7ed5f17861`.
The pinned agent-browser [published-image report](candidate-27cbb1a-directory.json)
passes 16/16 checks, including exact multipart bytes over the virtual network,
native trusted events, prior single/multiple selection, cancellation,
navigation, and window close. The [live baseline](candidate-27cbb1a-live-baseline.json)
shows the folder picker missing before this change. Screenshots record the
[confirmation](candidate-27cbb1a-folder-confirmation.png),
[dark purple picker](candidate-27cbb1a-folder-dark-purple.png), and
[light blue picker](candidate-27cbb1a-folder-light-blue.png).

Navigation and engine destruction abort outstanding requests. Blob reading and
upload reply serialization run asynchronously, with JSON/UTF-8 encoding in a
worker. The folder image above buffers complete files; the follow-up below
streams them.

### Bounded picker upload candidate

The [streaming wrapper build](https://github.com/codebutler/firefox-wasm/actions/runs/38692213324)
uses commit `f68ec26c5974d1043f3e1e8aad54382dfd6817d1`, preserved by
[fork PR #12](https://github.com/codebutler/firefox-wasm/pull/12). The
[immutable packaging run](https://github.com/codebutler/yore/actions/runs/38694546713)
published its [candidate pointer](candidate-a00c548.json) and 74,514,432-byte
ISO with SHA-256 `a00c548b030ec62748ef7e1480339859e9f7654c85583056c16e0c9a1183fb21`.
The downloaded Linux artifact and public pointer passed provenance and integrity
checks. This candidate is not the live channel image.

The host now holds selected Blobs or mounted-file range readers. Gecko requests
one 64 KiB chunk at a time; a picker worker encodes it, and Gecko writes it to
private OPFS staging before asking for the next chunk. A mounted 9P file uses a
range reader rather than an eager whole-file read. Errors, navigation, and owner
disposal close the picker session and its sources. Native file and form behavior
remains Gecko-owned.

The pinned agent-browser [published-image stream report](candidate-a00c548-stream.json) passes
14/14 checks. Deterministic 8 MiB and 32 MiB files retained exact streamed
checksums; their 128 and 512 serial requests both peaked at 87,395 encoded
reply bytes, with one request in flight. In this run, the Wasm heap grew
207,618,048 bytes during the 8 MiB selection and 103,809,024 during the 32 MiB
selection, with no payload-proportional increase across these cases. This measures
the Wasm heap and bridge messages, not the whole browser process.
An injected third-chunk failure preserved the previous `FileList`; closing Surf
during a delayed 8 MiB upload stopped after seven of 128 chunks. The exact image
also passed [16 directory and prior picker checks](candidate-a00c548-directory.json),
including consent, multipart byte/path verification, cancellation, navigation,
close, and owning-window themes. Screenshots show the
[folder confirmation](candidate-a00c548-folder-confirmation.png),
[dark purple](candidate-a00c548-folder-dark-purple.png), and
[light blue](candidate-a00c548-folder-light-blue.png) picker.

The wrapper's `gecko.js/fonts.json` pins offline Noto fonts and their OFL licenses
by source revision and SHA-256. Full CJK complements the Japanese
subsets; other faces add Arabic, Hebrew, Indic and Southeast Asian scripts,
Armenian, Georgian, Ethiopic, math, symbols, and vector color emoji. Missing or corrupted font
downloads fail the build. No font is downloaded by a guest webpage at runtime.

`scripts/e2e/surf-gecko-inputs-probe.mjs` captures the shipped baseline and checks
native picker behavior, selected file bytes, live theme changes, navigation
cancellation, and actual fallback font faces. The wrapper also tests its picker
callbacks, cancellation races, and off-thread reply encoding independently.

## Source identities

| Component                                   | Revision                                                           |
| ------------------------------------------- | ------------------------------------------------------------------ |
| Shipped wrapper (disc 8)                    | `codebutler/firefox-wasm@5f949152e3f5d27b1ec4812ed9abbb8dd7cdd1b9` |
| Community wrapper integrated into candidate | `thirdlf03/firefox-wasm@2b1a2667098c6b70247a0da9cfd5c769bc42c989`  |
| Historical first engine build wrapper       | `codebutler/firefox-wasm@825e8421529209e1f3d25780fba7c4b5e0f459c5` |
| First compiled candidate wrapper            | `codebutler/firefox-wasm@fa616f352e2dc8066186c6df17f22f257ecafe2b` |
| Verified dropdown candidate wrapper                  | `codebutler/firefox-wasm@453416e089de1448d00d159917689d0f4c47084f` |
| Previous dropdown candidate engine         | `HeyPuter/firefox@2e1e835a5da5907e5ceef19aade58a7493f1e34d`        |
| Verified Puter/theme wrapper | `codebutler/firefox-wasm@19cd3225dc31a3b12178ab05ddfb39b477d24d1a` |
| Puter/theme candidate engine | `HeyPuter/firefox@f08e4aa189eb02015568aea1085dab77a187c330` |
| Port's Mozilla merge base                   | `74aa8fda9fcb80ec2e5ee699774f2ae216154ba4`                         |
| Mozilla Firefox 157.0 release               | `mozilla-firefox/firefox@fdd757a2e09c9471cddf383e64e631e4ce178499` |

The former MercuryWorkshop repositories redirect to HeyPuter. The community
continuation adds JIT, recursion, stability and build improvements, but still
pins the same Gecko source revision. Updating the wrapper alone does not
update Mozilla. The candidate retains Surf's custom TCP transport, popup,
context menu and new-window hooks; community patches redirecting all new
windows into the current docshell were excluded.

## Tracking Puter upstream

The update target is **HeyPuter**, the continuation of the MercuryWorkshop
port. Direct Mozilla rebases are outside the current plan. Track both
[`HeyPuter/firefox-wasm`](https://github.com/HeyPuter/firefox-wasm) and
[`HeyPuter/firefox`](https://github.com/HeyPuter/firefox), including newer
engine commits before the wrapper adopts them.

The October 5 upstream check found:

| Source | Current upstream revision | Downstream action |
| --- | --- | --- |
| Puter wrapper `master` | `bc69aaa5e2c5388bcf93a43b975b490bb940f4c0` | Already an ancestor of the merged refresh; no wrapper merge needed |
| Puter engine `main` | `f08e4aa189eb02015568aea1085dab77a187c330` | Four commits beyond the verified `2e1e835` pin; rebuild and validate |

Puter's wrapper still pins `2e1e835`, so updating to engine `main` goes beyond
its currently selected wrapper/engine combination. The newer engine adds a
conditional single-thread scheduler and JIT GC/recursion fixes. Surf keeps
its existing pthread configuration. The patch replay preserves Puter's GC
fixes together with the community shared-function JIT, host-calibrated stack
limits, and suspend-to-interpreter behavior. WebGL source patches apply
unchanged. See the downstream source repository's `patches/README.md` for the
conflict resolutions.

The refresh is merged in
[pc #1398](https://github.com/codebutler/yore/pull/1398) and
[firefox-wasm #1](https://github.com/codebutler/firefox-wasm/pull/1).
The previous dropdown artifact remains the before/upgrade reference for the
Puter and theme candidate below.

The expanded probe passes **36/36** checks on the previous optimized candidate
with JIT [enabled](puter-sync-baseline-webgl-first.json) and
[disabled](puter-sync-baseline-webgl-first-nojit.json). This adds 20,000-level
recursion, 72,000 allocated objects, six same-source functions, and 144 type
changes to the existing interaction checks. These are baseline results, not
verification of the new engine.

[The Puter engine update](https://github.com/codebutler/firefox-wasm/pull/2)
completed engine compilation in [the full build](https://github.com/codebutler/firefox-wasm/actions/runs/37315308856)
before that run was superseded. The successful
[optimized theme-aware wrapper build](https://github.com/codebutler/firefox-wasm/actions/runs/37324148222)
at `19cd3225dc31a3b12178ab05ddfb39b477d24d1a` reused that verified engine cache.

## YoreUI form defaults

Surf supplies Gecko with default control styles from the shared
`sdk/platform/theme-palette.ts` palette. The selected accent determines borders,
focus rings, checked states, range/progress fills, tinted surfaces, and native
selection colors. Accent changes and the host's light/dark preference update
existing pages and open dropdowns. Each engine owns and disposes its theme
subscriptions.

The downstream wrapper's `setTheme()` registers content styles at the
user-agent cascade origin and styles the privileged select document separately.
Page-authored CSS retains precedence. Native controls remain native DOM
elements, preserving values, selection, validation, form submission, keyboard
input, and accessibility. The local VT323 font is passed as a data URL, so the
guest does not fetch a font through its network connection. Older discs without
the theme API keep working with their existing defaults.

The form fixture and `GECKO_PROBE_THEME=1` checks cover default and authored
controls, iframe/shadow content, live light-blue → light-green → dark-purple
changes, focus/value/selection preservation, an open dropdown changing accent,
native listbox selection colors, checkbox input, and form submission. Use
`GECKO_PROBE_THEME=baseline` to capture the old appearance without requiring the
new API. The checks also inspect the real popup document: default options use
VT323, while an authored serif font and pink option background survive.

The dropdown arrow belongs on `select::picker-icon`: putting it on the select
background makes Mozilla disable its author-option styling path. The popup
font selector must also outrank Mozilla's native `#ContentSelectDropdown >
menupopup` system-font reset while remaining below inline author styles.

This changes control appearance and preserves existing behavior. It does not
add the browser UI bridges for date, file, or color pickers; the date editor is
blank in both the reference and candidate builds.

## Puter and theme candidate verification

[Optimized build 37324148222](https://github.com/codebutler/firefox-wasm/actions/runs/37324148222)
and [packaging run 37327711100](https://github.com/codebutler/yore/actions/runs/37327711100)
succeeded. The [candidate release](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-19cd322)
and [pointer](candidate-19cd322.json) identify wrapper
`19cd3225dc31a3b12178ab05ddfb39b477d24d1a` and Puter engine
`f08e4aa189eb02015568aea1085dab77a187c330`. The published ISO is
48,300,032 bytes, SHA256
`0cea93bc6d024b6bb5e732dd2b16cd55fa579567a38d72cf426822cff086e02b`.
It was downloaded and independently hash-verified before testing.

All **222/222** assertions pass at pc
`f326789b7d541c6d9eb34538cb2a5d997d3627b2`, with GL and chrome tracing disabled.

| Case | Assertions passed | Report |
| --- | ---: | --- |
| webgl-first | 57/57 | [Report](candidate-19cd322-webgl-first.json) |
| webgl2-first | 55/55 | [Report](candidate-19cd322-webgl2-first.json) |
| webgl-first-nojit | 55/55 | [Report](candidate-19cd322-webgl-first-nojit.json) |
| webgl2-first-nojit | 55/55 | [Report](candidate-19cd322-webgl2-first-nojit.json) |

The first case upgrades the previous optimized dropdown candidate in the same
page. Each case exercises WebGL readback and displayed colors, native dropdown
interaction, deep recursion and allocation/type changes, navigation, history,
dialogs, child windows, and the theme checks above. Allocation churn does not
establish that a compacting GC ran.

[HTTPS and animation checks](candidate-19cd322-network.json) use the same
published ISO at pc `31ccb23bc73d376c4e2a348ebcbef783204a2d52`, before the final
popup-font selector and assertion change. Example.com and the official WebGL
1/2 demonstrations render through the normal relay. Successive frames differ
at 1,448/1,420 and 7,567/7,531 pixels respectively within the 21,000-pixel demo
canvas regions. Before/after controls, popup fonts and author styling, WebGL
colors, and animated demo screenshots were visually reviewed. Screenshot
links are attached to [pc #1401](https://github.com/codebutler/yore/pull/1401).

This candidate is verified for review. The live disc-8 channel has not been
promoted. Existing missing non-Latin glyphs and date/picker UI limitations
remain outside this update.

## Updating the port again

1. Compare Puter's wrapper and engine tips with the downstream source pins.
   Merge applicable wrapper changes into `codebutler/firefox-wasm`, preserving
   Surf's transport and embedding callbacks. Review new-window policy
   explicitly: Surf owns those windows.
2. When changing `FIREFOX_REF`, replay the maintained patch series against
   the selected Puter engine commit. Review overlaps with community patches
   and verify that the complete series reverses to the pristine new pin.
   A clean source merge alone does not establish runtime compatibility.
3. Build a candidate on Linux with full source provenance. Engine cache hits
   must restore the verified patch series into the fresh source checkout:
   cached headers contain symlinks to that source. An embedder-only change can
   reuse the engine; an engine pin or patch change needs a new engine build.
4. Package and test the exact ISO in Surf in both WebGL creation orders, with
   JIT enabled and disabled. Compare displayed pixels as well as readback,
   and exercise input, history, resizing, host chrome, and the TCP transport.
   Include deep recursion and shared-function allocation/type-change checks
   when updating the JIT. Allocation churn does not prove compacting GC ran.
5. Promote that same verified ISO through the serialized channel workflow.
   Keep its previous pointer as the rollback target.

## Baseline evidence

The live channel at investigation time was disc 8, 38,666,240 bytes, SHA256
`795a6c3614dadbe658291972b2445ea4a79ce768554e570aa8732830127c2ad3`.
Tests ran inside Surf with the installed disc and its real VFS/network bridge,
using the repository-pinned agent-browser CLI. The detailed WebGL-1-first
result is saved in [disc-8-baseline.json](disc-8-baseline.json), and the
opposite order in [disc-8-webgl2-first.json](disc-8-webgl2-first.json).

- WebGL 1 first: the triangle reads back `[255,64,0,255]`, but its displayed
  screenshot pixel is `[0,64,255,255]`; WebGL 2 context creation returns null.
- WebGL 2 first: its triangle draws, but GL errors are reported and a later
  WebGL 1 context cannot be created. Its displayed color is also swapped.
- Keyboard events and form submission produce the expected `Surf42` value.
  Driver text insertion does not generate the guest key events; the probe
  uses individual key presses.
- Ordinary HTTPS navigation reached `https://example.com/` through the selected
  internet relay, after the test browser's normal connection prompt. The
  baseline rendered the page, with missing glyphs in some non-Latin text.
- The host Go button discarded edits on blur before submission. The pc change
  preserves the draft until navigation; this is independent of the Gecko disc.
  The successful Go and resize checks are recorded in
  [the WebGL-2-first interpreter run](disc-8-webgl2-interpreter.json).
- A 32 KB UTF-8 JSON response arrives intact through Surf's TCP transport.
  The hot-loop and recursive-call fixture returns the expected results with
  JIT enabled and disabled (29 ms and 54 ms respectively in single local runs;
  these are diagnostic observations, not a general performance benchmark).
- Dragging the window resize grip updates Gecko from 589×440 to 709×530.
  [Interpreter-mode evidence](disc-8-interpreter.json) records this check.
- Keyboard selection and wheel scrolling in both directions pass once the
  driver targets the canvas and the loading overlay has cleared. The select
  popup itself is invisible: no popup pixels reach the host canvas. This is
  covered separately from the successful selection check.
- Link navigation works, but the windowless browser has no session history
  (history length stays one), so Back only updates Surf's address bar. The
  candidate initializes Gecko session history before the first content load.
- The shipped alert does not appear as a host dialog. The candidate includes
  and registers its previously excluded prompt bridge, with corrected IDL
  signatures and main-thread delivery. Host context-menu callbacks also remain absent in
  the baseline, and `target="_blank"` does not open another Surf window.
  The candidate proxies embedding callbacks to the browser
  main thread, where their Module functions are installed.
  Prompt completion also posts a Gecko event: notifying the result atomic
  alone cannot wake `SpinEventLoopUntil` on an idle page. The runtime probe
  leaves the alert open before closing it to exercise that completion path.
  Surf's prompt adapter disables the generic dialog's default trimming, so
  browser prompts preserve whitespace. A separate real host-dialog test
  returned `  Surf prompt café 🌊  ` exactly. The first compiled candidate also
  returned `  Surf prompt answer  ` unchanged to the guest after a separate
  real-keyboard check corrected the probe's field-selection shortcut.
- Initial interpreter-only engine initialization was approximately one second on the
  local Mac. This excludes installation and first-page network/layout work;
  it is not a complete navigation performance benchmark. The latest WebGL-2-first
  run measured 0.91 seconds for initialization and 3.51 seconds until the surface
  was uncovered, including probe overhead and excluding disc installation.

The candidate scopes Emscripten GL version/extension caches to each context,
and resets WebRender's shader swizzle when binding an external texture.
Worker GL tracing also identified two missing GLES-to-WebGL adaptations:
`enable(GL_PRIMITIVE_RESTART_FIXED_INDEX)` (fixed restart is always enabled in
WebGL 2), and `GL_TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH` (computed from the
individual varying names). The source patch handles these explicitly. Texture-upload tracing identified
null pixel pack/unpack buffer binds on GLES 2, which has no PBO state; an engine
patch skips those unsupported internal state resets.
The regression check executes the actual installed Emscripten query
implementations across both creation orders and checks both adaptations. It
fails on the pristine toolchain and passes with the patch.
The [first compiled candidate report](candidate-fa616f3.json) records successful
WebGL 1/2 context creation, drawing, texture readback and error checks in both
creation orders. History, idle alert completion, context menus, and target-blank
windows also pass. Its ISO is 48,365,568 bytes, SHA256
`d79321e26ebeb35ac3da5e1814b5b0893566b3ac2d65a276127a5469884056f1`.
The [WebGL-1-first interpreter run](candidate-fa616f3-webgl-first-nojit.json)
and [WebGL-2-first interpreter run](candidate-fa616f3-webgl2-first-nojit.json)
also pass the prompt whitespace check with the corrected keyboard driver.
[HTTPS and animation checks](candidate-fa616f3-network.json) loaded the official
Khronos WebGL 1/2 demonstrations through Surf's normal internet relay. Both
canvases visibly animate: two frames differed at 1,447 and 5,583 pixels within
their respective 140×150 canvas regions. `https://example.com/` also renders;
some non-Latin glyphs remain missing, as on the baseline. These historical checks used
the unmodified first candidate. The final repeated checks are below. This
first candidate was rejected for promotion:

- Displayed red/blue channels remain swapped. Tracing shows correct BGRA
  texture uploads, but WebRender's final `composite` shader bypasses the port's
  shader swizzle. A diagnostic shader correction produces the expected orange
  pixels; patch 0013 applies that correction to the engine source. The final
  acceptance runs below use the compiled patch with tracing disabled.
- Replacing disc 8 in the same page aborts because the wrapper reuses the old
  global JavaScript factory with the new Wasm binary. The corrected wrapper
  scopes each factory to its bundle and tests concurrent version loads.
- Native select dropdown pixels remain absent. Surf incorrectly treated the
  wrapper's decoded popup array as a binary buffer; its callback now has the
  correct type. Further tracing shows the native HTML select still emits no
  popup array, so that correction alone does not resolve the dropdown.
  The pinned `HTMLSelectElement` emits `mozshowdropdown`; Firefox's
  `SelectChild.sys.mjs` and `SelectParent.sys.mjs` provide the browser UI bridge.
  The minimal windowless embedding does not install that bridge. This is a
  pre-existing limitation. The native-select work below resolves it in this refresh.

## Native HTML select support

The windowless embedder now registers a small parent actor around Mozilla's
existing `SelectParent.sys.mjs` and uses the unchanged `SelectChild.sys.mjs`.
A packaged privileged chrome document hosts the native XUL menu. This retains
Gecko's option styling, disabled options/groups, keyboard behavior, mutation
updates, and ordered `input`/`change` events.

Three windowless assumptions needed explicit integration. Content browsing
contexts start inactive, which makes `canOpenModalPicker` reject the menu.
They also lack the in-process browser message manager to which Gecko normally
forwards select events. The bridge activates the content context and forwards
trusted select events only for unembedded content contexts. Finally, the popup
host waits for its chrome document's full load, when the native frame exists.
Actor destruction closes only its own menu, and queued messages cannot reopen
a menu after navigation destroys the actor.

Painting flushes the popup's own document and re-queries native frames after
layout. Pointer and wheel input target that popup's widget. A standalone
`PuppetWidget` reports a zero screen offset, so input translation uses the
positioned popup frame bounds instead. Surf captures the popup pointer so the
desktop cannot steal its release, and constrains the displayed surface to the
host viewport while mapping input back to the engine's coordinates. The scale
uses the requested content viewport, not the shared canvas backing dimensions:
native popup painting briefly changes those to the menu size, which otherwise
moves the menu between pointer-down and pointer-up.

The probe covers visible menu pixels, pointer selection and event order,
keyboard commit, Escape/outside cancellation, disabled options and groups,
live option mutation, long-list scrolling without page scrolling, viewport
bounds, the final option, and removal while open. Four source-level actor tests
also cover ordered messages, trusted windowless event delivery, destruction
while loading, and ownership when a newer actor opens a menu.

## Final dropdown candidate verification

[Optimized build 37308272142](https://github.com/codebutler/firefox-wasm/actions/runs/37308272142)
succeeded at wrapper `453416e089de1448d00d159917689d0f4c47084f`.
[Packaging run 37311142054](https://github.com/codebutler/yore/actions/runs/37311142054)
verified and published the immutable candidate. The
[candidate pointer](candidate-453416e.json) records its provenance. The ISO is
48,300,032 bytes, SHA256 `3f25a5aa22b65b0564096299cf6696377548b616f4d71c76e83cd5d66eac988d`.

All four cases installed the exact published image with pc
`caeb7661dcadb9043608f282ea85b696f34bbc3c`, with GL and chrome tracing disabled.
The image was also downloaded and hash-verified separately. All **138/138**
assertions pass; the former missing-dropdown failures are resolved.

| Case | Assertions passed | Report |
| --- | ---: | --- |
| webgl-first | 36/36 | [Report](candidate-453416e-webgl-first.json) |
| webgl2-first | 34/34 | [Report](candidate-453416e-webgl2-first.json) |
| webgl-first-nojit | 34/34 | [Report](candidate-453416e-webgl-first-nojit.json) |
| webgl2-first-nojit | 34/34 | [Report](candidate-453416e-webgl2-first-nojit.json) |

The first case boots disc 8, replaces it through the real installer, and starts
the new engine in the same page. Both WebGL versions draw, read back and display
correct colors in both creation orders and JIT modes, including textures and
WebGL 2 instancing without guest GL errors. Native select checks cover pointer
selection and event order, keyboard commit, Escape/outside cancellation,
disabled options/groups, live mutations, long-list scrolling without page
scrolling, viewport bounds, the final option, and removal while open.
HTTP, resize, forms, navigation, repeated history traversal, idle alerts,
prompt whitespace, context menus and child windows also pass.

[HTTPS and animation checks](candidate-453416e-network.json) use the same
published image through Surf's normal relay. The example.com page and official
WebGL 1/2 demonstrations render; successive screenshots show both demo canvases
animating. Screenshots were visually inspected and attached to the PR with the
built-in `gh pr edit --attach` feature.

After merging newer window lifecycle and file-handling changes from `main`,
the disc-8 upgrade and full WebGL-first integration case passed again: **36/36**
at pc `30541519cb8944f60311a60d643cbb8efc3f56b7`.
[Post-merge report](candidate-453416e-merged.json). The only merge conflict was
the test command; both branches' additional regression suites were retained.

An additional clean diagnostic build of the same source also verified pointer
selection inside an iframe. Source actor tests cover destruction while the
chrome document is loading and preserving a newer actor's popup.

## WebGL candidate verification before the select bridge

[Build 37270807246](https://github.com/codebutler/firefox-wasm/actions/runs/37270807246)
succeeded at wrapper `3c5a1acad2bc6111aed40a86235621506351d716`, including
compiled patch 0013. The [candidate pointer](candidate-3c5a1ac.json) records
all source, patch, toolchain, and binary identities. Its ISO is 48,365,568
bytes, SHA256 `b6a82a83c68bacd300d408fd14f2a2321297490a5a597cc881f5a3953fb7e0e1`.

Those checks ran with pc commit
`06a50a8727c4c53fdbe5ff21b3a9cba39f4831a6`, with GL and chrome tracing disabled.
The installer fetched the exact hash-verified ISO from the published candidate
endpoint. These checks used the published artifact itself.

The earlier local ISO had SHA256
`061faf58698be676a14f1ca634509f430672fe67a423ac33ce5f563eeda23228`. Its engine
files and provenance are identical; Linux packaging changed 48 Rock Ridge
ownership bytes (local UID/GID 501/20, runner 1001/1001). The full runtime
matrix and network checks were repeated against the published image. Always
validate the published ISO and promote its existing bytes, rather than
assuming a local repack will have the same hash.

| Case                                                 | Assertions passed | Report                                              |
| ---------------------------------------------------- | ----------------: | --------------------------------------------------- |
| WebGL 1 first, JIT enabled, including disc-8 upgrade |             26/27 | [Report](candidate-3c5a1ac-webgl-first.json)        |
| WebGL 2 first, JIT enabled                           |             24/25 | [Report](candidate-3c5a1ac-webgl2-first.json)       |
| WebGL 1 first, interpreter                           |             24/25 | [Report](candidate-3c5a1ac-webgl-first-nojit.json)  |
| WebGL 2 first, interpreter                           |             24/25 | [Report](candidate-3c5a1ac-webgl2-first-nojit.json) |

These historical runs recorded the same native HTML select popup gap once
per case. Each probe exited nonzero: 98/102 assertions passed. The subsequent
select bridge is verified in the final dropdown candidate section above.

Both WebGL versions pass context creation, shader/draw/readback, texture
framebuffers, and displayed orange pixel checks, in both orders and both JIT
modes. WebGL 2 instanced drawing also passes, with no guest GL errors. The
same-page disc upgrade uses the actual installer and proves that a fresh
engine factory runs the replacement bytes while the old module cache remains.

The same runs pass HTTP UTF-8 response delivery, JavaScript loops/recursion,
resize, keyboard/form submission, wheel scrolling, Go, links, three repeated
Back/Forward cycles, idle alert completion, prompt whitespace, context menus,
and target-blank child loading without replacing its parent. Screenshots were
captured and inspected locally; full desktop accessibility dumps are omitted
from committed reports.

[HTTPS and animation evidence](candidate-3c5a1ac-network.json) uses the same
final bytes with JIT enabled and tracing disabled. Normal Surf navigation
through the Mercury demo relay loads `https://example.com/`, and the official
WebGL 1 and WebGL 2 demonstrations both animate. Three frames per demo were
captured one second apart. Successive frames differ at 1,451/1,432 and
7,216/7,594 pixels respectively, measured only inside each 140×150 canvas.
Some non-Latin glyphs remain missing on example.com, as on disc 8.

Two host-side regressions were measured and fixed during verification:

- An asynchronous location poll started before Back could finish after the
  native location callback, append the old URL, and clear Forward history.
  Polls now capture a navigation revision and discard stale results. Three
  unit regressions cover delayed samples, returning to the same URL, and
  starting a new load; three real Back/Forward cycles pass in every final case.
- An initial candidate run stalled loading a child window. Transport tracing
  and a direct connection outside Gecko showed a local TCP timeout. A real
  stack reproduction failed its fourth connection after abandoning three
  responses. The host adapter half-closed writes and canceled a readable
  stream with no TCP cancellation hook. It now calls the underlying full-close
  operation when available. Twelve canceled responses then passed; a real-stack
  regression covers eight, and all four final child-window cases pass.

Persistent navigation and transport tracing remains available through
`localStorage["yore.gecko.chromeDebug"]="1"`, or
`GECKO_PROBE_CHROME_TRACE=1` when running the probe.

Run a reproducible graphics/input probe against an exact pointer:

```sh
python3 dev-server.py 8845
node scripts/e2e/surf-gecko-probe.mjs \
  http://127.0.0.1:8845 /tmp/candidate.json /tmp/gecko-results webgl-first
```

Repeat with `webgl2-first`, `webgl-first-nojit`, and `webgl2-first-nojit`.
`GECKO_PROBE_ISO_URL` can serve the same bytes from a local URL; installation
still verifies the pointer's size and hash. Reports and screenshots go to the
requested output directory. The pinned agent-browser 0.36 wheel CLI emits
events at `(0,0)` even after moving the mouse; the harness uses that same
driver's documented stream input to supply coordinates and confirms that the
canvas received the event. A failing report exits nonzero, including when
collecting a baseline. The probe's temporary channel routing and engine hooks
exist only in the test page. It also covers navigation, resizing, scrolling,
dialogs, context menus, popup pixels, target-blank windows, and local HTTP
traffic. Before promotion, the candidate must pass the graphics, update and
interaction regression checks plus a separate ordinary HTTPS check. Report
pre-existing limitations explicitly; an absent select dropdown remains a
failed probe assertion, not a claimed pass.
Set `GECKO_PROBE_UPGRADE_FROM` to the previous pointer file and
`GECKO_PROBE_UPGRADE_ISO_URL` to its optional local ISO URL to boot that disc,
close Surf, replace the installed disc, and test the new engine in the same
page. This deliberately retains the old module cache.

## Historical Mozilla 157 merge trial

[firefox-157-merge.json](firefox-157-merge.json) records the three-way merge of
each of the port's 233 changed files against the exact Mozilla release above.
The trial retrieved the merge-base, port and release contents and ran
`git merge-file` for each modified file. New files were checked for add/add
collisions. This is a source merge assessment, not a successful Gecko build.

| Result                              | Files |
| ----------------------------------- | ----: |
| Modified files merged cleanly       |   162 |
| Port-added files without collisions |    35 |
| Modified files with conflicts       |    30 |
| Patched paths missing in release    |     6 |

Conflicts include SpiderMonkey's portable baseline interpreter and JIT
interfaces, WebRender bridge and renderer code, font handling, NSPR networking,
widget behavior, and vendored Rust checksums. Missing paths include
`brush_image.glsl`, two ANGLE files, and the old pixman build file. Their port
changes must be mapped to Mozilla's replacements; dropping them would silently
remove rendering/build adaptations. The newer community JIT patches must then
be ported on top and compiled against the changed SpiderMonkey interfaces.

This trial is retained as historical research, not the active update plan.
A future direct Mozilla rebase would need to resolve these changes by
subsystem, regenerate affected vendor checksums, then perform a Linux build
and the Surf runtime matrix. The trial did not reach configure or compilation.

## Candidate build and promotion

Compile Gecko in `codebutler/firefox-wasm` using its Linux build workflow.
The small pc runners only package artifacts; they are not sized to compile
Gecko. The source changes are in
[downstream PR #1](https://github.com/codebutler/firefox-wasm/pull/1).
The verified artifact is available in the
[candidate prerelease](https://github.com/codebutler/firefox-wasm/releases/tag/surf-gecko-candidate-453416e).
It is the exact archive from successful
[build 37308272142](https://github.com/codebutler/firefox-wasm/actions/runs/37308272142),
SHA256 `ad50c55426f2793abf7963cc24d45c39539bc5f86fe730180b81581d293bf670`.
The non-versioned candidate tag does not trigger a rolling release.
[Packaging run 37311142054](https://github.com/codebutler/yore/actions/runs/37311142054)
verified and published the immutable disc. Its
[published pointer](https://pc-previews.eric-c6b.workers.dev/packages/gecko/candidates/3f25a5aa22b65b0564096299cf6696377548b616f4d71c76e83cd5d66eac988d.json)
can be passed to the promotion workflow after review. The public ISO was
downloaded and verified locally, then installed for the final runtime matrix.

The wrapper emits `gecko-provenance.json` containing exact wrapper/engine
commits, patch hashes, toolchain versions, build identity and binary hashes.
After a candidate artifact passes verification, attach that exact archive to a
candidate release in the downstream fork. `Package Gecko candidate disc`
takes that tag and full wrapper commit, verifies provenance and every packaged
binary, and uploads a content-addressed ISO plus `candidates/<sha256>.json`.
It downloads the uploaded image and verifies the complete content again.

Run `Promote Gecko disc` only after validating that exact disc in Surf. Supply
the candidate hash, the expected current image hash, and the validation report
URL. The serialized promotion job verifies both images, archives the old
pointer under `history/<old-sha256>.json`, and replaces `latest.json`. A stale
expected-current hash stops the promotion. Rollback uses the same workflow
with `action=rollback` and the previous image hash; historical numeric disc
versions remain supported. All Gecko channel writers must share this workflow
and concurrency group.

Ten local release tests pass, including stale-channel rejection, rollback
identity, and real raw/compressed ISO builds retaining verified files and provenance.
The current wrapper inlines decompression metadata in its JavaScript bundle;
the packager preserves a separate metadata file when present but does not
require one.
These tests do not substitute for candidate runtime validation.

The pc integration is in [PR #1398](https://github.com/codebutler/yore/pull/1398).
After merging main, lint, formatting, and typecheck pass. The configured
CI command, `bun run test`, passes 6,506 tests with 30 skips across 738 files.
Plain `bun test` shares module mocks and global state across files
and exposed unrelated test contamination; the isolated run covers those same
tests successfully.

The initial refresh left the live channel unchanged. The release follow-up
promoted the Puter/theme candidate described under **Live channel** above.
The active update target is Puter upstream. The historical verified candidate
still runs Mozilla 153.0a1; following Puter does not imply a newer Mozilla release.
