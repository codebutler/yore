# Gecko refresh and Mozilla rebase

This work updates the community Firefox-in-Wasm port used by Surf. The
`codebutler/firefox-wasm` repository is a downstream embedding fork; it did
not originate the Wasm port.

## Source identities

| Component | Revision |
| --- | --- |
| Shipped wrapper (disc 8) | `codebutler/firefox-wasm@5f949152e3f5d27b1ec4812ed9abbb8dd7cdd1b9` |
| Community wrapper integrated into candidate | `thirdlf03/firefox-wasm@2b1a2667098c6b70247a0da9cfd5c769bc42c989` |
| Wrapper used to compile the cached engine | `codebutler/firefox-wasm@825e8421529209e1f3d25780fba7c4b5e0f459c5` |
| First compiled candidate wrapper | `codebutler/firefox-wasm@fa616f352e2dc8066186c6df17f22f257ecafe2b` |
| Corrected candidate wrapper (build pending) | `codebutler/firefox-wasm@3c5a1acad2bc6111aed40a86235621506351d716` |
| Pinned Gecko port | `HeyPuter/firefox@2e1e835a5da5907e5ceef19aade58a7493f1e34d` |
| Port's Mozilla merge base | `74aa8fda9fcb80ec2e5ee699774f2ae216154ba4` |
| Mozilla Firefox 157.0 release | `mozilla-firefox/firefox@fdd757a2e09c9471cddf383e64e631e4ce178499` |

The former MercuryWorkshop repositories redirect to HeyPuter. The community
continuation adds JIT, recursion, stability and build improvements, but still
pins the same Gecko source revision. Updating the wrapper alone does not
update Mozilla. The candidate retains Surf's custom TCP transport, popup,
context menu and new-window hooks; community patches redirecting all new
windows into the current docshell were excluded.

## Updating the port again

There are two independently pinned sources. A community wrapper update can
change the embedder and its maintained engine patches while keeping the same
Mozilla base. A Mozilla update changes the underlying engine and needs a port
rebase as well.

1. Compare the maintained wrapper continuation with the downstream fork. Merge
   the applicable changes into `codebutler/firefox-wasm`, preserving Surf's
   transport and embedding callbacks. Review new-window policy explicitly:
   Surf owns those windows.
2. If changing `FIREFOX_REF`, first assess the port delta against the selected
   Mozilla revision, then adapt and compile the engine patch series. The
   Firefox 157 trial below is the starting point for that work.
3. Build a candidate on Linux with full source provenance. Engine cache hits
   must restore the verified patch series into the fresh source checkout:
   cached headers contain symlinks to that source. An embedder-only change can
   reuse the engine, but an engine patch change needs a new engine build.
4. Package and test the exact ISO in Surf in both WebGL creation orders, with
   JIT enabled and disabled. Compare displayed pixels as well as readback,
   and exercise input, history, resizing, host chrome, and the TCP transport.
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
some non-Latin glyphs remain missing, as on the baseline. These checks used
the unmodified first candidate and must be repeated on the corrected artifact.
It is not ready for promotion:

- Displayed red/blue channels remain swapped. Tracing shows correct BGRA
  texture uploads, but WebRender's final `composite` shader bypasses the port's
  shader swizzle. A diagnostic shader correction produces the expected orange
  pixels; patch 0013 applies that correction to the engine source. The final
  acceptance runs must use the compiled patch with tracing disabled.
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
  pre-existing limitation, tracked separately from the WebGL refresh.

The corrected candidate built successfully. Its four initial Surf runs all
pass WebGL creation, drawing, readback, and displayed-color checks. The
same-page disc upgrade also passes. One JIT run stalled while loading a child
window: transport tracing and a direct connection outside Gecko both showed
the local TCP connection timing out. A standalone real-stack reproduction
failed its fourth connection after abandoning three responses. The host socket
adapter used a write half-close and canceled a readable stream without a TCP
cancellation handler; it now uses the connection's full-close operation when
available. Twelve cancellations then passed, and the failed Surf case now
loads its child window correctly. The complete final matrix and ordinary HTTPS
checks still need to be repeated with that host-side correction.

