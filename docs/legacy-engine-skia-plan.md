# Legacy engines on Skia: web and desktop

**Issue:** #2715

Planning baseline: `e81f1e9a6`, inspected 2026-10-15. This is an implementation
plan based on source inspection, not a claim that the engines were exercised on
either Skia host. Older renderer matrices and completion plans are useful
history; the current registrations, adapters, and admission code determine the
starting point here.

The central decision is to **separate an engine session from the surfaces that
present it**. Share the session lifecycle, input routing, frame ownership, and
guest-window integration. Keep engine-specific translation in vendor adapters,
and host-specific execution and image import in platform providers. Skia should
know how to composite an engine's images, not how to boot DOOM, emulate a Mac,
interpret Wayland, or run a browser.

Implementation checkpoint (2026-10-15): `EngineSession` now owns the lifecycle
of the DOM `EngineSurface`, orders commands, settles queued commands on close,
and holds exclusive claims through asynchronous teardown. Mini vMac/Basilisk II
share coherent framebuffer copying, host-neutral polling, bundled asset
resolution, PCM output, and an Emscripten worker bootstrap for Bun. Fixed-backing
Canvases receive intrinsic Skia dimensions. Both Mac backends render in browser
Skia and in a Bun-worker/CanvasKit smoke test; Mini vMac pointer input was
exercised in the browser. Browser Skia now has a shared OffscreenCanvas frame
provider with one in-flight transferable bitmap and coalesced dirty commits;
DOSBox, ScummVM, TIC-80, framed Executor, and Wine's view/dropdown worker use
that producer. Browser Skia exercised DOSBox boot and keyboard, TIC-80, a
ScummVM game, framed Executor, rootless Executor through its compatibility
dialog, and Wine Notepad boot with pointer focus and typed guest text. Generic
Skia client-decorated frame handling, Window-owned group and owner metadata,
and retained child hit-testing through transparent full-screen surfaces were
added for the two rootless guests. Wine's separate dropdown canvas and an
owned Save As guest dialog were exercised. These are
integration checkpoints, not the M0–M8 exit criteria: ongoing input, audio,
resize, saves, secondary windows, and lifecycle have not been fully verified
for every engine. Browser Skia also booted a v86 86-DOS guest, accepted keyboard
input, and entered/exited pointer lock; Skia now forwards physical relative
motion and releases the lock with its canvas. TinyEMU booted its RISC-V Linux
guest in Skia's terminal and answered `uname -a`. QEMU's SeaBIOS display
reached Skia after its worker stopped depending on `ImageData` and
`createImageBitmap` for frame transfer; the forced QEMU/86-DOS combination had
no bootable disk, so this is frame-path evidence only. A late v86 frame after
window close exposed an unmounted Canvas blit crash; the shared Canvas now
drops late guest frames, and both v86 and QEMU display-close paths were
exercised without a desktop crash. None of these checks establish the full
Machines acceptance matrix. An isolated copy of the stale native Skia cache was
reset to the pinned source, patched with the repository's verified patch, and
rebuilt; the native FFI compiled against it. The repository's native framebuffer
screenshot harness rendered the Machines window. A native TinyEMU RISC-V Linux
guest then booted, accepted `uname -a` through SDL keyboard/text input, and
answered in its Skia terminal. That journey found a quit race: close and app
quit could each queue a final save against one worker. Toolkit app quit now
awaits guest cleanup, and Machines finalizes each VM generation only once; the
native rerun flushed the disk, destroyed the worker, released the lock, and
shut down cleanly. Mini vMac and Basilisk II subsequently reached their
System 6 and System 7 desktops in the actual native Skia desktop, then flushed
their overlays and released their workers. QEMU's Emscripten pthread loader
needed a `file:` URL object in Bun; its vendored x86_64 Linux profile then
booted and answered `uname -a` through native keyboard input. v86 now starts a
direct Bun worker, loads its classic vendor runtime with a fetch-backed asset
adapter, and renders through a worker-owned software Canvas2D provider. Its
86-DOS profile reached the date prompt in native Skia, accepted Enter, and
redrew the prompt. The provider covers v86's pixel writes and text-mode glyph
compositing; it is not a claim of complete Canvas2D support for other engines.
Native SDL relative pointer mode and motion deltas are now plumbed through the
host; an SDL-to-FFI probe preserved `(7, -3)`. Deeper graphics, audio, disk,
network, and lifecycle checks across every Machines profile remain open, as do
complete journeys for the remaining legacy engines. The shared external Skia
cache was not changed.

The next implementation slice added a native RGBA worker surface alongside the
existing native WebGL lease. Browser and native software producers now use one
acknowledged, one-in-flight frame publisher: the browser transfers an
`ImageBitmap`, and the native worker transfers a copied pixel buffer. DOSBox
boots on native Skia, mounts its live `C:` VFS, and accepts a typed `ver`
command; the production service-worker browser path still boots it. ScummVM
uses the same pixel ingress and a live native VFS mount for `/saves` instead
of emulating IndexedDB; its native launcher lists the three bundled games,
and paced desktop pointer input launched *Beneath a Steel Sky* and rendered its
title sequence. The browser launcher remains visible with IDBFS. The app now waits for
ScummVM's final flush acknowledgement during quit, and its native PCM path
drops overfull output instead of throwing into the desktop. A pinned browser
run also exposed that classic workers cannot parse `import.meta`; DOSBox,
ScummVM and TIC-80 now resolve their dynamic platform modules from their boot
base URL. TIC-80's WebGL console renders again in browser Skia after enabling
the browser worker-image ingress for WebGL canvases. An isolated native FFI
build now uses the verified local ANGLE installation. TIC-80's native worker
renders its console through the existing ANGLE surface API, accepts `help`,
and displays the response in an actual native Skia window. This exposed two
compatibility requirements: Emscripten's canvas selector must resolve before
startup so its resize reaches the GL buffer, and its guest resource `name`
properties must not overwrite native GL object handles. Native WebGL parity,
context loss, and restore pass with the same build. The native
v86 86-DOS prompt still booted and accepted Enter after the shared fetch-XHR
adapter extraction. These are engine-specific integration results, not a
completed cross-engine acceptance matrix.

The Vite development loop also needs a classic-worker exception: Vite's import
analysis injected ESM into those workers, and its default file handling parsed
DOSBox's misleadingly named `wdosbox.wasm.js` as JavaScript. The dev server now
serves the three worker entrypoints with the same TypeScript stripping as the
production service worker, retains cross-origin isolation headers for their
shared VFS memory, and serves DOSBox's classic scripts and wasm bytes raw.
DOSBox, ScummVM and TIC-80 then each reached their visible launcher/console
under both Vite and the production service-worker browser path.

Executor's framed worker now runs on the native pixel surface. Its ESM worker
resolves assets from its own module URL, uses a software canvas when Bun has no
`OffscreenCanvas`, and mounts the instance's System Folder through the existing
Mac VFS servicer when IndexedDB is unavailable. A fresh native profile booted
the classic Browser in a framed Skia window; a second run read the same live
profile. The default rootless mode also booted, painted its Mac menubar as a
separate Skia surface, and opened the `vol:` file window through paced native
pointer input. A shared frame clock keeps the rootless compositor running
without browser rAF, and synchronous PNG encoding lets its guest cursor cross
the native renderer boundary without a document. These boots do not yet cover
all bundled Mac apps, multiple concurrent instances, clipboard, MacTCP, menus,
audio, or quit/restart fault injection.

berrry-wine now starts in a native Bun worker and paints a real PuTTY
configuration window through native Skia. The worker resolves its bundled API
table from its module URL, loads the vendored classic scripts into one global
scope, and realizes each view and dropdown descriptor as a software pixel
canvas. The pure Canvas2D raster primitive lives in `sdk/std` so platform
worker hosts and app workers share one implementation. Its clipped rectangle,
translation, and difference-composite support cover the guest's window and
caret painting. Paced desktop input focused PuTTY's Host Name field and typed
`abc`; the screenshot showed the text. Native teardown completed. This is one
Wine application and one guest window, not validation of its multiwindow,
dropdown, networking, audio, save, or watchdog paths.
The production service-worker browser Skia path also launched the same PuTTY
binary after these worker changes and delivered a physical key into its Host
Name field; its About action opened an owned secondary guest dialog. The native
pointer smoke drove the focused field but did not drive a release through the
desktop-wide pointer action stream, so the native secondary-dialog path
remains unverified.
As a second native compatibility sample, mIRC 6.35 loaded its OLEAUT32
companion, painted its main/MDI/status views, and displayed its own About
evaluation dialog without a raster failure. A native pointer press also opened
mIRC's File dropdown on its separate Skia surface. The About dialog is inside
the guest's window; it does not prove separate Yore-owned top-level dialogs.