A local diagnostic bundle combines the corrected factory loader with the first
candidate's engine. It successfully replaces disc 8 and starts the new engine
in the same page; it is not a release artifact and lacks the composite shader
patch. Repeated navigation exposed a separate Surf race: a location poll
started before Back could finish after the native location callback, append
the old URL again, and clear Forward history. Polls now capture a navigation
revision and discard their results if a callback or new load advances it.
The real-browser trace shows those stale samples being discarded, and three
Back/Forward cycles pass. Three unit regressions cover delayed samples,
returning to the same URL, and starting a new load. The diagnostic run later
hit an agent-browser transport timeout during the new-window check; it is
not a complete acceptance run. Persistent navigation tracing is available
with `localStorage["yore.gecko.chromeDebug"]="1"`, or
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

## Mozilla 157 merge trial

[firefox-157-merge.json](firefox-157-merge.json) records the three-way merge of
each of the port's 233 changed files against the exact Mozilla release above.
The trial retrieved the merge-base, port and release contents and ran
`git merge-file` for each modified file. New files were checked for add/add
collisions. This is a source merge assessment, not a successful Gecko build.

| Result | Files |
| --- | ---: |
| Modified files merged cleanly | 162 |
| Port-added files without collisions | 35 |
| Modified files with conflicts | 30 |
| Patched paths missing in release | 6 |

Conflicts include SpiderMonkey's portable baseline interpreter and JIT
interfaces, WebRender bridge and renderer code, font handling, NSPR networking,
widget behavior, and vendored Rust checksums. Missing paths include
`brush_image.glsl`, two ANGLE files, and the old pixman build file. Their port
changes must be mapped to Mozilla's replacements; dropping them would silently
remove rendering/build adaptations. The newer community JIT patches must then
be ported on top and compiled against the changed SpiderMonkey interfaces.

A direct pin bump is not viable. The next Mozilla phase must resolve these
changes by subsystem, regenerate affected vendor checksums, then perform a
Linux configure/build and the same Surf runtime matrix. The merge trial has
not reached configure or compilation.

## Candidate build and promotion

Compile Gecko in `codebutler/firefox-wasm` using its Linux build workflow.
The small pc runners only package artifacts; they are not sized to compile
Gecko. The source changes are in
[downstream draft PR #1](https://github.com/codebutler/firefox-wasm/pull/1).
The current candidate build is
[run 37270807246](https://github.com/codebutler/firefox-wasm/actions/runs/37270807246).
The patched engine compiled successfully in
[run 37260587296](https://github.com/codebutler/firefox-wasm/actions/runs/37260587296),
which saved its reusable engine cache before its obsolete wrapper stage was
superseded. [Run 37268028693](https://github.com/codebutler/firefox-wasm/actions/runs/37268028693)
then produced the first candidate successfully. Its runtime findings above
require another engine build for the composite shader correction, plus a
wrapper change for same-page upgrades.
The first attempt failed compiling the swizzle patch (a Rust value was read
after being moved); the current revision captures the flag before the move.
The second run was superseded after the texture-upload probe exposed an
additional GLES 2 pixel-buffer error; it did not fail.
A manual candidate build does not publish a rolling release or change Surf's
live channel.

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

The pc integration is in [draft PR #1398](https://github.com/codebutler/pc/pull/1398).
After rebasing onto main, lint, formatting, and typecheck pass. The configured
CI command, `bun run test`, passes 6,492 tests with 24 skips across 733 files.
Plain `bun test` shares module mocks and global state across files
and exposed unrelated test contamination; the isolated run covers those same
tests successfully.

The candidate pipeline and runtime fixes are under development. No candidate
has been promoted by this work yet.