WASM-4 now has a DOM-free cartridge ABI in a worker and presents its 160×160
frame through the ordinary retained Canvas pixel path. A small compiled
cartridge rendered its green rectangle in the DOM renderer, browser Skia, and
the actual native Skia desktop. A second compiled cartridge changed its frame
after a physical `KeyX` in both Skia hosts. The worker latches short button
presses for one cartridge tick and acknowledges each frame before producing
another. Per-cartridge disks now live in the VFS, with one-time decoding of
the previous browser localStorage format. The worker now renders the vendored
four-channel APU into PCM, and private WASM globals, memory, and disk are
captured in in-session save states. Browser and native Skia each restored a
saved green frame after a physical game key changed it, then restarted the
cartridge. The old renderer-specific custom-element capability has been
retired; all three presenters use the same retained Canvas. The shipped
*2048* cartridge also booted from the catalog in browser Skia and from its
downloaded `.wasm` in the native Skia desktop. Browser pointer and keyboard
input advanced it from the opening prompt to an active board. This is one real
cartridge, not a representative catalog matrix. Native Skia also accepted a
pointer click and held game key at the cartridge's logical canvas coordinates,
and the board advanced past its opening prompt. All 143 catalog cartridge
binaries downloaded successfully. In a 30-frame ABI exercise with input,
save/restore, and restart, 142 completed without a runtime error. *Text Input*
trapped on its second update after the synthetic action press; the same two
input ticks put the original vendored WASM-4 player into its blue-screen pause,
so that trap is present upstream. The repeatable ABI exercise is
`bun scripts/wasm4-catalog-matrix.ts <cart-directory> --download` populates
missing `<catalog-slug>.wasm` files from `https://wasm4.org/carts/`; omitting
`--download` reruns the cached matrix offline. These
were ABI checks, not visual/audio comparisons in either desktop. The player
now offers cartridge-disk import and export through ordinary Files
dialogs. Import validates the 1 KiB disk limit, persists the bytes under the
same cartridge identity, and restarts the cartridge; export requests the live
worker's disk before writing a user-chosen file. Browser Skia round-tripped a
three-byte test disk and resumed *2048*. The native Skia desktop used both
Files dialogs to import the same three-byte disk and export it again with the
same bytes. The view also offers confirmed disk clearing and a 160×160 PNG
screenshot through Files. Browser Skia saved a PNG with the expected signature
and dimensions, then cleared the cartridge disk to a durable zero-byte file.
Native Skia saved the same 160×160 PNG through its Files menu. The Files actions
now share a compact menu so the window's 480px body keeps Launcher and the
state controls visible.
That screenshot check exposed a mobile Skia dialog fault: its action row passed
a calculated safe-area length to numeric padding. The dialog now uses the
safe-area padding contract, and Yoga applies the current host insets.
Standard-layout gamepad snapshots now enter through a shared
system API, with SDL3 controller events normalized by the native host. The
player polls up to four pads on its frame cadence and combines them with
keyboard input. Simulated face-button presses changed a real compiled
cartridge's frame in browser and native Skia; the isolated native FFI with
SDL gamepad events compiled. A physical controller has not yet been exercised.
The standard face-button groups and modulo-four player slots now match the
vendored player; browser non-standard mappings are ignored and native
connection slots stay stable while other controllers disconnect.
On coarse-pointer devices the retained WASM-4 view also shows a directional
pad and X/Z touch buttons; concurrent touches merge into player-one input.
A synthetic touch press on X advanced a compiled test cartridge in browser
Skia. Native touch hardware remains untested. The direct runtime still needs
a visual/audio catalog matrix, netplay, complete graphics/audio comparison,
and fault-cycle validation before WASM-4 meets the exit criteria.
Comparison against the vendored framebuffer also found different half-pixel
ties in the direct runtime's line primitive and swapped ellipse error
increments in its oval primitive. Both now match the pinned player; zero-width
rectangles also preserve its outline behavior. A deterministic comparison of
2,000 cases per primitive found zero framebuffer differences for lines, rects,
ovals, horizontal lines, and vertical lines after the corrections; 4,000
sprite-blit cases and 2,000 font/text cases also matched. The
repeatable command is `bun scripts/wasm4-framebuffer-parity.ts`. The 143-cart
ABI matrix still has zero new failures.
The APU now accumulates each voice in full JS number precision before writing
one Float32 stereo sample, as the pinned worklet does. Its previous per-voice
Float32 rounding changed mixed PCM. `bun scripts/wasm4-apu-parity.ts` compares
500 deterministic ticks against the vendored worklet and now finds an exact
stereo PCM match. This proves the selected tone sequence's synthesizer output,
not host audio device timing or every possible tone program.

DOSBox, ScummVM and TIC-80 now share one Canvas-to-worker input binding. It
translates accepted desktop points into guest-relative coordinates, sends
physical keys, tracks held input, and releases that input on blur or teardown.
ScummVM retains captured pointer release; DOSBox and TIC-80 retain
desktop-wide release for drags that leave their canvas. After this extraction,
a native DOSBox `ver` command still completed, and a native ScummVM pointer
journey launched *Beneath a Steel Sky* to its title sequence.
The native DOSBox guest subsequently created `C:\PROBE` with `md probe` on its
live VFS-backed drive. After the desktop shut down and a fresh process opened
the same profile, `stat` found the same folder ID and the guest's own `dir`
listed `PROBE <DIR>` in a Skia screenshot. A separate native run used the
guest's own `echo hi > a.txt` to create `A.TXT`; VFS read the exact bytes
`[104, 105, 13, 10]`. After a fresh desktop process opened the same profile,
the VFS entry retained its ID and bytes and the guest's `type a.txt` printed
`hi`. That file exercise exposed a native keyboard compatibility defect:
shifted punctuation had keyCode zero, so DOSBox silently dropped `>`. The
native SDL mapper now preserves the physical browser keyCode for shifted
punctuation. This still does not cover rename/delete or power-loss recovery.
The opt-in `scripts/native/dosbox-file-persistence-smoke.ts` repeats the write
and read in two separate native desktop processes, asserts the same file ID
and exact bytes, and saves both guest screenshots in an isolated profile. Its
first run passed with the rebuilt Skia FFI.
The production service-worker browser Skia path passed the same `md probe`
journey: the VFS folder ID survived a full page reload, and a fresh DOSBox
worker's `dir` listed `PROBE <DIR>`. Browser key input was delivered as
individual physical presses through the repository-pinned agent-browser CLI.
The browser guest also wrote `CTXT` with `echo hi > ctxt`; VFS read
`[104, 105, 13, 10]` under its file ID, retained the same ID and bytes after a
full page reload, and the relaunched guest's `type ctxt` printed `hi`. The
repository-pinned browser CLI needs a timed, separately held Shift event for
this command: its `Shift+Period` shorthand emitted an empty key and its
`Shift+>` shorthand did not hold Shift for DOSBox's SDL key state. The check
used `agent-browser eval` to dispatch that chord to the Skia canvas, while
ordinary characters used individual physical CLI presses. This is a test
driver syntax limitation, not evidence of a browser runtime key failure.
The four SDL worker hosts (DOSBox, ScummVM, TIC-80, Executor) now construct
their browser-shaped input events through one platform adapter with explicit
click-detail, wheel, offset, and modifier-state policies. The app/desktop
boundary remains plain input values.
After the extraction, the production service-worker browser Skia path still
booted DOSBox and accepted physical `ver` key presses, showing the DOSBox
version in its guest console. Native Skia also reopened and typed the persisted
`A.TXT` after the same extraction.
ScummVM, TIC-80, and Executor now share a worker ScriptProcessor clock that
allocates planar PCM, invokes the vendor callback, and forwards completed
buffers. The adapters still own their message format, buffer creation,
error text, and stop behavior; Executor's silent-buffer filter is an explicit
option. Focused tests cover PCM output, error forwarding, silence, and timer
shutdown. Live post-extraction audio playback remains to be checked per engine.
After this refactor, a fresh native Skia TIC-80 worker still rendered its
console and answered `help`; this checks boot, input, and rendering but does
not establish audible PCM output.

DOOM now runs as an engine session: `sdk/lib/doom.ts` starts the vendored
PROXY_TO_PTHREAD build in its own module worker drawing into a transferred
Canvas, with PCM, a live VFS mount for saves and an explicit WebSocket bridge
for netplay. `EngineSurface` composes a Canvas for any identity the shell
registers through `sdk/gui/internal/engine-sessions.ts`, so
`EngineSurface("doom")` and the DOOM app share one runtime and need no renderer
capability; the DOM-only adapter and the app's global `WebSocket` polyfill are
deleted. Bringing it up exposed a pre-existing engine crash on every renderer
(`main` included): emscripten 3.1.69's `<emscripten.h>` includes `<stdbool.h>`,
so upstream's `doomtype.h` gave `g_game.c`/`d_main.c` a 1-byte `boolean` and
the rest a 4-byte one, and a new game read a garbage `mo->subsector` in
`P_PlayerThink`. The vendored source patch now always uses `int` in C, and the
wasm is rebuilt. Verified journeys: new game, held-key movement and firing on
DOM, browser Skia and native Skia; F2 save to `/Home/Library/DOOM/savegames`,
full page reload, F3 load restoring the saved position (browser Skia); a bare
`EngineSurface("doom")` playing its demo in browser Skia. Focused guest
canvases now consume plain keys (Command chords stay the desktop's), which is
what let F2 reach DOOM instead of opening Run. Netplay between two desktops is
not yet re-verified on the worker socket bridge.

ClassiCube now runs as an engine session the same way (`sdk/lib/classicube.ts`):
its classic worker gets WebGL from the transferred canvas (the ANGLE bridge on
native), launcher text from the worker's 2D canvas or CanvasKit, and its CCFS
store from a snapshot IndexedDB the session seeds from
`/Home/Library/ClassiCube` and writes back as the client saves; the page-era
IndexedDB store is imported once. Pointer lock, dialogs, the window title and
web links (only http(s), never a wrapped internal URL) cross as requests.
Verified: walking, pointer-lock mouse look, the Escape menu, save level,
reload and Load level on browser Skia; walking on DOM and native Skia. Its
sounds come from the client's own website, which the desktop does not reach,
so it plays silently as it did on the page.

Tux Racer now runs as an engine session too (`sdk/lib/tuxracer.ts`), in a
module worker on a transferred WebGL2 canvas. Its HUD is drawn by the worker,
each time it changes, into a second transparent canvas the surface lays over
the game (`EngineSessionStage.layer()`); its sounds go through Howler's HTML5
path to worker audio elements the session plays with the desktop's media
transport (`createAudioMedia`), unlocked by the first press or key in the game.
Native gained what it was missing: a WebGL2 core subset (an ES 3.0 ANGLE
context, core vertex arrays, GLSL ES 3.00) chosen per surface at transfer
time, and a CanvasKit OffscreenCanvas/Image runtime with conic gradients and
text alignment. Verified on DOM, browser Skia and native Skia: the course, the
HUD, keyboard steering and audible sound. Per-sound volume (Howler's fades
at the end of a race) rides the media transport's `volume`, which the browser
realizes with a gain node and native by scaling decoded samples.

Retro now runs EmulatorJS's prebuilt libretro cores (the RetroArch Emscripten
builds, unpacked by EmulatorJS's own 7z extractor) without EmulatorJS's page
(`sdk/lib/retro.ts`): one core per module worker on a transferred WebGL
canvas, the GameManager's boot and commands done on the core's exports,
OpenAL's scheduled buffers turned into PCM by a worker AudioContext
(`scheduled-audio-context.ts`) and played with `createPcmStream`, battery
saves through the snapshot IndexedDB to `/Home/Library/Retro/saves`, and the
keyboard as player one's RetroPad in EmulatorJS's layout. Verified: all five
cores boot with sound (NES, SNES, Game Boy, GBA, Genesis); RetroPad input,
quick save/load state, pause/resume and a battery save on DOM; Anguna playing
on browser Skia and on native Skia with audible output. Getting the bundled
games onto native also fixed a VFS gap: static file records now resolve
against the site root, not the document.

Flash now plays movies in a Ruffle worker session (`sdk/lib/flash.ts`): the
vanilla core chunk and wasm, driven through `RuffleInstanceBuilder` and
`RuffleHandle` without ruffle.js, given small stand-ins for the container and
elements it makes, the transferred canvas as its `<canvas>`, DOM-shaped input
with the focus a press gives, the scheduled AudioContext, and a localStorage
for SharedObjects kept in `/Home/Library/Flash/shared-objects.json`. The
`flash-console` renderer kind and the player-iframe host are deleted.
Verified: a catalog game (Bloxorz) renders with mouse, keyboard and sound on
DOM; a test movie animates on browser Skia and native Skia.

Linux's Wayland presentation is renderer-neutral now: the compositor talks to
a `WaylandWindow`/`WaylandPopupView` value contract (title, frame, activation,
settled geometry, client-decorated and content size limits; popups as toolkit
`Surface`s), so guest windows and their menus run on browser Skia as on DOM.
Programmatic geometry no longer reports as a settled user resize on Skia (the
DOM's contract), which had grown a guest window by its shadow margins on every
configure. On the native desktop the kernel boots to a working shell: the disk
journal is a host binding (IndexedDB in the browser, files under the profile on
native), and Greenfield loads lazily so a host without a page refuses GUI
windows by name. Greenfield then moved into a module worker behind a protocol of plain
values, with stand-ins for the page it touches (2D canvases from the host —
OffscreenCanvas or CanvasKit — a body that measures as the desktop, and a
GL that draws nothing for its never-presented driver scene). Verified on DOM,
browser Skia and native Skia: galculator renders, takes clicks and keys,
opens its menus and resizes into Scientific Mode; the native terminal runs
commands. Guest cursors now show on every renderer and host (the toolkit's
cursor value; the native desktop realizes it through SDL), and text copy and
paste between guest apps and the desktop works both ways over virtio-wl pipes
(codebutler/nix-wasm#249), crossing only while a Linux window is active.
Verified with gnome-calculator on DOM (paste in, Copy out), with the cursor
on DOM, browser Skia and native. Gaps: the clipboard carries text only.

Gecko (Surf's browser engine) now runs as an engine session too
(`sdk/lib/gecko/session.ts`): the gecko.js embedding wrapper runs in its own
module worker in **software mode** (RenderDocument + blit) on every renderer,
painting into the transferred canvas, with stand-ins for the page it expects
(`sdk/platform/vendors/gecko-worker-host.ts`: a canvas with DOM listeners for
`forwardInput`, a `<script>` loader, display-paced frames that back off to
8/s while a page is still, the clipboard). Under Bun the engine's 20
pthreads start in `gecko-pthread.ts`, which gives them a `WorkerGlobalScope`
and a name and hides Node from the glue. The page side keeps the DOM
adapter's navigation (location poll and reports, neterror retry, title),
the context menu, prompts, pickers, saves, sockets on the virtual network,
the theme, and a VFS-backed profile where a worker has no OPFS
(`/Home/Library/Gecko/Profile`). No fork change was needed: keys reach the
engine through the wrapper's own `forwardInput` listeners. The page-hosted
DOM adapter (GPU WebRender through an OffscreenCanvas placeholder), its boot
and popup host are deleted; `<select>` and other XUL popups are composited
into the software frame. With Gecko moved, no engine used the renderer's
`engine-surface` capability any more, so it is deleted too: the engine
factory registry, the DOM adapter and its `EngineSession` class, the
engine-slot claims, the renderer's engine-surface content, command and six
events, and Skia's refusal of the kind. `EngineSurface` is now only a
controller over sessions, the same on every renderer. Verified on browser Skia: first-use disc install,
the YoreNet welcome page, wheel scrolling, the context menu, a form field
taking typed text, `alert()` as a desktop dialog, a `<select>` popup, link
navigation, Back and Forward, two Gecko tabs with switching between them,
and a window resize. On DOM: the same form journey. On native Skia:
load, typed text, link navigation and a clean shutdown; the whole native
process idles at about 4% of one core with a page open. Bringing it up fixed
a Skia renderer bug: a press a text editor, rich text, scrollbar or vector
canvas consumed kept its pointer lifetime after release, so the window's
next `capturePointer` crashed the desktop (`window-policy-skia.test.ts`).
GPU WebRender is back wherever the canvas can carry it: on DOM the
worker's placeholder-linked OffscreenCanvas goes on to the render pthread
(WebGL 2, implicit present); on browser Skia the render pthread exports
each presented frame as an `ImageBitmap` over a per-pthread port
(`gecko-pthread.ts`, one in flight), and `<select>` popups draw on an
overlay layer. A heavy page (240 gradient-and-shadow paragraphs and a
480-cell table, 20 wheel steps a second) scrolls at 18.5 changed frames a
second on the GPU against 12.1 in software on browser Skia (headless,
SwiftShader). `localStorage["yore.gecko.software"]="1"` forces software.
On native the session's WebGL 2 surface is an ANGLE surface: the render
pthread turns the descriptor in Emscripten's run message into a native
WebGL 2 canvas and commits it each present. The native binding grew by
what WebRender actually called, found with `localStorage["yore.gecko.glTrace"]="1"`
(calls the binding lacks, and calls that raise a GL error): texStorage2D,
instancing, integer attributes, invalidate and blit, the ES 3.0 limits, and
WebGL2's targets and formats in the base context. Scrolling a
30-box gradient page, the GPU path presented 41–45 frames a second for
the ten seconds of input; software showed 20 changed frames a second for
the two seconds it took to reach the bottom (the modes scroll differently:
async pan/zoom on the GPU only), so this is not a like-for-like rate. An
effects page (blur, shadows, rotation, opacity, canvas,
blend, SVG) matches the software render.

Follow-up closure slice (2026-12-09, Refs #2715):
- **DOOM netplay over worker socket bridge:** fixed client discovery of
  already-present router peers (`room.peers()`), router disconnect cleanup in
  `apps/doom/net.ts`, and close-event defaults in `worker-websocket-client.ts`.
  Added automated end-to-end tests (`sdk/lib/worker-websocket.test.ts` and
  `apps/doom/net.test.ts`) covering unicast, server (UID 1), and broadcast
  envelope routing, `SharedArrayBuffer` heap-slice copy safety, disallowed URL
  rejection, and clean match-leave close across the `MessagePort` bridge. Live
  two-desktop WebRTC relay play still requires multi-peer preview verification.
- **WASM-4 netplay and audio/visual verification:** implemented the WASM-4
  `NETPLAY` register (`0x20`) in `sdk/platform/vendors/wasm4-runtime.ts`
  (preserved per peer across `reset()` and `restoreState()`), worker state
  export/import and netplay commands in `sdk/lib/wasm4-worker.ts`, and YoreNet
  room multiplayer in `apps/wasm4/net.ts`, `apps/wasm4/player.ts`, and
  `apps/wasm4/view.ts` (Host/Join/Leave Netplay commands with 4-slot assignment,
  `hello` handshake, state-snapshot sync on join, and 2-byte gamepad streaming).
  Upgraded `scripts/wasm4-catalog-matrix.ts` to synthesize stereo PCM through
  `Wasm4Apu`, check visual frame coverage, and assert save/restore determinism;
  added CI tests (`apps/wasm4/net.test.ts` and
  `sdk/platform/vendors/wasm4-parity.test.ts`) verifying framebuffer primitive
  parity, 4-channel APU stereo PCM parity against the pinned vendor runtime,
  two-runtime lockstep frame/audio parity, and trap/restart recovery.
- **Native Gecko in-repo gaps:**
  - Added the missing WebGL2 ES 3.0 entry points in
    `sdk/platform/native/webgl/webgl1.ts` (3D textures: `texStorage3D`,
    `texSubImage3D`, `copyTexSubImage3D`, `compressedTexImage3D`,
    `compressedTexSubImage3D`, `framebufferTextureLayer`; UBOs:
    `getUniformBlockIndex`, `uniformBlockBinding`,
    `getActiveUniformBlockParameter`, `getUniformIndices`, `getActiveUniforms`,
    `bindBufferBase`, `bindBufferRange`, `getIndexedParameter`; fence syncs:
    `fenceSync`, `isSync`, `deleteSync`, `clientWaitSync`, `waitSync`,
    `getSyncParameter`; queries: `createQuery`, `deleteQuery`, `isQuery`,
    `beginQuery`, `endQuery`, `getQuery`, `getQueryParameter`; transform
    feedback: `createTransformFeedback`, `deleteTransformFeedback`,
    `isTransformFeedback`, `bindTransformFeedback`, `beginTransformFeedback`,
    `endTransformFeedback`, `transformFeedbackVaryings`,
    `getTransformFeedbackVarying`, `pauseTransformFeedback`,
    `resumeTransformFeedback`; plus `readBuffer`,
    `renderbufferStorageMultisample`, `copyBufferSubData`,
    `invalidateSubFramebuffer`, `clearBuffer*`, `samplerParameterf`, and
    `getSamplerParameter`), tested in `sdk/platform/native/webgl/webgl2-es3.test.ts`.
  - Fixed Surf's bundled `/System/Web` welcome page answering 404 on native by
    reading static `entry.file` pages through `vfs.readBlob` (site-root-aware)
    in `sdk/system/web/internal/local-gateway.ts`, verified under native SQLite
    VFS in `sdk/system/web/internal/local-gateway.test.ts`.
  - Wired committed IME text from `Canvas.onTextInput` into Gecko
    (`sdk/lib/gecko/internal/ime-input.ts`, `sdk/lib/gecko/session.ts`,
    `sdk/platform/vendors/gecko-worker-host.ts`) with physical-key
    deduplication and `Process` key suppression, tested in
    `sdk/lib/gecko/internal/ime-input.test.ts` and
    `sdk/platform/vendors/gecko-worker-host.test.ts`.
  - Ported the manual disc-candidate probes in `scripts/e2e/gecko-probe-setup.mjs`,
    `scripts/e2e/gecko-lifecycle-setup.mjs`, `scripts/e2e/surf-gecko-inputs-probe.mjs`,
    `scripts/e2e/surf-gecko-repaint-probe.mjs`, and
    `scripts/e2e/surf-gecko-lifecycle-probe.mjs` off page-hosted
    `geckoProbeEngine.mod` onto the worker-hosted `gecko-session` protocol,
    verified in `scripts/e2e/gecko-probe-setup.test.ts`.
- **Automated M8 verification matrix:** added
  `sdk/platform/vendors/legacy-engines-m8-matrix.test.ts` exercising SQLite VFS
  reopen persistence, Machines dirty-block overlay streams and truncation
  detection, `SnapshotIndexedDB` persistence, shared `ScriptProcessor` and
  scheduled `AudioContext` PCM clocks, Gecko `tcpTransport`, concurrent worker
  WebSockets, bounded 1-in-flight frame mailboxes, and shared held-input
  release on blur/teardown.
- **Linux Wayland non-text clipboard MIME types (2026-12-10, Refs #2715 item 4):**
  implemented bidirectional multi-MIME clipboard bridging across both Wayland
  paths (Greenfield/`nix-wasm` and `wland`/`unkernel`) and Yore's `ClipboardHost`:
  - Added shared MIME normalization, preference-ordered negotiation/fallback,
    magic-header/UTF-8/UTF-16 validation, byte/item/total size caps, pipe
    timeouts, exact content equality, and transferable slicing in
    `sdk/platform/vendors/wayland/clipboard.ts` (`image/png`, `image/jpeg`,
    `image/webp`, `image/gif`, `image/bmp`, `image/svg+xml`, `text/html`,
    `text/uri-list`, and `text/plain` with X11/Wayland aliases).
  - Extended `ClipboardHost` (`sdk/platform/clipboard.ts`,
    `sdk/platform/browser-clipboard.ts`, `sdk/platform/native/clipboard.ts`,
    worker service proxies/handlers) with optional `readData`/`writeData`/`writeRich`
    (single `navigator.clipboard.read()` in browsers, raster-to-PNG transcoding
    fallback for non-PNG image copies, and `sdk/system/clipboard/internal/clipboard.ts`
    multi-MIME copy mirroring for permission-refusal fallback).
  - Replaced Greenfield's text-only/size-deduping `navigator.clipboard` shim
    with a direct `wl_seat` selection bridge (`HostSelectionDataSource` +
    `createGreenfieldSelectionBridge` + bounded/timed `createPipes` in
    `sdk/platform/vendors/wayland/greenfield-session.ts`, `greenfield-page.ts`,
    `greenfield-protocol.ts`, and `compositor.ts`), and upgraded `wland-host.ts`,
    `wayland-protocol.ts`, `unkernel-wayland.ts`, and `wayland-window-host.ts`
    to carry multi-MIME selections with focus gating (re-checked after async
    host reads) and text-only fallback compatibility.
  - Added unit and protocol/bridge tests in
    `sdk/platform/vendors/wayland/clipboard.test.ts`,
    `sdk/platform/vendors/wayland/greenfield-session.test.ts`,
    `sdk/platform/vendors/wayland/greenfield-page.test.ts`,
    `sdk/platform/vendors/unkernel/wland-host.test.ts`,
    `sdk/lib/linux/internal/unkernel-wayland.test.ts`,
    `sdk/lib/linux/internal/wayland-window-host.test.ts`,
    `sdk/platform/clipboard.test.ts`,
    `sdk/platform/browser-clipboard.test.ts`, and
    `sdk/platform/native/clipboard.test.ts`.
- **Gecko `>1×` HiDPI/DPR rendering & inline `OP_IME` + caret-rect host wiring (2026-12-11, Refs #2715):**
  - Landed the upstream embedder API in `codebutler/firefox-wasm#33` (`8f8fab34`):
    DPR clamping `[0.5, 4.0]`, `OP_RESIZE` + `setDevicePixelRatio(dpr)`,
    physical backing sizing (`round(w * dpr) × round(h * dpr)`), full `OP_IME`
    (`imeStart`, `imeUpdate` with UTF-16 clauses/caret, `imeCommit`,
    `imeCommitAsIs`, `imeCancel`, `queryImeState`), and `onImeState` caret-rect
    notifications in CSS logical coordinates.
  - Wired `pc`'s host side across `sdk/lib/gecko/session.ts`,
    `sdk/lib/gecko/internal/{dpr,protocol,ime-input,engine-adapter,gecko-worker}.ts`,
    `sdk/platform/vendors/gecko-worker-host.ts`, `sdk/lib/legacy-worker-input.ts`,
    and renderer-neutral Canvas IME caret anchoring (`CanvasTextInputArea` /
    `setCanvasTextInputArea` across `sdk/gui/canvas-surface.ts`,
    `sdk/platform/renderer/dom/dom-renderer.ts`, and
    `sdk/platform/renderer/skia-renderer-core.ts`):
    - Propagates live display `devicePixelRatio` (`displayScale(canvas)`,
      clamped to `[0.5, 4.0]`) at launch, resize (`resize(w, h, dpr)`), and
      display-scale transitions (`setDevicePixelRatio(dpr)`), sizing transferred
      canvas and popup overlay buffers to physical pixels while keeping CSS
      layout, `getBoundingClientRect()`, and pointer coordinates in logical
      pixels.
    - Feature-detects DPR and `OP_IME` capabilities on the loaded vendored
      engine (`detectGeckoCapabilities`) so older 1× / `OP_KEY`-only
      `vendor/gecko/gecko.mjs` builds remain 100% backward-compatible.
    - Routes full inline preedit/clause composition (`start` → `update` →
      `commit` / `commit-as-is` / `cancel`) across the worker boundary with
      physical-key deduplication and `composing`/`Process` key suppression, and
      forwards `onImeState` caret rects to the host Canvas so DOM, browser Skia,
      and native macOS (`SDL_SetTextInputArea`) IME candidate windows track
      Gecko's live caret rect.
    - Covered by unit tests in `sdk/lib/gecko/internal/dpr.test.ts`,
      `sdk/lib/gecko/internal/ime-input.test.ts`,
      `sdk/lib/gecko/internal/engine-adapter.test.ts`,
      `sdk/platform/vendors/gecko-worker-host.test.ts`,
      `sdk/gui/internal/widgets/canvas.test.ts`,
      `sdk/platform/renderer/canvas-surface-contract.test.ts`, and
      `sdk/platform/renderer/skia-canvas.test.ts`.
- **Remaining gaps:**
  - Rebuild and vendor the next Gecko WASM release artifact from
    `codebutler/firefox-wasm` `master` (carrying PR #33) and publish its
    updated `gecko-runtime` disc package so live Surf tabs exercise the new
    HiDPI DPR and `OP_IME` engine binaries end-to-end.
  - Live multi-host P2P DOOM/WASM-4 relay runs, full 143-cart interactive
    desktop visual/audio review, and manual hardware matrix / per-profile
    desktop journeys across Machines, Wine, Executor, DOSBox, ScummVM, and
    TIC-80 beyond the automated headless M8 matrix.

This checkpoint is still short of the completion criteria below. WASM-4
has a real cross-host cartridge slice but not its full acceptance matrix. The
native Wine and Executor journeys above cover representative
programs and controls, not their full shipped feature sets. Machines, DOSBox,
ScummVM, and TIC-80 have real boot/input evidence but still need the
per-profile persistence, audio, network, secondary-surface, and fault-recovery
matrix specified in §1 and §8. No application should be marked complete from a
startup screenshot alone.

Preserve the existing DOM renderer as a supported consumer of those same
abstractions. A browser Skia port followed by a separate native port of every
engine would reproduce the duplication this work needs to remove.

## 1. Scope and completion criteria

“All legacy engines” includes the thirteen applications currently categorized as
`legacy`, every production Machines backend, and Surf's Gecko engine. It is
broader than the four registrations called `EngineSurface`.

The target configurations are:

| Configuration | Execution host | Desktop presentation |
| --- | --- | --- |
| Browser DOM, retained as the regression reference | Browser workers/platform APIs | Existing DOM renderer and its supported compositor configurations |
| Browser Skia | Browser workers/platform APIs | CanvasKit desktop, including window effects and previews |
| Native desktop Skia | Bun workers/native libraries | Existing SDL3/macOS/Metal desktop |

The native implementation should leave host interfaces suitable for other
desktop platforms, but this plan does not quietly add Windows/Linux desktop
bring-up to the existing macOS target.

An engine is complete only when its actual shipped features work: boot and first
content, ongoing animation, input, audio, resize, persistence, relevant network
and clipboard operations, lifecycle, error recovery, and all secondary windows
or menus. Its contents must participate in desktop clipping, stacking, modality,
window effects, taskbar previews, and capture. A painted startup window is not
an acceptance test.

Content compatibility means preserving the current supported engine/content
set, with an explicit baseline for existing upstream limitations. It does not
mean promising every historical executable, ROM, website, or SWF will work.
Missing capabilities remain visible failures until implemented; refusal is a
migration safeguard, not the final definition of support.

## 2. Inventory and actual starting point

| Application/runtime | Current integration | Work needed for both Skia hosts |
| --- | --- | --- |
| DOOM | `EngineSurface("doom")`; DOM `EngineHost`, Emscripten runtime, exclusive slot | Session-based boot, SDL display/input/audio services, worker/runtime compatibility, frame publication, existing multiplayer path |
| ClassiCube | `EngineSurface("classicube")`; modularized Emscripten, DOM canvas and sizing, exclusive slot | Worker execution, required GL coverage, explicit input/pointer lock, assets/audio/network, density-aware sizing |
| Tux Racer | `EngineSurface("tuxracer")`; JS/WebGL engine plus DOM HUD and touch canvases | Extract game runtime from DOM; frame transport; shared toolkit HUD and touch controls; decode/audio services |
| Surf / Gecko | `EngineSurface("gecko")`; packaged Gecko WASM, WebGL 2, DOM input/theme/popups | WebGL 2/runtime feasibility first; explicit frame/input interface; shared browser controller, popup surfaces, navigation and host requests |
| DOSBox | Classic worker; transferred canvas; SDL1 compatibility adapter | Browser Skia worker frame import; native worker/bootstrap and SDL surface backend; persistent files/audio/input |
| ScummVM | Classic worker; transferred canvas; Emscripten compatibility adapter | Same transport/runtime work; resolution negotiation, game data and saves, audio/input |
| TIC-80 | Classic worker; transferred canvas; SDL compatibility and live filesystem | Same transport/runtime work; fixed logical display sizing, text input, cart editing/run/save |
| Executor | Module worker; framed transferred canvas or rootless shared-pixel windows | Both presentation paths; native execution services; resource forks, cursors, menus, clipboard and MacTCP |
| berrry-wine | Worker; Canvas2D rendering; rootless windows and dropdown canvas | Real worker Canvas2D/raster support, multiple frame streams, existing guest chrome/focus/resize semantics, VFS/audio/network |
| Machines: v86 | Worker creates browser canvases internally and publishes pixel frames | Preserve pixel output; remove worker browser dependencies, support graphics and text modes, disks/audio/network/clipboard/input |
| Machines: QEMU | Worker/pthreads; pixel frames; guest I/O bridges | Runtime/pthread/assets support, remove `ImageData` dependency from value transport, preserve every offered architecture/profile family |
| Machines: Mini vMac | Emulator worker + control/framebuffer SAB; host polling and blitting | Coherent frame reads, host-neutral scheduling/pixels/audio, disk persistence and Mac input |
| Machines: Basilisk II | Related SAB framebuffer harness; ExtFS, audio/network/CD/clipboard | Share framebuffer machinery with Mini vMac; preserve its distinct devices and persistence protocol |
| Machines: TinyEMU | Module worker; terminal-oriented guest | Worker/assets/network/VFS lifecycle; terminal already has a Skia implementation, so no invented graphics port |
| Linux | nix-wasm plus Greenfield Wayland; partial injected window/surface interface | Native kernel execution plus DOM-free Wayland presentation, toplevels/popups/subsurfaces, shared buffers and frame/release semantics |
| Flash | `FlashConsole`; Ruffle inside a player iframe | Engine embedding outside DOM presentation, or a verified isolated runtime producing frames; preserve playback/input/audio/storage/network |
| WASM-4 | Formerly `Wasm4Console` Lit custom element; now a Canvas-backed cartridge worker | Validate catalog carts, gamepads, disk tools, netplay, graphics/audio parity and fault cycles |
| Retro | `WebView`; EmulatorJS document around libretro cores | Direct core/session interface, shared player controls, frames/audio/gamepad/state/save data; remove document dependency from gameplay |

Retro's current system set is NES, SNES, Game Boy/Color, GBA, Mega Drive,
Master System, and Game Gear. Several share a core; acceptance must cover every
system configuration, not just one successful core. Machines has five real
backends: v86, Mini vMac, Basilisk II, QEMU, and TinyEMU. `mock` is a harness, not
completion evidence. BoxedWine appears in historical documents but is not a
current Wine backend in this baseline; do not accidentally add resurrecting it
to the scope.

### Evidence that should shape the design

- [`engine-factories.ts`](../sdk/platform/engine-factories.ts) already injects
  engine selection, but `create(canvas: HTMLCanvasElement, handlers)` binds it
  to a browser element. [`dom/engine-surface.ts`](../sdk/platform/renderer/dom/engine-surface.ts)
  combines lazy startup, exclusive claims, errors, parking, canvas creation,
  observation, and sizing. Separate those responsibilities before adding a
  second implementation.
- [`shell/engines.ts`](../shell/engines.ts) registers exactly DOOM, ClassiCube,
  Tux Racer, and Gecko. Shared boot imports their browser-bound adapters. Moving
  a type signature alone will not make that import closure native-safe.
- [`skia-capability-admission.ts`](../sdk/platform/renderer/skia-capability-admission.ts)
  rejects `engine-surface`, `flash-console`, and `web-view`.
  However, it already admits Canvas drawing, blit, mirror, and worker profiles.
- [`skia-renderer.ts`](../sdk/platform/renderer/skia-renderer.ts) implements
  pixel blits, drawing streams, mirrors, and worker frame callbacks. Worker
  transfer currently accepts only `context: "webgl"` and requires a
  `workerSurfaces` provider. General transferred OffscreenCanvas engines still
  fail. The browser Skia desktop does not currently bind that provider.
- [`worker-surface-contract.ts`](../sdk/platform/renderer/worker-surface-contract.ts)
  has a browser OffscreenCanvas/native WebGL descriptor union. The native
  [`worker-surfaces.ts`](../sdk/platform/native/webgl/worker-surfaces.ts) already
  imports GPU frames into Skia with explicit lifetime management. Reuse it.
- [Native WebGL](native-webgl.md) deliberately covers WebGL 1, not WebGL 2 or
  Emscripten engine integration. Gecko's
  [`gecko-boot.ts`](../sdk/platform/vendors/gecko-boot.ts) explicitly selects
  WebGL 2 WebRender. Teapot working does not establish Gecko support.
- [`worker-host.ts`](../sdk/platform/worker-host.ts) already owns module worker
  teardown, including asynchronous Bun thread exit. Several engine launchers
  still create workers directly, and their classic/pthread children need an
  explicit execution strategy.
- [`emulator.ts`](../sdk/lib/emulator.ts) and
  [`basilisk-host.ts`](../sdk/lib/emulator/internal/basilisk-host.ts) repeat SAB
  polling, pixel copies, `ImageData`, audio, and input machinery. A DOM-free
  typecheck currently allows worker browser types; it is not native compatibility.
- [`wayland/contract.ts`](../sdk/platform/vendors/wayland/contract.ts) still
  imports DOM `WindowHandle` and `Rect`. Its compositor still creates DOM popup
  canvases and consumes `ImageBitmap`. There is useful extracted policy, but
  the rootless migration is incomplete.
- DOSBox, ScummVM, TIC-80, and Executor worker hosts repeat canvas wrapping,
  event objects, timing, audio shims, and classic module loading. Wine adds a
  substantive Canvas2D renderer; it cannot be fixed with a no-op canvas stub.

## 3. Draw the abstraction lines here

```mermaid
flowchart TD
    A[Applications: catalogs, documents, launch and save policy]
    B[Shared engine session and domain controllers]
    C[Engine adapters: SDL, browser, VM, Wine, Wayland, console]
    D[Host execution services: workers, assets, audio, storage, network]
    E[Frame producers: pixels, raster surfaces, GPU surfaces]
    F[Shared Canvas and guest-window bindings]
    G[DOM presenter]
    H[Skia presenter]
    I[Browser image import]
    J[Native Skia image import]
    A --> B
    B --> C
    C --> D
    C --> E
    B --> F
    E --> F
    F --> G
    F --> H
    I --> H
    J --> H
```

There are two independent choices: **where the engine executes** and **how its
output is presented**. Selecting CanvasKit in the browser must not select a
different emulator or lose browser execution facilities. Selecting native must
not duplicate the application's launch, navigation, menu, or save behavior.

| Owner | Owns | Must not own |
| --- | --- | --- |
| Application | Catalogs, ROM/game/file selection, user commands, engine-specific preferences, save/close decisions | Native canvases, context imports, browser event synthesis |
| Shared session/controller | Startup state, generations, command ordering, cancellation, errors, resource claims, engine events | CSS, DOM geometry, Skia objects, guest application detection |
| Engine adapter | Guest ABI, SDL callbacks, keycode/scancode translation, pixel format conversion, engine-specific navigation/window protocols | Desktop stacking, a second focus manager, user-facing catalog UI |
| Shared guest-window binding | Map generic guest window descriptions to toolkit Windows/Surfaces and route accepted window transitions | Interpret Win32 styles, Wayland wire messages, or Mac Toolbox structures |
| Host execution provider | Worker/process creation, clocks, asset resolution, platform I/O, native library loading | App policy or renderer selection hidden in engine code |
| Frame transport | Ownership, generations, bounded buffering, commit/release, presentation feedback | Emulation clocks, guest filesystem or protocol semantics |
| Renderer | Layout, clipping, transforms, opacity, z order, image drawing, hit geometry, damage invalidation | Booting runtimes or interpreting engine commands |

### 3.1 Make EngineSurface a shared composition

Keep the public `EngineSurface` API during migration, including its Wren
bindings. Implement it as a shared controller bound to ordinary Canvas content
and toolkit layout. Once all four registrations use this path, retire the
renderer-specific `engine-surface` kind and its command branch. This mirrors
the successful movement of other domain behavior out of renderer capabilities.

The controller talks to an injected session factory; it does not import a
concrete engine. A factory receives typed execution services, an abort scope,
and opaque output endpoints, never an `HTMLCanvasElement`, `SkSurface`, or GL
context from app code. Engine-internal code can acquire native drawing resources
through platform-private providers.

Do not force every existing VM or multiwindow guest through
`EngineSurface.load({url, arguments})`. Keep their domain APIs and have them
reuse the session ownership and output machinery. Likewise, browser history,
console save states, and VM disk control should remain separate typed protocols,
not become an ever-growing bag of optional methods on one engine interface.

Retain the string engine identity as a composition-root registry key where
needed. It must never become a switch in Skia or the shared window manager.
Use lazy adapter registrations with explicit requirements; native boot must not
import browser modules while merely constructing the registry.

### 3.2 Keep rendering below runtime policy

Build the new frame ingress into the existing Canvas machinery. Generalize
`SkiaWorkerSurfaceLease`/`SkiaWorkerSurfaces` incrementally so a lease can supply
pixel-backed, browser image-backed, or native GPU-backed frames. Reuse
`SkiaCanvasSurface.presentImage()` and the existing worker paint/mirror path.

Do not introduce a second renderer just for guest windows, and do not funnel
guest pixels through Painter command arrays. Painter commands are for retained
drawings. A guest framebuffer is an image with lifetime and damage information.
The transport may share scheduling/resource helpers with Painter and future
media work, but video playback, decoding, and camera policy stay separate.

DOM direct presentation can retain its existing transferred-canvas fast path.
DOM compositing and both Skia hosts consume the same frame lifecycle semantics;
the transport can differ without duplicating engine behavior.

### 3.3 Share mechanisms, preserve protocol differences

Extract repeated SDL canvas/event/audio/runtime helpers only after checking
their behavior across at least two adapters. SDL1 and SDL2 input/text rules,
classic and modularized Emscripten boot, and each guest's pause semantics are
real differences. Represent them as explicit adapter requirements or hooks,
not a sequence of tests for engine names.

Keep any unavoidable DOM-shaped compatibility objects inside a dedicated
vendor execution worker. Do not polyfill `document`, `window`, or
`OffscreenCanvas` into the native desktop process. Browser-shaped compatibility
is a vendor ABI detail, never the shared platform contract.

## 4. Shared session, frame, and input contracts

Names below describe responsibilities and proposed contracts, not APIs that
already exist. Extend existing modules before introducing parallel registries.

### 4.1 Session lifetime

A session owns one runtime and zero or more output surfaces. A surface can be
replaced, hidden, or destroyed independently of the guest process. Multiple
guest windows must not create multiple emulator instances.

Use a checked state machine: `idle → starting → running → stopping → stopped`,
with explicit failure and restart transitions. The implementation must provide:

1. A session generation and per-surface generation. Every asynchronous boot,
   resize, frame, response, and child-window event is associated with them.
2. Documented command ordering. Browser navigations can supersede earlier
   navigations; emulator startup and disk flush cannot be indiscriminately
   dropped by a universal “latest command wins” queue.
3. Abortable startup and disposal that waits for actual worker/process exit.
   Late readiness cannot resurrect a closed window. Reject pending requests
   exactly once on worker death.
4. Resource claims held until the runtime has really stopped. The present
   synchronous `dispose()` shape plus deferred engine shutdown is insufficient
   for safely releasing a process-global Emscripten slot.
5. Distinct signals for runtime initialized, first valid frame, and operational
   readiness. Remove fixed delays as proof of readiness, notably WASM-4's
   current 600 ms wait.
6. Distinct presentation suspension, input focus, explicit user pause, audio
   state, and background execution. Hiding a networked VM must not implicitly
   freeze its guest clock or stop its disk/network services.
7. An orderly shutdown chain: stop new commands, release input, flush durable
   state, stop producers, await execution exit, retire frames, then release
   execution claims. Report flush failures before declaring a clean shutdown.

Reuse `workerHost()` ownership and native session teardown. Extend it for
engine execution needs rather than maintaining another list of stray workers.
Where worker isolation removes the reason for an exclusive slot, remove the
claim only after concurrent-engine tests prove there is no remaining shared
global, storage, audio, or vendor restriction.

### 4.2 Frame transport and ownership

The shared metadata needs surface/session generation, sequence, dimensions,
pixel format, alpha convention, color space, orientation, optional damage,
and production timestamp. Device density and logical viewport are separate
from framebuffer dimensions.

Use a small set of payload paths:

| Payload path | Producers | Implementation |
| --- | --- | --- |
| Pixel buffers | Software emulators, WASM-4, Wayland SHM, explicit guest framebuffers | Typed arrays or bounded SAB slots, with stride and format validation; upload once per accepted update |
| Browser image frames | Existing browser 2D/WebGL workers | Worker snapshot/transfer and platform-private CanvasKit image import; explicit release |
| Native raster/GPU frames | Native worker rasterizer, ANGLE, future isolated runtime | Opaque host registry leases with completion synchronization and Skia image import |

These are private transport representations. Apps see Canvas and typed engine
events, not `ImageBitmap`, texture pointers, or arbitrary method invocation.

Required invariants:

- Bound the mailbox per surface: one pending latest complete frame plus the
  currently displayed frame and a small bounded producer pool. Enforce global
  byte/surface budgets too, especially for rootless guests.
- Dropping an obsolete frame releases it exactly once. Replacing the displayed
  image does not free a GPU resource until Skia has finished using it.
- **Damage cannot be dropped like complete frames.** If updates are deltas,
  accumulate all unconsumed damage into a coherent backing, or require a
  complete frame after a gap. A latest-only queue of independent dirty tiles
  loses pixels permanently.
- SAB writers and readers use explicit slot ownership or another proven
  coherent snapshot protocol. Clearing a “frame ready” flag alone does not
  prevent a producer from overwriting bytes while the consumer reads them.
- Separate buffer release from presentation feedback. A hidden Wayland client
  may need its buffer released even when its next frame callback is withheld.
  Consuming a texture or submitting GPU work is not proof it was displayed.
- Reject stale generation/size messages and close their resources. Resize is
  transactional: keep the last valid picture until the replacement is ready,
  then switch geometry and backing consistently.
- Declare RGBA/BGRA, premultiplied/unpremultiplied alpha, row stride, origin,
  and color space. Validate bounds and integer arithmetic before allocation.
  Preserve transparency, palette conversion, cursor hotspots, and dirty rects.
- Ordinary GPU presentation must not encode PNGs, call `readPixels`, or use
  `glFinish`. CPU-generated framebuffers necessarily require an upload; measure
  that cost rather than describing all paths as zero-copy.

For browser Skia, first implement a bounded image transfer/import path with a
measured fallback to raw pixels where required. Verify the pinned CanvasKit
APIs and actual browser context ownership before choosing the import mechanism.
`transferToImageBitmap()` can change the producer backing contents; persistent
partial-drawing engines require a preserving snapshot or a separate export
surface. Do not break their incremental paint model to gain a transfer path.

For native, extend the existing ANGLE/Metal lease and synchronization design.
There is no need to invent a second native texture registry for these engines.
Browser GPU contexts and CanvasKit contexts do not automatically share textures;
do not promise a cross-context zero-copy browser path without proving it.

### 4.3 Scheduling

Retain the existing distinction documented in
[the worker rules](../.claude/rules/workers.md):

- Display-paced renderers publish a frame and request the next callback. Seed
  the first frame explicitly; no initial callback/frame circular wait.
- Push-driven guests continue executing and publish when their guest display
  changes. Coalesce presentation without tying emulation, audio, or network
  progress to a visible desktop frame.
- Hidden/fully occluded surfaces get no unnecessary presentation work. A live
  taskbar mirror remains a presentation consumer and uses the existing preview
  pacing policy. Restore resumes with the newest coherent frame.
- When the DOM presents a transferred canvas directly, retain the existing
  `displayPaced: false` behavior and explicit suspension mechanism.

Prefer actual producer flush/swap hooks. `watchCanvasCommits()` remains a useful
compatibility tool, but a draw into an intermediate FBO is not necessarily a
finished output frame. Native adapters must publish the finished backing before
sending the commit notification. No compositor-side continuous repaint pump.

### 4.4 Input, coordinates, and focus

Use the existing desktop input router, toolkit focus/capture, and window policy
as the sole authority. Add an engine input binding that translates accepted
samples into engine-local values. It owns the common pressed-key/button state
and cancellation behavior; each adapter owns its guest keymap.

Define and test the full coordinate transform:

`desktop logical point → widget content box → letterboxed/cropped viewport → guest point`.

It must account for source crop, output scale, DPR, popup offset and origin.
Pointer lock supplies relative motion through the host mechanism, with explicit
acquire, denial, loss, and release. Do not simulate permission success.

Physical keys and committed text are different channels. Preserve scancodes,
repeat, modifiers, keyboard layout, IME composition/commit, wheel units, and
touch/gamepad state where the runtime supports them. A guest text field must
not receive both a physical key translated into a character and the same
committed text a second time.

Blur, pointer cancellation, modal takeover, lock loss, surface destruction, and
session death release held input. Host escape/menu shortcuts and guest capture
must follow the existing shared routing policy, not per-renderer listeners.
Custom cursors use typed pixel/hotspot values and host cursor providers; remove
the assumption that constructing a CSS data URL implements native cursors.

Reuse the text-input host for IME placement and clipboard services for guest
clipboard exchange. Unsupported guest IME/accessibility features must be
reported accurately; exporting the guest's title does not make its pixel
contents accessible. Where an engine exposes semantic accessibility, bridge
that tree through host accessibility rather than inventing it from screenshots.

## 5. Execution services: avoid a second platform stack

### Workers, loaders, and assets

Inventory runtime capabilities per adapter: classic script or module, nested
workers, pthreads, SAB/Atomics, synchronous filesystem calls, WASM memory/table
requirements, canvas operations, GL version/extensions, and URL loading.

Use the existing browser worker provider and service-worker bootstrap. For
native, provide module artifacts or a narrowly scoped classic-script loader
inside the engine worker. Test `importScripts`, Blob/base URLs, nested workers,
and relative asset paths explicitly; Bun module worker creation alone does not
prove compatibility with browser-generated Emscripten glue.

Prefer rebuilding maintained engines with an explicit embedding interface over
accumulating broad browser emulation. Shared loader mechanisms can support
different build modes; engine ABI details remain in the adapter. Native runtime
assets must resolve through the asset service, not by hoping `fetch(file:)`
behaves like browser HTTP.

Build from pinned sources, keep runtime assets local, and preserve existing
content provisioning. Heavy engine binaries should follow the repository's
vendoring rules; don't introduce new content discs simply to hide binary size.
Generic vendor fixes belong in the maintained `codebutler/*` forks and are
re-vendored at exact commits. Do not edit generated bundles or contact upstream
projects as part of implementation.

An isolated execution provider must preserve the restrictions its previous
player document enforced. Carry its allowed asset/network requests and storage
scope through explicit services; moving a ROM or SWF out of an iframe must not
silently grant it arbitrary host filesystem or network access. Version any
cross-process engine protocol and make startup reject incompatible provider
artifacts with a useful error.

### Software drawing and SDL

Prefer direct pixel output when the engine already has a framebuffer. QEMU,
Mini vMac, Basilisk II, and many SDL software paths do not need a full canvas
API between a pixel array and Skia.

For engines that actually draw through Canvas2D, particularly Wine, inventory
the operations and implement a real worker drawing backend over existing
Skia/drawing facilities. Required semantics may include persistent backings,
`drawImage` crops, clipping, transforms, compositing, text metrics/fonts, and
pixel reads. Unsupported calls must fail explicitly.

Do not grow this into a public imitation of all browser Canvas2D. Keep the
vendor compatibility facade private, test the required behavior, and prefer
changing the maintained engine's embedding seam where that removes substantial
emulation. Wine's GDI/Win32 renderer remains Wine code; pc supplies drawing and
host services, not a second implementation of Win32 controls.

Share SDL mechanisms for events, timers, buffers, audio delivery, and surface
creation. Preserve SDL1/SDL2 distinctions and sizing policies: fixed guest
resolution, resizable guest backing, and display-only scaling are separate
contracts. In particular, do not reintroduce TIC-80's documented HiDPI resize
failure through a universal resize handler.

### Audio, filesystem, and networking

Reuse the current audio ports and native audio backend. Extract the repeated
worker PCM bridge with sample rate, channel layout, timestamps, bounded queues,
underrun/overrun reporting, and stop/drain semantics. Browser activation and
native device opening belong to the host. Legacy AudioContext-shaped shims
adapt to this bridge only inside vendor workers.

Persist through the existing VFS/record store and engine storage protocols.
Do not introduce a separate native save database per emulator. Preserve disk
overlays, dirty-block journals, Executor resource forks/type/creator metadata,
ExtFS, SRAM, and versioned save-state compatibility. Test existing browser save
data migration where a new embedding changes storage keys or formats.

Reuse virtual network, socket, YoreNet, and existing guest bridge mechanisms.
An engine must not bypass the configured virtual-network route with a new
host-native socket merely because it now runs on desktop. Keep network permission
and user identity policy above the platform layer. Verify real multiplayer and
guest traffic; a synthetic packet injected to make a game appear connected is
not a test.

## 6. Rootless windows: one integration, multiple guest protocols

Wine, Executor, Linux, and Gecko popups need more than a single image. Extract
a shared guest presentation binding around ordinary toolkit `Window`, `Canvas`,
and `Surface`, informed by all four consumers before freezing its API.

Its value model should describe stable guest identity plus generation, role
(toplevel, popup, subsurface), parent/owner, title/icon, bounds, buffer crop,
decoration ownership, visibility, modality, input region, and constraints.
Publish related geometry/content updates atomically where a guest commit
requires it. Prevent feedback loops by distinguishing a host request from the
guest's acknowledged geometry.

The binding handles common creation/destruction, async mount cancellation,
parent-relative placement, toolkit focus/capture, accepted activation changes,
taskbar ownership, and frame attachment. Guest adapters retain their semantics:

- Wine interprets owner windows, Win32 styles, managed versus guest decorations,
  dropdowns, hit testing, and close requests.
- Executor interprets its menubar, floating windows, desktop surfaces, resource
  forks, and classic Mac window coordinates.
- Wayland retains configure/ack serials, synchronized subsurfaces, popup grabs,
  decoration negotiation, buffer release, and frame callbacks.
- Gecko retains content viewport, popup geometry, browser rollup and navigation.

Do not replace these with a “universal guest window manager.” Share the host
binding and geometry/input helpers; keep each protocol state machine authoritative.
Closing one guest window must not kill the session if other windows or guest
services remain alive. Session death must remove its entire window/popup family.

Linux's `WaylandWindowHost` should use neutral value contracts and injected
operations implemented with semantic toolkit windows. Remove DOM `WindowHandle`
types, DOM popup creation, and browser bitmap conversion from its shared path.
Separate Greenfield's wire/protocol work from its browser scene renderer. The
existing injected surface path is a starting point, not permission to keep a
parallel DOM fallback in the shared controller.

## 7. Engine-specific migration work

### 7.1 Framebuffer and SDL engines

Start with a real v86/QEMU pixel consumer in browser Skia and the shared Mini
vMac/Basilisk framebuffer machinery on native. These expose transport/runtime
boundaries without first requiring a browser engine. Remove `ImageData` where
only `{width, height, data}` is required and replace UI-thread polling with
producer notification or host-paced coherent sampling. Blocking guest loops
must retain a control channel they can actually observe, such as their existing
SAB protocol; replacing it with unserviceable postMessage requests would deadlock.

Port DOSBox and ScummVM together to prove the common SDL facilities, then TIC-80
and framed Executor. Test generated glue in the actual browser deployment and
native process. Do not assume a worker script that typechecks can boot as a
classic worker or that a native worker has browser canvas constructors.

DOOM and ClassiCube then move off DOM `EngineHost` to the shared session path.
Preserve DOOM's WAD/arguments/network intent and ClassiCube's assets, resolution,
pointer lock and online behavior. Support their actual required graphics APIs,
not the APIs inferred from the application name. Test simultaneous isolated
engines before relaxing existing exclusivity.

### 7.2 WASM-4 and Tux Racer

WASM-4 should directly embed its runtime, bypassing Lit/custom-element boot.
Keep its framebuffer, palette, gamepad state, audio, disk persistence, and cart
lifecycle behind a small engine adapter. Implement pause/restart/save behavior
once. Use a real readiness event and migrate existing disk keys. Retain the
public console facade until callers and generated Wren bindings can migrate
without losing behavior; then retire the renderer console kind.

Tux Racer needs an embedding seam in its maintained source that accepts render,
assets, input, timing and audio services and emits HUD values. Move points,
elapsed time, speed, and touch controls into an app-owned toolkit view shared
by all renderers. The renderer must not learn seven Tux-specific DOM IDs.
Texture decoding and any actual WebGL requirements get capability tests.
Preserve the complete HUD and touch interaction, not just the mountain scene.

### 7.3 Wine and Executor rootless

Prove the worker raster backend with Wine's existing renderer, then migrate
its multiple output canvases to frame endpoints. Preserve both decoration modes,
dialogs, child controls, menus, dropdowns, custom cursors, dragging, resize,
clipboard, audio and networking. Remove DOM assumptions from its protocol types.

Migrate Executor's framed and rootless modes to the same output and guest-window
binding. Its existing rootless blit route is useful; do not convert raw guest
pixels into a synthetic Canvas2D program first. Test switching modes and
relaunching, menubar placement, overlapping windows, exposed-region redraw,
file metadata, and guest saves. Shared abstractions must never branch on a
guest executable, window title, class name, or creator code.

### 7.4 Linux and Machines completeness

Bring up nix-wasm execution services separately from Wayland composition.
A working terminal proves only the former. Extract Greenfield protocol output
into frame/window values, with SHM first where compatible with the currently
supported guests. Inventory any additional buffer/render paths and implement
those needed for parity; do not silently downgrade supported GPU paths.

Test native Wayland and Xwayland clients, CSD/SSD windows, parented popups,
subsurfaces, maximize/resize negotiation, pointer grabs, clipboard, multiwindow
applications, audio, disk/network services and restart. Guest environment and
daemon fixes belong in the guest image; no host-typed shell commands to make
the guest work.

For Machines, finish every production backend and every offered QEMU
architecture/device family. Include text/graphics mode transitions, relative
and absolute mouse, keyboard layouts, disk overlays/snapshots, removable media,
shared folders, networking and clipboard where those features are currently
offered. Native graphics support is not a reason to drop TinyEMU's serial path.

### 7.5 Gecko / Surf

Start a bounded feasibility investigation in the first phase, not at the end:

1. Inventory the pinned Gecko package's thread, WASM, JS/DOM, WebGL 2/extension,
   texture upload and audio dependencies, including keyboard/text ingress.
2. Prove an offscreen browser output path whose frames can be imported into
   browser Skia and whose input does not require the surface to be a visible
   DOM target. Disable automatic DOM input forwarding when using shared input.
3. Prove the same package/core can execute in the native worker environment,
   including pthread bootstrap and the required WebGL 2 bridge. An ANGLE ES3
   context alone is insufficient; the JavaScript WebGL/Emscripten binding needs
   the required object, sync, format and validation behavior too.
4. If that execution path cannot be made viable, record the specific blocker
   and implement an isolated native engine provider behind the same browser
   session protocol. That provider must prove compositor-compatible frame
   export, input/IME, storage, network routing, popup and lifecycle behavior
   before it replaces the default. A separate visible browser window is not
   completion of Surf on Skia.

Inventory (2026-10-15, live channel `a00c548b…`, firefox-wasm `f68ec26`): one
36 MB `gecko.js` glue plus a zstd wasm. The glue is an Emscripten pthread build
(`SharedArrayBuffer`, 4 `new Worker` sites, 35 proxy-to-main paths) that takes
an `HTMLCanvasElement`, transfers it to the render pthread itself
(`transferControlToOffscreen`; it also accepts an `OffscreenCanvas`), and with
`forwardInput: true` listens for DOM keys and pointers on that canvas. Host
input exists only for the pointer (`sendMouse`, `sendWheel`); keys and IME
need a host entry point in the fork. GPU WebRender uses a broad WebGL 2 surface:
527 distinct GL/WebGL imports, including vertex arrays, 3D textures
(`texImage3D`/`texSubImage3D`), `texStorage2D`, uniform blocks
(`uniformBlockBinding`, `bindBufferBase`), `fenceSync`/`clientWaitSync`,
`blitFramebuffer`, multisample renderbuffers, `drawBuffers`/`readBuffer`,
pixel-pack buffers and `invalidateFramebuffer`. So:

- **Browser Skia** is feasible with what exists: run the glue in a module
  worker on a transferred `OffscreenCanvas` (real WebGL 2), commit frames, and
  route keys through a new host entry point in codebutler/firefox-wasm.
- **Native** needs the native WebGL 2 binding to grow from the core subset Tux
  Racer uses to that list (each a direct ES 3.0 call on ANGLE), plus Emscripten
  pthreads in Bun workers. The bounded first step is a probe that boots the
  glue in a Bun worker with GPU off (`GECKO_GPU` unset) to separate the
  threading question from the WebGL one.

Outcome (2026-10-16): the GPU-off probe booted in a Bun worker in about a
second and rendered a page correctly, so software mode became the session's
renderer on every host and the WebGL 2 bridge was not needed. Keys needed no
fork entry point (see the implementation checkpoint above). GPU WebRender
then returned on DOM and browser Skia without a firefox-wasm change: the
render pthread's frames are published from pc's pthread bootstrap, which
snapshots the WebGL 2 canvas when the wrapper reports a present. Native GPU
followed once the native WebGL 2 binding grew to what WebRender calls at
run time, which turned out to be a handful of entry points, not the 527
imports the glue declares.

The default objective is to preserve Gecko behavior and the same browser
controller, not substitute an OS browser merely because it embeds easily.
Any alternate core requires an explicit parity/behavior decision and saved-data
migration plan; keep the gap open until those requirements are met.

Preserve `gecko/controller.ts`, URL conversion and navigation classification.
Move theme values out of DOM-specific imports and popup rendering out of
`gecko-popup-host.ts` into shared Surface/Canvas composition. Cover history,
redirects, parked tabs, new windows, context menus, selection, forms, file
pickers, downloads/save, prompts, clipboard, IME, focus and theme changes.
Keep stale navigation generations from updating a newly loaded tab.

### 7.6 Flash and Retro

Do not use “render the iframe into a canvas” as an architectural promise.
Arbitrary browser documents do not expose a portable frame-export API. The
current Flash and Retro player documents must be replaced by runtime adapters
or by an isolated engine with an actual frame interface.

For Flash, investigate embedding the pinned Ruffle core with explicit rendering,
audio, input, storage and network backends. Prove one representative interactive
movie on both hosts before expanding the compatibility layer. Then cover the
current catalog's required rendering and ActionScript features, pause/play,
restart, keyboard/text/pointer, sound and persistent data. If a native Ruffle
provider is needed, share its core/protocol/controller rather than adding a
native-specific Flash application. A browser-document bridge may be a temporary
web migration step, but it needs real frames and must not become the final
desktop architecture.

For Retro, extract the core-facing runtime from the EmulatorJS page rather
than reproducing EmulatorJS's HTML UI. Preserve the application's current
catalog and controls. Provide a console session for ROM/BIOS load, frame/audio
output, controller state, pause/play/restart, quick save/load and durable save
data. Test the existing five distinct cores across all seven systems; verify
binary availability and save-state format compatibility before selecting any
native alternative. Package required optional BIOS/content through the existing
content policy, with accurate missing-content errors.

Retiring Retro's WebView use does not solve general `WebView` support. Keep
arbitrary web content as a separate capability and refuse unsupported usage.
Likewise, do not claim Flash/console support by simply admitting their old kinds
after mounting an empty Canvas.

## 8. Implementation sequence and reviewable milestones

Each milestone lands with DOM/browser-Skia/native evidence appropriate to its
scope. Shared infrastructure must have at least two different real consumers
before its API is treated as settled. Feasibility work for Gecko, Flash, and
Retro starts early while the simpler frame paths establish the foundation.

| Milestone | Work | Exit criteria and deletions |
| --- | --- | --- |
| M0: executable inventory | Record adapter requirements, vendor pins, active features, known-good journeys, screenshots and resource baselines; start Gecko/Ruffle/Retro feasibility probes | Every row above has a launch path and owned blockers; no “generic engine support” checkbox substitutes for this matrix |
| M1: shared ownership | Extract session lifetime and command cancellation; lazy host-specific factories; integrate owned worker shutdown; define frame/input contracts | Lifecycle fault tests pass; DOM EngineSurface no longer owns shared boot/claim/error policy; one failed/closed boot cannot leak or release a claim early |
| M2: frame ingress | Browser Skia image/pixel provider; native pixel/raster ingress alongside existing GPU lease; bounded queues, coherent SAB, damage and generation tests | Actual worker output visible through CanvasKit and native Skia with clipping/preview/effects; no UI-thread engine compute or permanent pump |
| M3: portable execution and SDL | Shared asset/worker/PCM facilities; real software surface backend; classic/module/pthread paths; DOSBox and ScummVM adapters | Both engines boot, interact, save, stop and relaunch on all three configurations; repeated shims removed from migrated adapters |
| M4: single-surface engines | TIC-80, framed Executor, DOOM, ClassiCube, WASM-4 and Tux Racer | Each passes its full journey including HUD/text/audio/network where applicable; retire migrated DOM EngineHost dependencies and console rendering branches |
| M5: guest-window integration | Shared binding plus Wine/Executor protocols and required raster operations | Complete dialogs/menus/windows in both decoration modes; correct ownership/focus/close, effects, previews and cleanup |
| M6: Linux and Machines | Native kernel/VM runtime services, all five Machines backends, Wayland protocol/presentation split | GUI and terminal guests, all supported device/profile families, persistence and network pass; remove shared DOM window imports and popup paths |
| M7: complex content engines | Complete Gecko, Ruffle and Retro providers using early feasibility results | Browser/console journeys pass on both Skia hosts; all catalog systems accounted for; iframe-only player routes retired where replaced |
| M8: cutover and release | Delete transitional branches/kinds, refresh bindings/docs, package assets/native libs, run concurrency and recovery matrix | No legacy engine is admitted without its services; supported engines no longer need DOM presentation; installed native run works offline with provisioned content |

Dependencies: M1 → M2; M1/M2 plus execution services enable M3; M3 enables the
SDL parts of M4. M2 and the raster backend enable M5. M5's shared binding enables
rootless M6 and Gecko popups. M7's feasibility findings can expand the GPU/runtime
work in M2/M3; this is why they must be obtained during M0. WASM-4 and Tux's HUD
extraction need not wait for the hardest SDL work.

Do not assign a single credible calendar estimate before M0 resolves the
runtime/core constraints. The large uncertainty is engine embedding and runtime
compatibility, not drawing an image in Skia. Estimate each adapter after its
first actual native boot and representative interactive frame.

### Proposed module evolution

- `sdk/platform/engine-factories.ts`: typed, lazy session/provider registration;
  remove the required HTML canvas. Consider renaming only once callers migrate.
- `sdk/platform/engines/`: private session ownership, requirement descriptors,
  execution and output contracts. Keep this small; do not move all guest code
  here just to call it shared.
- `sdk/platform/vendors/`: engine ABI adapters and private compatibility hosts;
  split browser-specific implementations from portable adapter logic.
- `sdk/platform/renderer/`: extend Canvas/worker frame contracts and the existing
  Skia surface lease, validation and paint path. No per-engine branches.
- `sdk/platform/renderer/dom/`: browser canvas creation, browser frame import,
  direct DOM presentation, and event adaptation only.
- `sdk/platform/native/`: native worker/raster/ANGLE providers, image import,
  cursor/input mechanisms, packaged library loading.
- `sdk/gui/internal/`: shared EngineSurface composition and guest surface binding
  using existing focus/window services; public widgets expose semantic values.
- `sdk/lib/` and `sdk/system/`: preserve existing domain clients and system
  services. Extract reusable per-instance clients into library internals;
  don't turn each runtime into a new machine-wide service.
- `shell/`: binds available providers and service dependencies at boot, with
  symmetric teardown. Shared shell code does not import DOM implementations.

## 9. Admission, migration safety, and deletion

Availability is a function of engine requirements, execution provider, and
presenter capabilities. “The widget is Canvas” must not accidentally admit an
engine whose runtime cannot execute. Preflight known requirements before boot
side effects, then handle dynamic failures as typed session errors.

Use structured requirements rather than a single `supportsEngines` boolean:
runtime/build identity, worker/thread model, software drawing operations or GL
version/extensions, surface count/size limits, input modes, and required I/O
services. Separate mandatory features from optional ones explicitly supported
by the engine. Record the selected provider and unmet requirements in diagnostics.
Probe capabilities without booting the guest or downloading its content; repeat
validation when an operation requests a new surface type or graphics context.

Distinguish unavailable host feature, missing content, busy resource, failed
runtime startup, crashed guest, context loss, and persistence failure. Preserve
the app's ability to offer retry/close/install actions using shared widgets.
Do not display a successful status when a provider silently skips input/audio.

Migration is by adapter, not an all-or-nothing framework rewrite. While old and
new paths coexist, choose them at registration/composition boundaries. Do not
scatter `renderer === "skia"` tests through app logic. Remove the old route as
soon as its replacement passes parity.

Keep the existing architecture gates, add bounded checks for new shared engine
modules importing DOM implementations or leaking native types, and shrink
existing ledgers as each slice migrates. Regenerate Wren bindings from source
contracts when public signatures change. Preserve public facade behavior or
provide an explicit migration; generated files are not hand-edited.

The expected deletions are as important as new code:

- DOM-owned shared EngineSurface lifetime/claims/errors and its renderer kind.
- Per-adapter copies of worker ownership, frame mailbox, PCM delivery and
  generic coordinate/cancellation code.
- Repeated SDL compatibility mechanisms, where behavior is actually identical.
- Main-thread framebuffer `ImageData` construction and unbounded frame queues.
- DOM Wayland window types/popup paths in shared integration.
- Tux Racer DOM HUD wiring; WASM-4 custom-element/fetch-interception boot.
- Flash/Retro iframe player routes once equivalent runtime adapters are proven.
- Admission exceptions and temporary capability branches made obsolete by
  actual implementation, never by wishful broadening of the allowlist.

## 10. Validation and performance acceptance

### Contract and fault tests

Use headless tests for lifecycle and protocol logic, real renderer tests for
image semantics, and actual hosts for integration. Important cases include:

- Close during fetch/instantiate/first frame, restart before old worker exit,
  failed first load releasing a claim, repeated dispose, and stale event delivery.
- Allocation/resize failure preserving the old picture; context loss/restoration;
  runtime crash; disk flush failure; nested worker failure.
- Pixel format/stride/alpha/orientation, dirty rect accumulation, coherent SAB
  snapshots, generation changes, bounded mailbox and buffer retirement.
- First frame bootstrap, push versus display pacing, hidden windows, live
  mirrors, restore, and separate release versus presentation acknowledgements.
- Fractional scale/DPR, letterboxing, crop, resizing, pointer lock loss, IME,
  wheel, gamepad disconnect and held-input release on focus/modal changes.
- Guest popup/toplevel creation and destruction races, ownership, modality,
  accepted close/resize transitions and geometry feedback suppression.

Tests must assert behavior and resource cleanup, not merely search for expected
source strings or prove that a mock factory can be registered.

### Real engine journeys

Every inventory row needs one or more deterministic, licensed/local fixtures
and the same user journey in DOM, browser Skia, and native Skia. Record exact
content hashes, vendor revisions, viewport, density, profile and input actions.
Use real installed/provisioned content for compatibility checks that a small
fixture cannot establish.

Examples of necessary evidence:

| Family | Minimum visible and behavioral proof |
| --- | --- |
| DOOM/ClassiCube/Tux Racer | Interactive scene, controls, sound, resize/lock, HUD where present, quit/relaunch; real network session where offered |
| DOSBox/ScummVM/TIC-80 | Launcher and actual program/game, keyboard/text/mouse, audio, save/reopen, resolution changes |
| Wine/Executor | A real multiwindow program with menus, dialogs, controls and dropdowns; drag/resize, clipboard, file save, both decoration/display modes |
| Machines | Boot and interact with every backend; graphics/text where supported; persisted disk change, snapshot where offered, devices and network |
| Linux | Real Wayland and Xwayland apps, transient windows/popups, CSD/SSD, input, clipboard, files/audio/network, shutdown/restart |
| Gecko | Local deterministic pages covering navigation/forms/text/IME/select popups/context menus/downloads and multiple tabs/windows; real YoreNet and web traffic separately |
| Flash | Animated and interactive SWFs, text and sound, player controls, relevant storage/network behavior |
| WASM-4/Retro | Every offered system/core configuration, controls including gamepad, audio, restart, save/restore and durable data |

Browser verification uses repository-pinned `bunx agent-browser`, worktree-scoped
sessions, and `?user=<name>&saver=0&welcome=0`; add `&renderer=skia` for CanvasKit
and mock network only when that test explicitly calls for it. Exercise both Vite
development and the production service-worker path through `dev-server.py`.
Use the existing native launcher and native capture/input harness for real
desktop runs; CanvasKit tests are not evidence of Bun/Metal compatibility.

For visual checks, enumerate expected content before examining the screenshot.
Compare known-good DOM renders and before/after captures, including secondary
windows and menu states. Allow documented differences in native guest rendering
only after review; don't use a broad image tolerance to hide missing controls.
Keep screenshots in temporary storage and attach them using the repository's
normal review workflow.

### Instrumentation and measurable budgets

Add opt-in tracing through existing debug facilities with session/surface IDs,
generation, frame sequence, produced/accepted/dropped/presented counts, queue
depth, bytes copied/uploaded, draw/import/present timings, input age, worker
count, audio queue/underruns and live native resources. Trace all handoffs so
“guest rendered but desktop stayed stale” is distinguishable from a stopped guest.

Establish baselines in M0 on named hardware and fixed fixtures. Initial acceptance
targets, to be measured and tightened per engine, are:

- No unbounded frame/audio queues; all queues remain within declared byte/count
  budgets during a slow or hidden consumer.
- No added synchronous engine task over 50 ms on the UI thread. Track p50/p95/p99
  UI frame and input latency; target at most one desktop refresh of added
  transport latency when the producer and host can sustain the refresh rate.
- No steady-state GPU readback for native GPU producers. Pixel producers report
  actual copy/upload volume and coalesce redundant presentation work.
- No redraw/import work for an unchanged or unobserved surface beyond explicitly
  necessary guest execution; mirrors count as observers.
- Repeated boot/close/restart and context-loss cycles return session-owned
  workers, listeners, buffers, frame leases, audio streams and windows to baseline.
- Several different engines can run together within budgets without blocking
  desktop dragging, typing, audio, or shutdown. Test both intended concurrency
  and explicitly unsupported exclusive combinations.

Run all four repository gates before pushing implementation slices:
`bun run lint`, `bun run format:check`, `bun run typecheck`, `bun run test`.
Ensure `xorriso` is present for the full suite. Add targeted native GPU/runtime
and browser journey coverage; passing the standard headless suite alone is
insufficient. Offline acceptance means engine assets and already-provisioned
content are local, not that multiplayer or arbitrary web navigation work offline.

## 11. Decisions and risks to resolve early

| Risk | Required early evidence | Response if the initial path fails |
| --- | --- | --- |
| Browser image import stalls or loses persistent pixels | Real 2D incremental drawing and WebGL worker frames into the pinned CanvasKit build, with copy/timing measurements | Change snapshot/export strategy; bounded pixel fallback while optimizing; no unsupported zero-copy claim |
| Native SDL/glue assumes a browser | Actual DOSBox and ScummVM boots, then representative pthread/module builds | Rebuild the maintained glue with explicit services; isolate compatibility in workers |
| Wine needs more Canvas2D semantics than the existing drawing layer supplies | Operation inventory and real dialog/control renders | Extend the private raster backend or improve the engine embedding API; no no-op methods |
| Gecko needs substantial WebGL 2/runtime work | Pinned package dependency audit and interactive native proof | Implement required bridge coverage or a verified isolated provider; retain explicit unsupported status until parity |
| Greenfield protocol and DOM scene renderer are entangled | A real SHM toplevel plus popup through a neutral output interface | Refactor the maintained compositor embedding; avoid reimplementing Wayland in Skia |
| Ruffle/EmulatorJS cannot be embedded through current bundles | Actual core boot, input, frame and audio on both hosts | Produce maintained core-facing builds; isolated provider only with real output and service parity |
| New runtime changes save formats or storage identity | Read/write/reopen existing fixtures, including browser-origin data | Preserve formats or ship explicit versioned migration before cutover |
| Async teardown races shared GPU/storage/native state | Fault injection and fresh-process restart tests | Await execution exit and resource retirement; do not hide the race with delays |

The first implementation should therefore deliver a small real vertical slice:
one shared session owner, one pixel producer, one browser worker image producer,
and the same output composited by both Skia hosts. Use that evidence to fix the
interfaces, then migrate the engine families. The resulting architecture should
leave one application/controller per engine, one adapter per genuine guest ABI,
and a small number of reusable host/presentation backends—not one complete
engine integration for each renderer.
