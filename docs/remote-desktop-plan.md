# Remote Desktop over YoreNet

**Issue:** #2708

Implementation status (October 2026): the repository has an attended server and
client with DOM html-in-canvas, browser Skia, and native Skia capture/decoding
bindings. Discovery, signed view consent, private rooms, bounded frame
transfer, acknowledgements, a Settings switch, a local Stop sharing indicator,
and a separate local control grant are implemented. The client now sends
validated, sequenced pointer, wheel, key, and explicit text values; browser and
native Skia enter the shared desktop router, while DOM has a coordinate-driven
retained input route without synthetic browser events. Local key/button activity
revokes control; DOM committed text enters ordinary controls, the shared code
and rich editing sessions, and terminal input. DOM code editors now route
remote navigation keys and drag selection through their shared editing session;
ordinary DOM text controls handle remote caret placement, selection, and
grapheme-aware editing keys, with bounded undo/redo for remote edits. The host
indicator can revoke control directly. Active client sessions suspend hosting
on the same desktop, and the screensaver or a hidden host desktop ends active
sharing. The client has
Fit and 1:1 presentation, direct typing into the remote screen, an icon toolbar,
and a host-key-pinned `porthole:join?key=…` route. The client uses a
dockable Desktops listview and standard document tabs, one per connection; the
window-wide toolbar opens a host-key entry sheet and acts on the active tab.
The single window status bar reports the active session. Closing a tab ends
its connection, while several tabs and windows can share one
reference-counted discovery room. The client window and Connect sheet are now designed in the Wrench project
`apps/porthole/porthole.wap`; its Wren code handles state and
commands, while the form designer defines the toolbar, dock arrangement,
documents, status bar, and Connect sheet. `RemoteDesktopViewer` owns each
connection's retained surface.
The idle status bar is blank and toolbar icon labels come from designer
tooltips. The host and picker also share the discovery room: opening and
closing a picker leaves an enabled host's advertisement live, and
hosting can start after the picker opens. The frame path uses
128-pixel RGBA tile deltas when smaller than a PNG keyframe, validates each
base frame, and can request a fresh keyframe after a missed or invalid delta.
The private-room client proves its approved identity again with a signed
binding to the request nonce, session ID, and both transport peer IDs.
Settings can copy a ten-minute, host-key-pinned invite; the host rejects an
expired token and still asks for viewing approval.

The release status and the follow-ups that need hardware, a second network
or a credential are in "Release status" below; the history that follows
records how each piece was verified. Remote key sequences
now use their own broker scope, and remote Skia pointers occupy a separate ID
range so revocation cancels those routes without clearing local input. The
frame stream is bounded and uses tile bases and resync. Tile comparison and
client tile reconstruction run in session-owned workers when module workers
are available. An authenticated client can negotiate deflated tile updates,
with a strict decompressed-size bound and raw-tile fallback for older clients.
Browser PNG keyframe decoding and RGBA readback now run in a module worker
with a desktop-thread fallback. Host PNG keyframes encode from the tile
worker's retained pixels, with capture-adapter fallback; compositor/GPU
readback and native decode still run on the desktop thread. A bounded
capture-cost delay provides adaptive pacing. A freshly built native Skia GPU test
proves the production PNG capture/decode path and exact frame dimensions.
Four independent two-peer browser sessions were exercised through the
production service-worker server and real YoreNet rooms: DOM → DOM, DOM →
Skia, Skia → DOM, and Skia → Skia all delivered visible desktop frames after
host viewing consent. Cross-renderer control grants worked in both
directions: a remote click selected the host's Home icon, and the resulting
frame reached the client. A local Skia host click revoked remote control while
viewing continued. Same-desktop host/picker lifetime was verified in both
start orders. The public relay rate limit prevented further repeatable checks
until the loopback relay below was added.

Follow-up validation (2026-10-18): a disposable loopback Nostr relay now makes
real YoreNet/Trystero/WebRTC peer tests repeatable without the public relay's
rate limit. Approved frame transfer passed for browser DOM → native Skia,
browser Skia → native Skia, native Skia → browser DOM, native Skia → browser
Skia, and native Skia → native Skia. The actual native Remote Desktop app also
displayed a browser DOM host's pixels in its Canvas widget; its screenshot is
`/tmp/fresh-owl-rd-native-app.png` in this workspace session. A fresh DOM →
Skia session exchanged heartbeat pings and pongs, granted control, and received
a new frame after the DOM host resized from 1280 × 577 to 1100 × 650. That
geometry change revoked control; disconnect cleared the received image. The
loopback check also closed the earlier DOM-client gap: a separate DOM browser
without CanvasDrawElement refused hosting but discovered and displayed a Skia
host's frame 9. Html-in-canvas is therefore a DOM server requirement only. The
client now forwards printable physical keys as well as separate committed
text, retains drag motion/release outside the image, maps local pointer IDs
into the protocol's finite range, and drops stale connection results after a
local disconnect. The host and client monitor one another's liveness over the
private room. The loopback relay is only an opt-in test seam (`?mocknet=1&netrelay=ws://127.0.0.1:8765/`
in browsers, `YORE_NET_TEST_RELAY` natively); ordinary YoreNet relay selection
is unchanged. The native peer tests are
`scripts/native/remote-desktop-gpu.test.ts` and
`scripts/native/remote-desktop-native-pair.test.ts` and require the pinned
native Skia/RTC libraries plus the loopback relay. They cover frame transfer
and a basic desktop action; the full scene, input, recovery, and performance
matrix is still open.
On macOS, setting `YORE_RD_NATIVE_VISIBILITY_TESTS=1` also enables the native
host and viewer window minimize/restore journeys; it requires macOS
Accessibility permission for the test runner to change those windows'
minimized state.

The GPU interoperability tests now exercise control in both native/browser
directions. After separate local approval, a native client selected the Home
icon on a browser DOM host, and a browser DOM or browser Skia client opened
the Home app on a native Skia host. These assert host model/UI results, not
only received pixels. They still cover one desktop target rather than the
complete input matrix.
After protocol v2 and full body-layer capture, the three native/browser GPU
interoperability cases passed together: native Skia viewed and controlled a
browser DOM host, the native Remote Desktop app displayed that host, and a
browser DOM client viewed a native Skia host. The native app case needed to
respect the host's five-second request cooldown after the preceding test; it
also passed by itself before that test-sequencing correction. A separate
two-native-Skia-peer test passed with a 2048 × 1440 received frame.

A live DOM-client → Skia-host control test exposed that the client Canvas was
not focusable: remote pointer focus reached the host but local typing stayed
on a toolbar button. The Canvas is now a Tab stop. A remote click placed the
caret in the host's text field, one physical `z` key inserted one `z`, and
the client's explicit text-send field delivered committed Unicode text. This
does not establish IME preedit or the remaining editing/guest matrix.
Settings now distinguishes an offline YoreNet, an active screensaver,
viewing another desktop, and unavailable capture; a no-html-in-canvas DOM
browser reports `capture-unavailable` while remaining able to be a client.
Pending view requests are abortable. Disconnecting before approval now sends
a bounded cancellation to the host, closes its local prompt, and releases the
busy slot. The native-client interoperability test cancels a real browser DOM
prompt, then reconnects and receives an approved frame; a separate DOM ↔ DOM
browser check reproduced the same lifecycle and verified the host kept no
active session after cancellation.
The client Canvas now exposes committed text and provisional composition as
separate semantic input from physical keys. Browser DOM uses a focused hidden
textarea beside the canvas; browser and native Skia use their existing text
ingress. In live two-peer sessions, DOM and Skia clients each sent one physical
key and Unicode text into a DOM host's native text field without duplication.
A controlled browser composition-event check previewed a remote preedit,
cancelled it back to the exact original value, and committed it once even when
the browser delivered a trailing input event. This checks the event/protocol
path; a real OS IME session and the wider editing matrix still need coverage.
A Skia client also started a remote preedit on the DOM host; a local host click
revoked control, removed the provisional text, and left the client viewing.
Terminal testing found an input race: the client could display frame N while
the host still awaited its ACK on a separate channel, so requiring the input's
frame to equal the last ACK dropped text during frequent redraws. Protocol v2
binds input to a numbered control grant and the frames in that grant's display
geometry. Old-grant input and pre-grant/future frames are rejected; a host
resize revokes control before the new geometry is accepted. After this change,
a browser Skia client typed and executed `echo leaseok` in a browser DOM host's
Terminal, and the host printed `leaseok`.
When a host revokes control, the viewer now moves focus to its control button;
the browser Skia text peer clears an interrupted local composition on blur.
A second live v2 Skia → DOM session moved a Terminal window by its titlebar;
the host window shifted 152 × 91 logical pixels and the client received the
new frame. During an interrupted client composition, local host takeover then
blurred the Skia text peer, cleared its provisional value, and kept viewing.
The same pairing resized the host Terminal from approximately 630 × 370 to
541 × 310 logical pixels through the remote bottom-right handle.
DOM html-in-canvas capture now composites visible body-level layers over the
screen host. A live browser DOM host → browser Skia client session reproduced a
previously missing Start menu: opening it on the host advanced the client
frame and showed the full menu in the received desktop. Closing it and opening
the Run dialog also updated the client. The compositor observes menu/dialog
mutations and input changes, rasterizes DOM overlays through a temporary
layoutsubtree canvas without moving the interactive original, preserves the
taskbar stacking order, preserves live form values and scroll offsets, and
copies body-level canvas bitmaps directly. Visible body-level canvases trigger
bounded refreshes because backing-store writes do not cause DOM mutations. A
standalone capture comparison found 84,896 changed pixels exactly in the
Start menu's viewport bounds. Five captures of the 1280 × 577 host with the
full-screen vignette cost 26–34 ms each in the SwiftShader browser; broader
frame-rate and latency targets remain unmeasured.
An additional live DOM capture check created a temporary body-level canvas at
z-index 2000: its red pixel appeared in the first encoded PNG, a bitmap-only
rewrite to blue appeared in the next PNG, and the source reported two change
notifications during the intervening 250 ms. The temporary canvas was removed.
Remote pointer movement now enters and leaves retained DOM widget paths, so
hover menus work without synthetic browser events. In the same two-peer
pairing, the Skia client opened the DOM host Start menu, hovered System to
reveal its submenu, clicked Terminal, and received a new frame containing the
launched host Terminal.
The live DOM control matrix found and fixed two lifecycle faults. The browser
keyboard bridge had supplied an initial-lane plan on remote key-up; a remote
Escape raised an exception and revoked control. It now supplies that plan only
on the first down, with a down/repeat/up regression test. Separately, a Run
dialog could retire between pointer-down and pointer-up while its old remote
pointer capture remained keyed to the client pointer ID. The DOM route now
clears a retired capture before the next sample. A fresh Skia → DOM session
then remotely launched Display Settings through Run, selected the Purple
radio and restored Blue, switched tabs, and toggled the Wobbly windows
checkbox on and back off. Another session sent Escape without losing control
and changed the host Speech Settings slider from 90 to −80; the changed thumb
arrived in the client frame. Host widget state was checked after each action.
The DOM route also cancels any still-held capture when a fresh press arrives
with the same remote pointer ID. A connected Skia client right-clicked the DOM
host's Home icon; both host and received screenshots showed the same context
menu. The client then clicked Open in that menu; the host launched Home and the
resulting frame reached the client. That menu lives in an open shadow root,
which the body-layer capture now
clones with its adopted styles. A separate live browser check changed a
body-level shadow-root overlay from red to blue: the capture observer emitted
one update and the composite pixel changed from `[255, 0, 0, 255]` to
`[0, 0, 255, 255]`.
Nested canvas bitmaps in an open shadow root now trigger bounded capture
notifications even when only their backing pixels change; a live red-to-blue
test confirmed both received composite colors. In a connected DOM-host →
Skia-client session, the client screenshot pixel at `(363, 210)` changed from
`(255, 0, 0)` to `(0, 0, 255)` after a backing-only canvas rewrite. The
temporary canvas was removed. A full-screen body overlay using
`position: fixed; inset: 0` exposed a separate html-in-canvas layoutsubtree
quirk: its clone resolved to a zero-sized box and disappeared from the capture.
The capture pins such clones to their live border-box dimensions; a live
1920 × 1080 check changed pixel `(100, 100)` from the wallpaper color to red.
Five full-HD captures with a full-screen gradient took 125–194 ms end-to-end
in Headless Chromium 154 with SwiftShader, DPR 1, on a 10-core arm64 T6000
Mac and produced 1.56 MB PNGs. This is a pressure
baseline, not a pass on the 10–15 fps or latency targets.

Performance work after that baseline removes the DOM PNG encode/decode round
trip on ordinary updates. The DOM capture transfers an `ImageBitmap` to the
tile worker, which performs RGBA readback and tile comparison off the desktop
thread; PNG is encoded only for a keyframe or a large delta. A live browser
check reconstructed an exact blue overlay pixel from the worker's 65,548-byte
tile patch. Full-HD snapshot creation with a full-screen gradient fell from
125–194 ms with eager PNG to 5–34 ms before the worker step. Sustained pressure
now reduces physical stream size from 1920 × 1080 through 1440 × 810 to
960 × 540 while keeping logical input at 1920 × 1080. In a real DOM → Skia
session, separate control approval stayed active through both scale changes,
and a scaled remote click selected the host's Home icon. The client status now
states both logical desktop and stream pixel dimensions when they differ.
The host uses ACK backpressure plus the remainder of a 15 fps frame interval
instead of adding twice the capture cost as idle delay; scale changes are
hysteretic and a logical resize restores full-resolution probing. Opt-in
`yore.remoteDesktop.framesDebug=1` reports bounded host frame/ACK and client
receive/decode timings with sizes and encoding, without image or input content.
In the current full-HD SwiftShader two-peer animation fixture, 105 frames were
sent over a measured 12.46-second sampling interval at 960 × 540 (about 8.4
fps), so this still misses the provisional 10–15 fps target on that baseline.
An isolated full-resolution 1280 × 720 small-update capture and worker pass
took 64–74 ms after its initial frame; the networked target at that geometry
and 30-minute memory plateau still need verification.

A further local-only browser session used a DOM html-in-canvas host at logical
1280 × 720 and a browser Skia client over the opt-in loopback relay. The host
ran DOSBox with a visible C:\\> prompt and a 40 × 40 body-level canvas changing
color at 10 Hz; a separate password-protected YoreNet room exchanged one ping
and pong per second. Viewing approval, separate control approval, an Enter key
delivered into DOSBox, and local host takeover all worked while viewing
continued. The compositor's static overlay cache preserved a red overlay on a
repeat capture and changed its captured pixel to blue immediately after a CSS
mutation. Browser Skia's scaled CPU capture produced a 640 × 289 RGBA frame
and a PNG from the same frozen scene.

The synthetic SwiftShader fixture exposed a specific readback bottleneck:
tile comparison and deflate took single-digit milliseconds, while worker
`ImageBitmap` readback took hundreds of milliseconds. The host now switches
to CPU-readable pixels after two slow bitmap frames and transfers those pixels
to the tile worker. This improved the update rate, though GPU-to-CPU readback
on this software-rendered DOSBox scene still takes well over the provisional
50 ms host-task and 10–15 fps budgets. These are measured limitations, not a
claim about native GPU hardware. A 30-minute uninterrupted run with the guest,
animated overlay, and side-room traffic completed without a disconnect or
monitor error. At minutes 0/5/10/15/20/25/30, host process memory was
156.2/154.7/159.7/155.1/160.3/153.7/162.3 MB and client memory was
137.7/136.8/137.9/137.2/138.0/137.2/136.6 MB. The side room reached
1,946 sent and received pings. Frame cadence deteriorated late in this
SwiftShader run: the recent host capture median was 554 ms at minute 30 while
tile comparison remained 5 ms. Three subsequent disconnect/reconnect cycles
each produced a new frame after fresh local consent and left no active host
session on final disconnect. Removing the static-overlay cache's arbitrary
one-second expiry preserved exact red-to-blue style invalidation, and four
snapshots spaced over a second apart reused the unchanged overlay with 0 ms
compositor time. It did not remove the slow GPU readback; software-rendered
guest performance remains below target.
A final browser Skia → DOM app session after the frozen Skia capture change
displayed the complete 1280 × 577 host desktop at a 960 × 433 physical stream,
including its toolkit window, icons, and taskbar; the DOM viewer disconnected
cleanly afterward.
In a newly launched 1280 × 720 browser pair with no DOSBox guest, a 40 × 40
body-level canvas changing at 10 Hz produced 128 acknowledged frames in 29.45
seconds (4.35 fps) after warm-up. Host capture median/p95 were 119/501 ms at
640 × 360 stream resolution, while tile comparison median/p95 were 4/8 ms.
Directly reading a scaled copy of the html-in-canvas screen host through a
CPU-friendly canvas still took 154–493 ms, so the bottleneck is the
SwiftShader readback rather than the overlay compositor or tile codec. The
provisional ordinary-change fps and host-task budgets remain unmet on this
software-GL baseline.
A fresh Chromium host launched with real `--force-device-scale-factor=2`
(without viewport emulation) reported a 1280 × 577 logical desktop and a
2560 × 1154 html-in-canvas backing store; its page screenshot had the same
physical dimensions. The DOM composite contained a synthetic red body-level
canvas pixel at physical `(210, 210)`, and a browser Skia client received that
pixel in a 2560 × 1154 stream. After separate local control approval, a
scaled viewer click selected the host Home icon at its logical location. This
checks one real DPR-2 host → DPR-1 client pairing. A second fresh browser
Skia client launched at real DPR 2 also received the 2560 × 1154 stream and
red overlay; after a separate control grant, its scaled click selected the
host Yore Computer icon. DPR-2 host → DPR-2 client therefore passed the same
pixel and logical-input checks. The opposite DPR-1 host → DPR-2 client also
received a green body-level canvas pixel after adapting to a 640 × 289 stream,
and its remote click selected the host Home icon. Combined with earlier DPR-1
sessions, all four DPR 1/2 host-client combinations have live frame evidence;
the mixed and DPR-2 sessions have logical pointer checks. Resize and zoom
combinations remain in the full matrix.

A further production-service-worker browser DOM → DOM loopback session used an
html-in-canvas host and a client without that hosting feature. A fixed red
body-level canvas pixel arrived as exact RGBA `(207, 18, 102, 255)`. For a
whole-frame comparison, the host hashed the RGBA bytes returned by its
capture source before sending, and the client hashed the decoded bytes it
received. Thirty sampled client frames matched host SHA-256 capture hashes at
1280 × 577 logical / 640 × 289 stream pixels; after the host viewport changed,
another thirty matched at 1100 × 650 logical / 550 × 325 stream pixels. This
proves complete-frame byte equality for those delivered frames, including the
body-level canvas, across one host resize. The scene was live rather than a
frozen fixture, and browser zoom and the other scene items remain open.

In a separate browser DOM → DOM session with the real screensaver enabled, a
locally invoked Lock Screen ended an approved viewing session: the host's
screensaver became active, its sharing session became null, and the client
reported `Host ended sharing`. Dismissing the saver restored host availability;
a new viewing request required fresh local consent and received a new frame.
After a separate control approval, locking again ended the session and removed
the client's control grant. This covers lock teardown and recovery on the
loopback baseline, not compositor loss or host sleep/wake.

A separate approved browser DOM → DOM loopback session received two frames
before the host's live html-in-canvas screen canvas was detached. Capture
availability immediately became `capture-unavailable`; the host session
became null, the client reported `Host ended sharing`, and its frame count
stayed at two. This covers DOM compositor retirement during viewing. It does
not cover GPU context loss or the other host renderers.

A browser Skia host then underwent a forced WebGL context loss during an
approved DOM-client session. Capture became unavailable, sharing ended, and
the client reported `Host ended sharing`. The first restoration run exposed a
Skia redraw crash while its presentation was absent. Frame acquisition now
returns a temporary unavailable result in that state; a focused renderer test
checks that painting pauses and an explicit draw resumes it. In a clean
loopback rerun, WebGL restoration repainted the host without a crash, the
host reappeared in discovery, and a fresh viewing prompt and approval
delivered new frames. A slow first approval also exposed the client's
30-second consent wait leaving a host session after timeout; it now waits up
to two minutes and sends a correlated cancellation if that wait expires.

In another production-service-worker DOM → DOM session, the host remained
1280 × 577 while the connected client viewport changed to 1024 × 768. The
viewer canvas occupied 668 × 348 CSS pixels and contained the desktop with
vertical letterboxing. After a fresh local control grant, a mapped client
click at `(935, 236)` selected the host Home icon at `(1196, 147.5)` logical;
the selection appeared in received frame 8. An attempted real-browser zoom
shortcut did not change Chrome's zoom under agent-browser. It exposed a
separate local keyboard crash from a browser key transition with empty `key`
and `code`; the browser keyboard composition now drops that unidentifiable
transition, and replaying the shortcut left the desktop running. Actual
browser zoom was subsequently exercised through Chrome's Appearance setting:
an independent DOM client received a browser Skia host at 125% zoom, with
1536 × 864 logical bounds on a 1920 × 1080 canvas, and a remote click selected
Home in both host and client frames. In a separate connected session, changing
the host from 100% to 125% zoom kept viewing alive, published the new logical
bounds, revoked the old control grant, and delivered updated frames. Fresh
local control approval then allowed a remote Home click at the new geometry;
the selection appeared in both screenshots. A separate DOM html-in-canvas host
and DOM client then kept an approved session alive while real Chrome zoom
changed from 100% to 125%. The host settled at 1024 × 462 logical pixels on a
1280 × 578 physical canvas, and the client received that new geometry. The old
control grant cleared; after fresh local approval, a remote click selected
Home on the host and in the received frame. The host and client screenshots are
`/tmp/fresh-owl-rd-domzoom-host-selected.png` and
`/tmp/fresh-owl-rd-domzoom-client-selected.png` in this workspace session.
Exact pixel comparisons across a zoom transition remain open: adaptive
streaming changed the received frame from 960 × 434 to 640 × 289 during a
separate hash probe, so those hashes do not describe the same-sized frame.

Native Metal streaming also exposed a graphics-memory leak that isolated
capture, tile, Page-animation, and worker probes did not reproduce alone.
`vmmap` attributed the connected host's rapid RSS growth to
`IOAccelerator (graphics)` allocations. A capture-only connected run reached
about 2.0 GB after ten seconds. Wrapping the native GPU `readPixels` FFI call
in an Objective-C autorelease pool kept the same capture-only run below
800 MB at eleven seconds; a real 60-second frame stream then stayed near
762–798 MB on the host. The native capture path now transfers RGBA to the
tile worker and encodes a CPU PNG only when a keyframe or large delta needs
one. In a second 60-second native → native session on this macOS arm64 Metal
host, the client received 657 frames (about 10.7 fps) at 2048 × 1440
physical / 1024 × 720 logical pixels while the host made 94 bounded Page
edits and a side room returned 59 of 60 pings. Host RSS was 802/874/881/
883/883/885/887 MB at seconds 0/10/20/30/40/50/60, and client RSS rose
from 762 to 818 MB. After the first 20 frames, capture time was 24 ms median
and 41 ms p95; worker comparison was 15/27 ms median/p95, and all 625 sampled
ordinary frames used compressed tiles without a main-thread PNG encode. The
original initial PNG took about 83 ms on the desktop thread. Keyframes now
encode from the retained tile-worker pixels using lossless DEFLATE, with the
capture adapter as a fallback if that worker is unavailable. A production
service-worker browser probe decoded the worker PNG byte-for-byte. On a fresh
60-second native → native Metal run, all eight PNG candidates used the worker
and no native PNG fallback; the client again received 657 frames, while the
host made 93 bounded Page edits and the side room returned 59/60 pings. The
first worker PNG took 44 ms off-thread, and the local approval-to-first-frame
interval was 1,418 ms. Capture readback was 21 ms median / 36 ms p95 with a
57 ms maximum, so the strict no-main-task-over-50-ms target still needs a
host-thread trace rather than an inference from these stage timings. A GPU
test independently confirmed the new raw
readback equals the established PNG decode byte-for-byte. The optimized path
also passed a 30-minute native → native Metal soak with 2,797 bounded Page
edits, 19,499 received frames (about 10.8 fps), and 1,800/1,800 side-room
pongs. Host RSS began at 847 MB, ranged from 651 to 931 MB, and ended at
800 MB; client RSS began at 738 MB, ranged from 510 to 836 MB, and ended at
601 MB. Both peers stayed connected. Native resource counts rose from 139 to
171 on the host and 36 to 66 on the client. A follow-up two-minute
instrumented pair attributed the growth to cached `Paragraph` handles: host
66 → 70, client 16 → 18, while Fonts, SVG documents, and Paths held steady.
The taskbar clock produces one distinct text value each minute, and the
shared paragraph paint cache has a tested 256-entry soft bound. This explains
the minute-scale handle trend without evidence of an unbounded streaming
resource leak; a longer run must still demonstrate the eventual plateau.
The worker-PNG path then passed its own 30-minute native → native Metal soak:
18,640 received frames (about 10.4 fps), 2,791 bounded Page edits, and
1,799/1,799 side-room pongs. The nine PNG candidates all encoded on the tile
worker, with no capture-adapter fallback; one became the transmitted keyframe
and the other 18,639 transmitted frames used compressed tiles. Host RSS began
at 938 MB, ranged 478–949 MB, and ended at 700 MB; client RSS began at
716 MB, ranged 387–742 MB, and ended at 521 MB. The only native handle
growth was cached Paragraphs (host 66 → 98, client 16 → 46), approximately
one per minute as the taskbar clock changed. Font, SVG document, and Path
counts stayed flat. This confirms bounded RSS and uninterrupted transport
over the run, but the paragraph cache had not reached its eventual plateau.
Five additional native → native loopback journeys measured the time from the
host's local viewing-approval click to the client's first valid frame on this
same macOS machine using its shared monotonic clock. The values were
1,395/1,393/1,380/1,402/1,413 ms (median 1,395 ms, maximum 1,413 ms), below
the provisional two-second target on this baseline. This is not a
cross-machine clock comparison or evidence for browser/TURN first-frame time.

An opt-in native trace now measures the synchronous Remote Desktop draw,
Metal readback, and RGBA copy separately instead of inferring host-task cost
from the asynchronous frame interval. A two-minute native → native Metal run
at 2048 × 1440 captured 1,285 frames (about 10.7 fps) while the host made
185 Page edits and the side room returned 119/120 pongs. Draw including
readback was 20.3 ms median / 22.6 ms p95 / 46.7 ms maximum; readback alone
was 12.0/12.8/37.2 ms, and the RGBA copy was 1.2/1.4/29.2 ms. None of
these 3,855 synchronous samples exceeded 50 ms, and the native-operation
trace reported no individual operation over 50 ms. This directly covers the
native capture path during an active two-minute session; a longer trace and
other synchronous Remote Desktop callbacks remain to be measured before
claiming the entire native host-task target. Cached Paragraph handles rose
from 65 to 69 on the host during this run, consistent with the clock trend
above and still short of a live plateau demonstration.

A separate low-RTT browser DOM → DOM loopback measurement used a 1280 × 720
host and sent 40 alternating remote Home-icon and blank-desktop clicks through
the real connection. Each sample ended at the first received frame whose
Home-icon pixel-region checksum matched the target selection state; the host
model confirmed the final selected state. Client send-to-visible latency was
82 ms median, 91 ms p95, and 101 ms maximum at a 1280 × 720 stream. Resizing
the live host to 1920 × 1080 revoked the old control grant and delivered a
new full-resolution frame. After fresh viewing and control approval, sustained
pressure reduced the stream to 960 × 540 while retaining 1920 × 1080 logical
input coordinates. Another 40 alternating clicks at that scale measured
86 ms median, 99 ms p95, and 111 ms maximum. These measurements start at the
connection's pointer send call; they do not include physical client input or
the initial approval-to-first-frame interval.

A follow-up physical-client measurement used two independent HeadlessChrome
155 browsers on Darwin arm64 with SwiftShader, a local YoreNet signaling relay,
and DPR 1. The agent-browser driver made trusted pointer presses in the client
Canvas, alternating Home selection and a blank-desktop press. Timing began at
pointer release for the icon (its activation point) or pointer down for the
background (its outside-press point), and ended when the received Canvas's
Home-region pixels changed. Every sample changed pixels, with the host model
returning to unselected and control still granted. At 1280 × 577 logical and
physical stream size, 40 trials measured 92 ms median, 301 ms p95, and 882 ms
maximum. At 1280 × 720 logical size, 40 trials measured 89 ms median, 144 ms
p95, and 474 ms maximum; capture pressure changed the physical stream from
1280 × 720 for the first ten samples to 960 × 540 for the remaining thirty.
At 1920 × 1080 logical size and a 960 × 540 physical stream, 40 trials
measured 129 ms median, 448 ms p95, and 560 ms maximum. The larger baseline
misses the provisional 150 ms p95 target despite downscaling, and the mixed
resolution 1280 × 720 run does not prove that target at full physical size.
The raw sample arrays were saved to temporary files under `/tmp/fresh-owl-rd-physical-client-*.json`.

An opt-in host frame trace during a further 1920 × 1080 run located the long
tail before transport: 12 fallback frames spent a median 273 ms and up to
443 ms in capture, with tile comparison at 6–11 ms and frame ACKs at 7 ms or
less. A browser long-task observer recorded twelve host tasks, maximum 443 ms.
The `getImageData` call on the fallback's 960 × 540 readback canvas alone
took 187–798 ms in a six-click diagnostic. Forcing the existing bitmap-worker
path in that local session removed the main-thread readback, but twelve frames
then spent a median 642 ms and up to 1,034 ms in worker comparison/readback;
client latency worsened. This is an unresolved software-GL capture bottleneck,
not evidence that adaptive scaling or the worker path already meets the
performance gate.

Two further local 1920 × 1080 browser Skia probes tested alternatives on live
Clock repaints. At a 960 × 540 readback size, eight synchronous 2D captures
took 294–1,211 ms, while eight `VideoFrame.copyTo` captures took 366–528 ms;
the latter still produced corresponding long browser tasks. Direct WebGL
framebuffer pixels matched the presented canvas at full scale; a half-size
WebGL blit differed from the 2D scaler by at most one color level on 19,093
of 518,400 pixels. A pixel-buffer/fence readback returned quickly from
`readPixels`, but live `getBufferSubData` calls blocked for up to 2,220 ms and
completed frames in 305–3,517 ms. Neither path fixes this SwiftShader
baseline, and no replacement was shipped from these probes.

Two production-service-worker DOM browsers on distinct local web origins
(`http://127.0.0.1:8001` and `http://127.0.0.1:8002`) also completed discovery,
fresh viewing approval, and frame delivery over the separate loopback YoreNet
relay. After a separate control grant, a click from the second origin selected
the host's Home icon and the received frame displayed that selection. This
checks cross-port origins with real independent browser profiles; a non-loopback
TURN route remains untested.
The PR preview at `/pr-1905/` booted a full DOM desktop under its scoped
service worker and displayed build `849955d1` in a read-only browser smoke
check. A subsequent two-peer acceptance run on deployed build `f2676a05`
used isolated `PerfHost` (browser Skia), `PerfDomHost` (DOM html-in-canvas),
and `PerfClient` (DOM viewer) browser profiles at that subpath. Each host had
three connected public signaling relays and was discovered by the viewer.
After separate local viewing and control approvals for each host, the client
received live frames and selected the host's Home icon by remote click; the
selection appeared in both host and received screenshots. The two host
sessions occupied independent document tabs in the same client window. Evidence
is `/tmp/fresh-owl-rd-preview-{host,client}-clicked.png` and
`/tmp/fresh-owl-rd-preview-dom{host,-client}-clicked.png` in this workspace
session. `mocknet=1` bypassed the reachability probe, but discovery, consent,
frames, and input used real public signaling relays and WebRTC peers. This does
not establish whether ICE selected a direct or TURN path. The later Wrench
client build `ddb0d454` also passed a fresh deployed-subpath two-peer run:
the DOM client discovered a synthetic Skia host, received approved live frames,
gained a separate local control approval, and selected Home remotely. Host and
received screenshots show the selection at
`/tmp/fresh-owl-rd-wap-preview-{host,client}-clicked.png`. Disconnect removed
the tab and restored the full-height empty layout with its dock divider and
blank status bar; the before/after client screenshots are
`/tmp/fresh-owl-rd-wap-preview-{empty,disconnected}.png`.
A further deployed Wrench-client run opened independent DOM html-in-canvas and
browser Skia hosts in two document tabs. Switching tabs presented each host's
live frame and its own window-level status. Closing the DOM tab ended that
host's session while the Skia host remained connected; closing the final tab
ended the Skia session and restored the full-height empty document area with a
blank status bar. Screenshots are
`/tmp/fresh-owl-rd-wap-multi-{both-tabs,dom-selected,closed}.png`.
A separate relay-only ICE probe on the deployed preview wrapped the browser
peer-connection constructor before the Remote Desktop rooms opened. Both
isolated peers reported `iceTransportPolicy: "relay"` with the configured
TURN servers, but neither gathered a relay candidate; discovery could not
complete. Direct TCP connection attempts to the configured TURN host on ports
80 and 443 timed out from this workspace. This is an environment/endpoint
reachability result, not a passing forced-TURN session or proof of a protocol
failure. A later DNS check found `openrelay.metered.ca` has no A record on the
local resolver and resolves to documentation-only `192.0.2.1` through
Cloudflare DNS. Metered's current `global.relay.metered.ca` responds on 80/443,
but the old public credential did not allocate there. The dead built-in TURN
fallback has therefore been replaced by a user-supplied relay in Settings →
YoreNet, injected into all new rooms. This is a system-wide fallback for
restricted networks, including Remote Shell's YoreNet sessions; ordinary
direct peer connections still use Trystero's STUN servers and browser ICE.
The relay-only release gate still needs a real provider account and a public
two-peer acceptance run.
A subsequent loopback forced-TURN test used disposable coturn
4.18.0_2 on `127.0.0.1:34789` and a separate local Nostr signaling relay.
The DOM html-in-canvas host and an independent DOM viewer browser each forced
`iceTransportPolicy: "relay"` with that TURN server before joining their
Remote Desktop rooms. The viewer discovered the host, obtained separate local
viewing and control approvals, received seven 1280 × 577 frames, and sent a
Home-icon click that selected Home on the host. The nominated, succeeded
WebRTC candidate pair reported both local and remote candidate types as
`relay` on coturn allocation ports 50008 and 50001; by the post-click check it
had transferred 198,662 bytes toward the viewer and 27,240 bytes outward.
The viewer closed and the host reported no active session and sharing disabled.
This proves a real TURN-relayed data path for the local browser pair, not
reachability or latency of the configured public Metered endpoint across
networks. The cross-network/public-TURN acceptance remains open.

The new Settings → YoreNet override then passed its own real two-browser
acceptance run. Independent browser Skia host and DOM viewer profiles each
saved `turn:127.0.0.1:34790?transport=udp` with disposable coturn credentials;
the test-only WebRTC wrapper forced `iceTransportPolicy: "relay"` without
replacing the application's `iceServers`. New peer connections showed the
user-configured TURN URL, and a separate loopback Nostr relay carried
signaling. The viewer discovered the host, received frames after local viewing
approval, gained control after a second approval, and selected Home on the
host through a remote click. Both host and received screenshots show the
selection (`/tmp/rd-custom-turn-{host,client}-click.png`). The nominated data
pair was succeeded `relay/relay` with 1,794,242 received bytes after the
click. This verifies central configuration and image/input delivery over a
TURN data path, while public-provider reachability remains open.

An impaired loopback TURN run on 2026-10-21 put a UDP proxy between the two
browser peers and coturn, with the WebRTC nominated pair confirmed as
`relay/relay`. With 150 ms of added delay in each direction and a 250 kB/s
per-direction cap, a DOM html-in-canvas host still delivered frames, granted
control after local approval, and accepted a remote Home click. At 5% packet
loss one run closed viewing after an incomplete frame reached the old 10-second
assembly deadline, even though ICE remained connected; another 5% run and a
10% run delivered new frames, with a 38,135-byte, three-part frame taking
7.5 seconds to assemble and 15.3 seconds to acknowledge. A two-second complete
UDP blackout retained viewing and resumed frames. A five-second blackout
retained viewing in one run but revoked control, and the viewer needed a fresh
host approval to regain it; a prior approximately 4.5-second outage ended the
session, so short-outage survival is not yet deterministic. The client now
waits up to 20 seconds for an incomplete multipart frame, then revokes control,
requests a fresh keyframe, and ignores late parts from the discarded frame.
A focused test verifies that recovery without closing the view. These results
cover loopback impairment, not cross-network reachability or a guaranteed
survival duration for an ICE/UDP outage.

After the fix, a second browser pair used a Skia host and DOM client through
the same forced relay/relay TURN path. The client received 85 traced frames at
10% UDP loss, 150 ms added delay each way, and a 250 kB/s cap. It gained
control after local approval and a trusted remote blank-desktop click cleared
the host's selected Home icon; both host and viewer screenshots showed the
result. A 34,563-byte, three-part frame took 3.7 seconds to assemble and
19.4 seconds from host send start to ACK, remaining below the 20-second client
assembly and 30-second host ACK deadlines. No client resync or close occurred
in that run; it covered impaired throughput but did not exercise timeout resync.

A subsequent selective-fault run exercised that path on a real forced-TURN
Skia-host → DOM-client pair. The loopback UDP proxy withheld downstream
datagrams of 600 bytes or more immediately after the client received the
first 16,384-byte part of a three-part frame, while small ICE and liveness
packets remained eligible. The first attempt exposed a deadline conflict:
the client closed for ten unanswered heartbeat probes about eleven seconds
after the first part, before its 20-second frame timeout could resync. The
client now permits up to 35 unanswered probes while a frame is assembling or
a resync is pending, still revokes control after four unanswered probes, and
resets the probe count after every presented frame. On the repeat, frame 140
timed out after 20.003 seconds with one of three parts; the client sent one
resync for presented frame 139 and stayed connected in view-only mode. The
proxy restored the large datagrams after 21 seconds, and frame 141 arrived as
a fresh 32,361-byte PNG keyframe. Subsequent frames continued, the host
reported `control: false`, and a new control request required fresh local
approval. After approval, a remote click selected Home on the host. This
closes the live incomplete-frame resync check for a loopback relay, while
cross-network TURN and repeatable ICE-outage recovery remain open.

A local DOM html-in-canvas host and independent DOM client then tested the
host's protected sharing controls through a real approved session. After
separate viewing and control consent, a remote click on Settings → YoreNet →
Remote Desktop → Enabled left the saved preference `1` and the live control
grant intact. A remote click on Stop current session also left sharing active;
a physical host click on that same button ended the session while preserving
the enabled preference. The input binding now scopes synchronous callbacks
to their remote source, and the host setting/Stop/Revoke operations reject
that source. During setup, a physical tab click exposed an html-in-canvas hit
bug: the desktop root's inline `pointer-events: auto` overrode the generic
window-host CSS. The DOM renderer now gives the permanent desktop hit layer a
scoped `pointer-events: none !important`; a clean reload confirmed the
computed value was `none` and a physical click selected the tab. This covers
these controls on the DOM host, not every permission surface or native host.
A separate clean html-in-canvas browser also double-clicked the Home desktop
icon and opened its complete window, confirming the desktop layer still lets
interactive icon children receive local input.
An opt-in two-native-Skia-peer run repeated the protected-control check after
remote Page text, selection, undo, and preedit/cancel: remote clicks opened the
host's Settings tab but could neither disable persistent Remote Desktop
sharing nor activate Stop current session. Both peers observed that the
control grant remained in place before the host's subsequent physical click
revoked it. This extends the protected setting/Stop evidence to a native host;
other permission surfaces still need coverage.
An opt-in native → native guest-input journey now opens DOSBox on the host,
uses the approved remote pointer to focus its worker Canvas, and sends a
physical key sequence including a held Shift modifier and Enter. DOSBox
reported output redirection, and the host VFS contained `/Home/Library/DOS/A.TXT`
with the expected `echo hi` CRLF bytes `[104, 105, 13, 10]`. A received
frame showed the command and guest prompt. Opt-in browser DOM → native Skia
and browser Skia → native Skia tests then repeated the approved pointer and
physical key sequence through the real connection; DOSBox reported
redirection and the native host read the same exact four VFS bytes. Native
Skia client → browser DOM html-in-canvas and browser Skia host tests also
passed: each host's DOSBox Canvas accepted the remote pointer and physical
keys, and its VFS contained the expected four bytes. The DOM host run
included an earlier canceled viewing request followed by fresh consent.
These tests cover guest pointer/key delivery in every browser/native
direction; pointer-lock content remains open.
A host pointer-lock request is now refused while a remote control lease is
active, and any existing host pointer lock is released when control begins.
The DOM Canvas, browser Skia, and native Skia host adapters use the same
lease-state seam, including requests issued later by asynchronous guest
callbacks. A focused DOM Canvas test covers lock release, refusal during
control, and restoration after control ends. In an approved local DOM-host →
DOM-client session, a synthetic Canvas request reached the host adapter before
control, was refused during control without locking the host browser, and
reached the adapter again after the viewer released control. This prevents a
remote guest from capturing the host's physical pointer; forwarding true
relative pointer-lock input to the viewer remains an open capability gate.

Validation in this worktree: `bun run lint`, `bun run format:check`,
`bun run typecheck`, and `bun run test` pass. The complete test command must
run with loopback binding permitted because an existing native asset test
starts an ephemeral local server. A fresh pinned native Skia build
passes the ten `scripts/native/desktop.test.ts` tests with
`YORE_SKIA_GPU_TESTS=1`, including the production Remote Desktop PNG decoder.
Browser worker checks under the production service worker confirmed PNG decode
and exact deflated tile reconstruction. The latest four-shard `bun run test`
completed with 11,652 passes, 109 opt-in skips, and no failures. Lint,
format, typecheck, and `git diff --check` also passed. The separate GPU
interoperability checks passed
all three cases against the loopback relay after the bitmap-worker changes.
Final opt-in GPU regressions passed both browser-host variants (three cases
each): native Skia received and decoded browser DOM and browser Skia frames,
the native Remote Desktop app displayed each host, and browser Skia/DOM clients
viewed a native Skia host. A separate two-native-Skia-peer test passed with a
2048 × 1440 approved frame. That native-peer journey now also grants control,
opens the host's Home app, inserts Unicode text into a host Page document,
selects its Japanese word with Option+Shift+Left, undoes it with Cmd+Z, and
starts and cancels a remote preedit without committing text. A local host click
then revokes control while viewing stays connected. A separate native
viewer-app journey drives its Canvas through SDL text-editing and text-input
events. The native host sees provisional Japanese text without a document edit,
one committed `日本` insertion, and a later empty editing event that cancels a
second composition without inserting text. The viewer maps that empty preedit
to explicit composition cancellation. This covers the SDL event path but does
not exercise a physical macOS input method or candidate UI. These focused
tests do not cover the full scene, input, adverse-network, or performance matrix
below.

An opt-in two-native-peer signaling-flap journey starts a dedicated loopback
Nostr relay, waits for an approved frame, closes all relay sockets, and refuses
new signaling connections. The existing WebRTC session still grants control
and delivers pointer, Unicode text, selection, undo, and preedit/cancel input.
After the relay resumes, a second viewing request receives fresh local consent
and a new frame. This proves signaling-outage continuity and recovery on the
loopback baseline; it does not simulate TURN relay failure or packet loss on
the established WebRTC data path.

A headless session test now stalls a second frame's PNG decoder after the
viewer has received a control grant. The viewer's five-second decode deadline
closes the session, releases control, and ignores the late decoded result;
it no longer depends on the host's 30-second frame-ACK timeout for this case.
This covers an unresolved asynchronous decoder, not a blocked browser main
thread or a real transport stall.

Two further local DOM html-in-canvas → DOM real-peer interruptions exercised
host authority under a stalled client. A seven-second client browser
main-thread block stopped its heartbeats; the host revoked control while
viewing stayed open, and the resumed client showed control false. A new
control request opened a fresh local host prompt; denying it kept the session
view-only. In the same peer pair, a seven-second client-side data-channel send
gate dropped eight outgoing sends. The host again revoked control without
ending viewing; after restoring sends, a host Home launch delivered five more
frames, and client close cleared the host session. This tests the real peer
state machine with a deliberately stalled send seam, not a failed ICE/UDP
path. Chromium's DevTools offline switch left an established data channel
alive and therefore did not provide a data-path flap test.
Another local DOM html-in-canvas host and independent DOM client run closed
the client's two connected `RTCPeerConnection` objects after a separately
approved control grant. The host ended its session; by the next check at
7.4 seconds the client reported `Host disconnected` and its control grant
was false. Reopening discovery found the host again, but connecting opened a
fresh local viewing prompt. After approval the client received 18 frames and
both sides showed viewing without control. This exercises real WebRTC
connection closure and fresh-consent recovery, not a temporary ICE/UDP flap
on a surviving peer connection.
The same local DOM host/client pair exposed a blank-desktop input gap: a
remote Home-icon press selected Home, but a remote press on empty desktop
pixels did not clear selection because retained hit testing returned no widget
and skipped the shared outside-press route. The DOM adapter now reports an
admitted background press with an empty widget path, matching the physical
document press policy. After reloading the host, a trusted browser pointer
press in the viewer selected Home and a second trusted press on blank pixels
cleared it while the control grant remained active. The received client frame
showed the unselected desktop and the host debug trace recorded the background
press. This also restores the shared route used to dismiss menus and popups;
those individual surfaces still need broader scene-matrix verification.
The physical-client run also found that one hover move per click was rejected
by the host protocol: the Canvas forwarded Chromium's `button = -1` marker for
"no changed button," while the local DOM and Skia adapters already omit that
optional field. The Remote Desktop viewer now omits negative button values.
After reloading both peers, a trusted hover move was accepted with zero
rejections; a subsequent icon and background click toggled the host's Home
selection and all six pointer samples were accepted without a rejection.

Client-window suspension now releases every control lease without ending
viewing. It also cancels a control request still awaiting the host's local
consent; the host clears that request's pending state even though withdrawing
the dialog intentionally leaves its promise unsettled. A two-browser DOM
session verified both paths: minimizing during a pending request dismissed
the host sheet, restoring permitted a fresh request and local approval, and
minimizing or hiding the controlling client changed the host's session from
`control: true` to `control: false` while the viewing session remained live.
Restoring the minimized viewer showed the existing tab in view-only mode.
The browser Skia client also displayed the approved DOM host frame, gained
control after local approval, and revoked control on minimize while retaining
the viewing connection.
The same release path now observes the client's browser/native window
lifecycle. In a two-browser DOM session, switching the client to another real
browser tab revoked control while viewing remained live. Switching away during a pending
control request dismissed the host's consent sheet; returning to the client
tab allowed a fresh request. Native desktop-hidden events use the same
lifecycle signal, though that path still needs a live native sleep/wake test.
Hosting now withdraws while the browser tab or native desktop window is hidden,
closing any active viewing/control session and aborting pending consent. A live
two-browser DOM run showed the controlling client's tab return to its empty
state with "Host ended sharing" and the host disappear from discovery. On
restore, the host advertised again and a new request required fresh viewing
approval. Hiding the host during that new pending request exposed a client
wait that survived the withdrawal; the directory now rejects pending requests
on host withdrawal, peer departure, or advertisement expiry. Repeating the
same tab-hide sequence closed the pending client tab promptly with "Remote
host is no longer available". An opt-in two-peer native Metal acceptance run
then minimized the host's actual macOS window during an approved control
session. The client lost control and its viewing session, host discovery
withdrew, and restoring the window required a fresh viewing approval before
the next frame. The native peer can observe either the explicit close message
or peer departure first; both end the session. This covers actual OS window
minimization and restoration; system sleep/wake still needs direct testing.
An opt-in two-native-peer viewer test now minimizes the actual macOS window
running the Remote Desktop app. The host retains its viewing session while
control is revoked, the minimized viewer switches to view-only status, and
restoration requires a new control request and local host approval. The test
also confirms that the original tab remains available through minimization.

### Real-GPU performance baseline (October 22, 2026)

§12 asks for results published separately for software GL and a native GPU.
Every browser number above used SwiftShader. The same measurements on an Apple
M1 Pro with Chromium's ANGLE Metal renderer (headless, no SwiftShader flags;
DOM html-in-canvas host at 1920 × 1080 logical, DPR 1, loopback YoreNet relay)
meet each provisional target:

| Target (§12) | Real-GPU result |
| --- | --- |
| First frame within 2 s of approval | 356, 363 and 383 ms in three browser trials (upper bounds: they include the browser driver's click latency); native Metal 1,380–1,413 ms |
| Under 150 ms p95 input-to-visible on a low-RTT LAN | 40/40 remote clicks changed the received Home-icon region; median 80 ms, p95 91 ms, max 101 ms, every frame at the full 1920 × 1080 stream |
| Useful 10–15 fps during ordinary changes | A 60 Hz canvas inside a real window reached 15.1 captured and 14.7 received frames per second over 15 s, the 15 fps pacing cap, at full resolution; host processing was 23 ms median and 26 ms p95 |
| No Remote Desktop task over 50 ms on the main thread | A `longtask` observer on the host saw zero entries over 50 ms through the click run and the animation run |

The first fps attempt measured 9.6 fps with a canvas appended directly to
`document.body`. That figure was the fixture, not the stream: body-level
canvases write bitmaps without a DOM mutation or screen-host paint, so the
compositor deliberately polls them at 10 Hz. A canvas inside a window paints the
screen host and reached the cap. Separately, frame pacing now measures the
15 fps interval from capture start rather than after the previous ACK, so a
high-RTT link no longer adds its round trip on top of the pacing delay.

The SwiftShader results (448 ms p95 physical-client latency at 1920 × 1080,
4.35 fps on an ordinary animation) remain the documented software-GL floor:
GPU-to-CPU readback, not Remote Desktop code, dominates there.

### Phase 7 software extensions (December 2026)

Capability-negotiated Phase 7 extensions are implemented on top of protocol v3
without breaking baseline v3 interoperability (all extensions are opt-in and
advertised via the private session `"caps"` channel after signed session binding):

- **Multiple simultaneous viewers & single-controller arbitration:** `server.ts`
  manages a bounded multi-viewer pool (`remoteDesktopMaxViewers`, default `4`,
  clamped `1..8`, protected from remote input modification). Each viewer has its
  own private room, signed binding, tile encoder, ACK pacing, and capture-pressure
  scale while sharing host capture, clipboard, and audio subscriptions. At most
  one viewer holds control at a time: approving control for another viewer
  synchronously revokes and cancels the prior controller's lease before granting
  a fresh lease; local host input revokes whichever viewer holds control while
  leaving all viewers connected. `activeRemoteDesktopSessions()`, targeted
  `stopRemoteDesktopSession(sid?)` / `revokeRemoteDesktopControl(sid?)`, Settings,
  and the Sharing tray reflect all active viewers.
- **Policy-gated bidirectional clipboard sync:** Controlled by
  `remoteDesktopClipboardSync` (`"off" | "host-to-client" | "client-to-host" | "bidirectional"`,
  default `"off"`, protected from remote modification). Uses the `"clip"` channel
  with a 64 KiB UTF-8 payload bound, monotonic sequence numbers, rate limiting,
  and echo suppression (`onClipboardCopied` / `rememberCopiedSilent`). Host-to-viewer
  sync forwards explicit host desktop copies only; viewer-to-host writes require
  an active control grant and never bounce back to the sender.
- **Virtual displays / guest resize:** Controlled by `remoteDesktopAllowResize`
  (default `false`, protected from remote modification) and negotiated on the
  `"resize"` channel with `[320..4096] × [240..4096]` and `MAX_PIXELS` bounds.
  Browser Skia (`browser-skia-desktop.ts`) and Native Skia (`scripts/native/desktop.ts`)
  expose `DesktopCaptureSource.supportsResize` / `resize()` / `resetDisplay()`;
  DOM tabs omit it and advertise `resize: false`. An accepted resize from the
  controlling viewer invalidates the old lease during the geometry transition,
  delivers a full keyframe at the new logical dimensions to all viewers, and
  re-arms a fresh control lease generation once the initiating viewer ACKs that
  frame. Disconnecting the final viewer restores the host's original display size.
- **Pointer-lock relative-motion forwarding:** Controlled by
  `remoteDesktopAllowPointerLock` (default `true`, protected from remote
  modification) and negotiated on `"ptrlock"`. When a controlling viewer
  advertises `"pointer-lock"`, DOM (`DomCanvasSurface`), Browser Skia, and Native
  Skia pointer-lock hosts delegate host Canvas `request-pointer-lock` calls
  through `remoteDesktopPointerLockDelegate()` to the viewer without locking the
  host's physical pointer. `RemoteDesktopSurface` requests pointer lock on its
  Canvas, forwards `movementX`/`movementY` even when locked or outside letterbox
  bounds, and releases pointer lock cleanly on Escape, control revocation, or
  disconnect. When no delegate is active (or policy is off), host pointer-lock
  requests remain refused while under remote control.
- **Audio forwarding:** Controlled by `remoteDesktopAudioEnabled` (default
  `false`, protected from remote modification). `sdk/platform/desktop-audio-tap.ts`
  provides a zero-overhead PCM tap hooked into `sdk/platform/audio.ts` that
  converts planar Float32 output into bounded interleaved 16-bit PCM chunks
  (`<= 4096` frames, 8–48 kHz, mono/stereo) and streams them best-effort over
  byte channel `"audio"` without blocking frames or input; viewers play them
  through `createUntappedPcmStream()` when unmuted.
- **Video codec hooks:** `sdk/platform/desktop-video-codec.ts` adds a
  dependency-free codec hook registry (`registerDesktopVideoCodec`,
  `negotiateDesktopVideoCodec`) and optional `encoding: "video"` frame metadata
  (`codec`, `keyframe`) validated in `parseFrameMeta()`. Negotiated codecs encode
  and decode frames with automatic resync and seamless fallback to baseline
  lossless `tiles-deflate` / `tiles` / `png` when unavailable or on error.

## Release status

The attended server and client are implemented and verified across DOM
html-in-canvas, browser Skia and native Skia, in every host/client pairing,
with the real-GPU DOM-host baseline above, over direct and relay-only WebRTC, and through the
interruption, resize, zoom, lock, context-loss, guest-input and 30-minute
soak cases recorded above. The Phase 7 software extensions (multi-viewer fan-out
and single-controller arbitration, policy-gated clipboard sync, virtual display /
guest resize negotiation, pointer-lock relative-motion forwarding, PCM audio
forwarding, and extensible video codec hooks) are implemented and covered by
unit, protocol, and multi-client host integration tests. The four repository
gates and the opt-in native GPU journeys pass.

The remaining items cannot be exercised from this workspace. Each needs
specific hardware, a second network, a provider credential or a person at the
keyboard. They are follow-ups, not known defects:

| Follow-up | Why it needs more than this workspace | Test to run |
| --- | --- | --- |
| Public cross-network TURN | Needs a provider credential (Metered, Cloudflare) and peers on two networks; local coturn relay-only already passed with the Settings → YoreNet TURN entry | Configure the provider in Settings → YoreNet on two machines on different networks, force `iceTransportPolicy: "relay"`, repeat the view/control/click journey and record `relay/relay` stats |
| High RTT/loss outside loopback | Loopback impairment (150 ms each way, 250 kB/s, 5–10% loss, 2–5 s blackouts) passed; real cellular/Wi-Fi flaps need real links | Run the click and soak journeys across a tethered or throttled link and toggle Wi-Fi mid-session |
| Physical OS IME candidate UI | SDL and browser composition events (preedit, commit, cancel) pass end to end; the OS candidate window needs a human with an input method | Type Japanese with the macOS Kotoeri IME in DOM, browser Skia and native viewers against each host |
| Native sleep/wake | Window minimize/restore on both native peers passed; suspending the machine would end this workspace's session | Sleep and wake a native host and a native viewer mid-session; expect control revoked and fresh consent required |
| Native GPU device loss | Browser Skia WebGL context loss passed; Metal device loss cannot be forced from a test | Unplug an external GPU or trigger a Metal device removal during a native host session |
| Longer native paragraph-cache plateau | The cache has a tested bound and grows one entry a minute with the taskbar clock; the cap is reached only after hours | Run the native soak for longer than the cache cap's worth of minutes and confirm the handle count levels off |
| Live pointer-lock game validation | Relative-motion pointer-lock forwarding (`ptrlock`) is implemented and verified across DOM/Skia adapters and protocol/integration tests; interactive 3D game play needs a headed session with physical mouse hardware | Launch ClassiCube in a live two-peer session with pointer-lock forwarding enabled and confirm smooth 360° camera look and Escape release |

None of these needs another renderer fallback or a test-only app workaround.
The detailed checklist below defines each gate.

The design baseline below was written against repository revision `588fd8539`
on 2026-10-17. Module names and API sketches describe the intended complete
system; the implementation status above records what this worktree currently
contains.

## 1. Recommended design

Build an attended Remote Desktop service that shares the running Yore desktop, and a toolkit Remote Desktop app that displays and controls it. The host remains authoritative for applications, files, layout, focus, and permissions. The client receives pixels and sends bounded input values. A DOM server must work with a Skia client and vice versa; matching renderer versions, widget trees, or installed applications must not be required.

Use YoreNet Rooms for authenticated session negotiation, input, and an initial lossless tile stream. Keep capture and presentation behind platform contracts. Use the existing shared desktop input router, extending DOM's coordinate-driven realization and shared text ingress where necessary. Do not implement input by broadcasting synthetic browser events.

The baseline capture paths are:

- **DOM in a browser:** require the existing html-in-canvas compositor and capture its completed desktop bitmap. DOM hosting is unavailable when nested canvas hosting is unsupported or inactive. There is no tab-capture fallback.
- **Skia in a browser:** capture the existing composed desktop through the Skia frame/presentation seam.
- **Skia on native:** capture that same composed desktop before its acquired frame is released; use data channels so native media-track support is not a prerequisite.

Start with pixels rather than scene replication. A second rendering of retained widgets would have to reproduce live editor state, guest surfaces, video, embedded documents, effects, fonts, and native controls. It could look plausible while omitting content. Pixels preserve the host's actual desktop and allow independent client renderers. RDP/VNC compatibility can be a later gateway; neither is necessary for a Yore-to-Yore first release.

## 2. Scope and completion criteria

The first release shares one existing Yore desktop session, including the currently visible workspace, desktop picture, icons, taskbar, windows, menus, tooltips, dialogs, and guest/app surfaces that the host itself can render. It does not create a second login, run applications on the client, or control the surrounding operating system or browser chrome.

Required functionality:

- Explicit enable/disable in Settings → YoreNet → Sharing; disabled by default.
- Discovery of enabled hosts and an invite route anchored to the host public key.
- Host approval for viewing; a separate grant for control, with immediate local revocation.
- One connected viewer/controller per host initially. A client may open several independent connection windows.
- Mouse move, buttons, drag, wheel, context menus, keyboard shortcuts, ordinary text, and IME composition through the existing semantic input/editing systems.
- Fit-to-window and 1:1 display, correct pointer mapping, host resize/DPR handling, and visible connection status.
- Full cleanup on disconnect, capture loss, disable, lock, logout, app quit, and desktop teardown.
- All four browser renderer pairings, with html-in-canvas active on DOM servers; native Skia interoperability is a required subsequent milestone before calling the feature host-complete. A DOM client only displays received pixels and does not require html-in-canvas.

Defer audio, microphone/camera redirection, automatic clipboard synchronization, file transfer, multiple viewers, multiple monitors, virtual displays, unattended startup, OS login control, and RDP/VNC compatibility. Explicit text paste is included as input; it does not authorize reading either machine's clipboard automatically. Pointer-lock games and embedded content that needs a new generic input contract are separately capability-gated and listed in acceptance results.

“Works for both renderers” means each renderer can both serve and view a real session. A screenshot, a successful handshake, or a Skia-only demo is not completion. Existing host rendering gaps are inherited and must be reported; this project must not invent Remote Desktop-specific app workarounds.

## 3. Existing foundations and actual gaps

| Area | Existing implementation | Work required |
| --- | --- | --- |
| YoreNet | `sdk/system/yorenet.ts`, `sdk/system/yorenet/internal/fabric.ts` own online state, probes, TURN, instrumentation | Reuse lifecycle and configuration; no separate relay service or app-specific TURN logic |
| Program networking | `sdk/net/rooms.ts`: JSON channels, byte channels, announcements, join/leave | Add observable bounded send completion/pressure; current `send()` returns `void` and discards the underlying result |
| Native networking | `sdk/platform/native/rtc/peer-connection.ts` provides data channels over libdatachannel | Media tracks, transceivers, `getStats`, and `restartIce` are explicitly absent; baseline must not require them |
| Identity | `sdk/system/identity/internal/keys.ts`; signed peer binding in `sdk/system/neighbors/internal/hello.ts` | Domain-separated Remote Desktop proofs binding identity to room, peer, request, and challenge |
| Existing remote service | `sdk/system/shell-server/internal/{bootstrap,lobby,p2p-host,sessions}.ts` | Reuse service/settings/lifecycle conventions, not the shell protocol's trust model verbatim |
| Sharing settings | `sdk/system/sharing.ts`, `apps/settings-yorenet/` | Remote Desktop policy/status and program permissions; advertising is distinct from actively capturing |
| Skia frames | `sdk/platform/renderer/skia-desktop-environment.ts`: `postDraw`, frame receipts, geometry, acquired-frame lifetime | Add an owned capture subscription/pipeline at composition time; snapshot only while receipt is current |
| DOM composition | `sdk/platform/renderer/dom/compositor.ts`: `screenHost()`, `captureDesktopHost()`, paint infrastructure | Require active nested canvas hosting; add post-composite subscription and verify full-scene completeness |
| Shared input | `sdk/system/windows/internal/desktop-input-router.ts`, `sdk/platform/desktop-input-routing.ts` | Admission/lease integration, source ownership, text ingress, and DOM remote realization |
| DOM local input | `sdk/platform/renderer/dom/browser-desktop-input.ts`, `shell/bootstrap-ui.ts` | Currently admits a browser-selected native target, then lets the real event continue. It is not a coordinate-driven remote input executor |
| Skia input | `shell/bootstrap-canvas-ui.ts`, Skia `inputRoots`, keyboard ingress | Reuse coordinate routing; integrate remote authority without a competing focus or key-state owner |
| Client pixels | `sdk/gui/canvas-surface.ts`, Canvas pixel blits and worker surfaces | Reuse for initial display; add only narrowly justified frame-presentation support if profiling requires it |
| Text editing | `sdk/platform/renderer/editing-contract.ts` and shared editing sessions | Route committed text/preedit into the current authorized focus session, with exact cancellation and no duplicate key insertion |

Keep public APIs DOM-free. Apps import public `sdk/gui`, `sdk/net`, and `sdk/system` modules only. Platform adapters never import services or know the Remote Desktop app's identity. The shell composition roots bind renderer/host mechanisms to the service; shared services must not import `renderer/dom/`.

## 4. Ownership and module structure

```mermaid
flowchart LR
  subgraph Host[Host desktop]
    Capture[DOM html-in-canvas / Skia capture]
    Server[Remote Desktop service]
    Authority[Shared input authority and router]
    UI[Host applications and desktop]
    UI --> Capture
    Capture -->|Completed frames| Server
    Server -->|Authorized input| Authority
    Authority --> UI
  end
  Transport[YoreNet Rooms: control, input, frame bytes]
  subgraph Client[Client desktop]
    Session[Client session and frame worker]
    Viewer[Toolkit viewer: DOM or Skia]
    Session -->|Presented pixels| Viewer
    Viewer -->|Input values| Session
  end
  Server <-->|Authenticated private session| Transport
  Transport <--> Session
```

Proposed responsibilities:

| Module | Responsibility |
| --- | --- |
| `sdk/system/remote-desktop.ts` | Public host policy, enabled/availability status, and viewer-activity guard |
| `sdk/system/remote-desktop/internal/` | Configuration, invitation tokens, and capture-pressure policy |
| `sdk/net/remote-desktop-host.ts` | Public host session status, invitation, control revoke, stop, and lifecycle operations |
| `sdk/net/remote-desktop.ts` | Client-owned connection object: connect, status, input, frames, disconnect; abortable and disposable |
| `sdk/net/remote-desktop/internal/` | Authenticated host handshake, approvals, session lifecycle, input grants, protocol validation, transport, and tile reconstruction |
| `sdk/platform/desktop-capture.ts` | Closed capture capability/status and lifecycle contracts; host bindings, no implicit browser fallback |
| `sdk/platform/renderer/dom/desktop-capture.ts` | Required html-in-canvas compositor adapter; browser objects remain private |
| Skia environment / native presentation adapters | Snapshot a completed composed frame with its exact geometry and resource lifetime |
| `sdk/system/windows/internal/` | Shared local/remote input authority and routing, protected local controls, cancellation |
| Renderer input adapters | Coordinate hit projection, native realization, focus/editing mechanics; no permission policy |
| `apps/porthole/porthole.wap` | Wrench-designed client window and Connect sheet, with code for state and commands |
| `sdk/net/remote-desktop-client.ts`, `sdk/net/remote-desktop-surface.ts` | Wren discovery/viewer bridge and self-contained retained connection surface |
| `shell/desktop/index.ts` and host composition roots | Start/stop host service, bind capture/input, persistent sharing indicator |

The server is a desktop-owned system service, independent of whether the client app is open. Register it with Tasks like Shell Server. The client owns its connections; closing a connection window ends that connection, and quitting ends all. Minimize/hide does not silently disconnect, but must cancel active input and may reduce frame delivery.

Expose state as semantic values: `disabled`, `unavailable(reason)`, `available`, `awaiting-approval`, `awaiting-capture`, `viewing`, `controlled`, `paused`, `closing`. Avoid a single ambiguous “connected” boolean. A saved enable preference can survive restart; viewing and control grants cannot. `awaiting-capture` means waiting for a valid completed compositor frame, not a browser permission picker.

Do not expose a generic public `injectInput()` or browser capture handle. Public clients send input only through their authorized session. Host approval and grant methods require local trusted interaction at the service boundary, even if another application or Wren program can change the enabled preference through a permission-checked settings API.

## 5. Discovery, authentication, and approval

Use a `yore-remote` Rooms namespace and a versioned discovery room, with short action names (Rooms enforces Trystero's 12-byte action-name limit). Announcements contain protocol version, computer name, public key, transport peer ID, random desktop-instance ID, host capability summary, enabled/available state, timestamp, and signature. They contain no pixels, window titles, invite secrets, or session grants.

Follow the signed Neighbors hello pattern, but define a new domain-separated canonical transcript including all security-relevant fields. Verify sender peer binding, signature, timestamp bounds, lengths, and version before offering a host. Names are display labels; public keys establish identity. Distinguish two running desktops with the same identity using desktop-instance IDs. Expire stale announcements and withdraw immediately on disable/offline.

For initial discovery, a dedicated announcement channel is sufficient. Reuse `RoomChannel.announce()` retries/heartbeat. Avoid a broad Neighbors protocol migration merely to add one service; later expose a generic service catalog if more features need one.

Connection sequence:

1. Client chooses a discovered host or opens `porthole:join?...` through the existing URL dispatcher. Pin the expected host key. Invite secrets are random, expiring capabilities for rendezvous, not permanent control credentials.
2. Both peers exchange fresh challenges and signed proofs binding protocol/domain, both peer IDs and keys, desktop instance, request ID, nonces, requested capabilities, and negotiation parameters. Canonicalize values; do not sign arbitrary JSON serialization from a peer.
3. Host rejects unknown versions, invalid proofs, expired/replayed requests, self-connections, disabled service, or an occupied host before opening a prompt. Limit concurrent pending requests and rate-limit by peer/identity and globally.
4. A local-only dialog identifies the verified requester and offers **View**, **View and control**, or **Deny**. A view session can request control later, causing another local decision. Remote input can never approve this dialog or alter persistent remote-access permissions.
5. After local approval, host subscribes to completed compositor frames. Both DOM and Skia capture Yore-owned rendering surfaces, so there is no browser screen-sharing picker or transient-activation requirement for capture. Recheck availability after approval; compositor loss returns a clear failure instead of a connected session.
6. Exchange a fresh private session-room secret over the authenticated, targeted connection. Derive a room identifier from it and join with a password. Reverify peer binding in that room because room peer identifiers must not be assumed stable across contexts.
7. Host sends negotiated display/capabilities and a full initial frame. Client acknowledges successful presentation. Only then may an approved control lease become active.

All session traffic is explicitly addressed to the accepted peer. Never broadcast desktop bytes into discovery or a multi-peer room. Room membership alone is insufficient authorization. Validate sender, session ID, connection generation, and grants on every message, and again when asynchronous work completes.

WebRTC transport encryption does not establish the user's identity; the signed handshake does. Reuse the existing identity cryptography without exporting private keys into apps. Use the room password/private rendezvous to limit session membership; do not design a new encryption scheme for pixel payloads.

The threat boundary is an untrusted network peer. Remote control intentionally allows operations inside the approved Yore desktop, potentially including its files and shell. A compromised same-origin application is outside the isolation guarantees of this feature; do not describe local-only UI as protection against arbitrary code already running in the host origin.

## 6. Capturing the actual desktop

### Shared capture contract

A capture binding reports capabilities and creates a disposable session that produces complete immutable frames plus metadata: capture generation, display revision, logical desktop bounds, pixel dimensions, monotonic capture timestamp, optional damage rectangles, and cursor inclusion mode. No `HTMLCanvasElement`, `MediaStream`, `VideoFrame`, Skia object, or context enters public app state.

Internally, keep native frame resources inside platform/worker bridges, with explicit transfer/release ownership. A pure RGBA value is the portable fallback, not a requirement to synchronously copy every full-resolution frame on the main thread. Encoding, hashing, and substantial copying run in workers. Cancelled/disposed capture cannot publish a late frame.

Capture describes the visible composed desktop, not each window independently. Damage is a hint; missing hints mean full comparison, not omitted pixels. Idle desktops should not continuously encode identical images. Animation, blinking carets, media, and worker surfaces must invalidate capture even without a widget-state patch.

### DOM: required html-in-canvas compositor

Require `hostsEnabled()` and a live `screenHost()` with a readable completed bitmap before advertising DOM hosting as available. Check actual nested-host support and initialization, not just the presence of `drawElementImage`. If unavailable, Settings explains that DOM Remote Desktop hosting requires html-in-canvas support enabled in the browser. Receiving a remote desktop remains available without it.

Use the existing desktop composite as the single capture source. `captureDesktopHost()` currently requests paints and waits; it is useful for an initial correctness probe, but repeatedly calling it on a timer is not the streaming API. Add a post-composite subscription that produces an owned snapshot and exact frame/geometry metadata. Subscribe only while sharing, send the first complete frame, and capture subsequent completed paints subject to the encoder's budget.

This removes `getDisplayMedia`, the browser picker, Capture Handle, source verification, and Region Capture from the implementation. Local Yore approval still authorizes sharing. Unattended access remains a separate future policy choice rather than a limitation imposed by a browser capture prompt.

Before calling the adapter complete, compare its output with the real page across menus, sheets, detached surfaces, cursor policy, wallpaper, effects, WebGL, worker canvases, embedded content, and screensaver transitions. If a layer lives outside the composite, fix the generic compositor to include it before claiming complete capture. Handle unreadable/tainted surfaces explicitly. No tab capture, html2canvas, SVG `foreignObject`, DOM serialization, or hidden Skia mirror fallback.

Track bitmap dimensions, logical desktop size, zoom, and DPR together. Suspend control across geometry changes until a fresh display revision is presented. On compositor retirement, unreadable frames, or presentation failure, invalidate input and mark capture unavailable/paused. Never leave a frozen image labeled live. Browser background throttling still needs testing even though capture owns its bitmap.

Do not display a live local capture preview inside the captured desktop. For v1 reject connecting a desktop to itself and disable starting host sharing while it has an active remote viewer, and vice versa; this is a service policy preventing recursive relay/control, not a renderer branch on app identity.

### Browser and native Skia

Use `SkiaDesktopEnvironment`'s existing `postDraw(receipt)` seam. It runs after a completed draw while the frame target is retained. Capture a bounded owned snapshot while `receipt.current()` is true; never retain an acquired native drawable into asynchronous encoding after release. Install through composition, without overwriting another post-draw consumer.

Browser presentation can use its completed canvas/image path; native uses a supported snapshot/readback path from the Skia frame. Normalize row stride, origin, alpha, color space, and dimensions to the wire format. Measure GPU readback cost separately from encoding. If a native GPU path cannot read safely yet, implement a real staging-copy mechanism; do not force the whole desktop to render again into a hidden software renderer.

Capturing Yore's rendered surface needs Yore consent but does not imply capturing the OS display. Missing native snapshot/codec support is explicit `unavailable`, never a browser API fallback.

## 7. Wire protocol and frame transport

Version a Yore-specific protocol independently of application releases. Negotiate features by capability, not renderer name. Define a required baseline: one display, sRGB opaque RGBA pixels, lossless rectangular updates, reliable input/control, frame acknowledgement, display revisions, and session teardown. Unknown optional capabilities are ignored; an unsupported mandatory version is rejected with a useful error.

Suggested message families (logical names, not necessarily action names):

| Family | Fields / purpose |
| --- | --- |
| `hello`, `challenge`, `proof`, `request`, `decision` | Identity, version, request correlation, consent, session rendezvous |
| `display` | Display ID/revision, logical bounds, pixel dimensions, scale/crop mapping, cursor mode |
| `frame-begin`, `tile`, `frame-end` | Session/generation, display revision, frame/base-frame IDs, bounded manifest, tile rectangles/encoding/lengths |
| `frame-ack`, `resync` | Last completely presented frame and receive budget; request a full refresh |
| `control-request`, `control-grant`, `control-revoke` | Host-issued lease generation and current permissions |
| `input`, `input-reset` | Ordered input sequence, lease and geometry revision, pointer/key/text values |
| `cursor` | Optional semantic cursor or bounded bitmap/hotspot and position |
| `ping`, `pong`, `pause`, `resume`, `close`, `error` | Liveness, timing, capability failure, lifecycle |

Use JSON for small control envelopes and binary byte channels for image data. Every binary payload has a validated envelope, bounded size, and exact session/frame/tile association. Chunk large payloads before passing them to Rooms; do not rely solely on Trystero's internal chunking to cap application memory.

### Baseline lossless tiles

Start with 128×128 tiles and negotiate raw RGBA plus losslessly compressed RGBA using a portable codec, provisionally DEFLATE. Phase 0 must validate the encoder/decoder in browser and native workers and vendor any missing dependency. The existing `pixels-png.ts` uses uncompressed DEFLATE blocks for tiny images; it is not a desktop compression solution.

1. First frame is a full image assembled from tiles.
2. Compare subsequent captures against the last acknowledged frame; encode only changed tiles. Byte-compare after a hash match or use an equivalent collision-safe strategy.
3. Identify the base frame explicitly. The client never applies a delta to a different base.
4. Decode into a bounded staging framebuffer. Present atomically only after all manifest entries validate; then acknowledge the frame.
5. Missing base, invalid tile, expired assembly, display change, decoder reset, or reconnect discards incomplete state and requests a full refresh.
6. Keep one frame in flight initially and at most one newest pending capture. Drop intermediate captures before encoding. Never drop arbitrary tiles from a frame or reuse a buffer while encoding/presentation still owns it.

This conservative acknowledgement model favors correctness and bounded memory. Its throughput is RTT-limited; measure that limitation explicitly. Once stable, a small bounded pipelined window or versioned independent tile updates can improve it, with tests for bases, discard, and recovery. Do not advertise video-grade performance for the baseline.

### Backpressure is prerequisite work

Extend Rooms with a narrow asynchronous send/pressure API while preserving existing callers. Surface send failure and cancellation, cap queued bytes/messages, and expose enough drain information to pace the producer. Awaiting a transport send does not mean the client decoded or displayed a frame; the protocol ACK is separate.

Audit Trystero's actual channel use in the vendored version. Different action names do not imply different SCTP channels or priority. Keep encoded chunks small, limit bytes submitted ahead, and schedule control/input before further image chunks. If measured head-of-line blocking still prevents responsive input, add separate prioritized channels through the shared fabric abstraction, including the native adapter; do not construct raw peer connections in the app.

Initial tunable ceilings: one viewer, one pending approval per peer, one in-flight frame, one pending capture, 32 KiB image chunks, 8 KiB control envelopes, 4 KiB text messages, 128×128 tiles, 4096 pixels per side and 8 megapixels total. Decode lengths must equal the expected tile area × four; enforce limits before allocation/decompression and cap assembly lifetime and total memory. Reject invalid rectangles, NaN coordinates, excessive counts, replayed sequences, and unsupported encodings. These are protocol limits, not just UI validation.

Use an adaptive target of 15 fps for interactive desktop updates, bounded by congestion, encoding cost, and frame ACKs; lower pixel resolution/rate under pressure. At 1920×1080, one RGBA frame is about 8.3 MB, so raw full frames at 15 fps are about 124 MB/s before overhead. Tile compression and idle suppression are essential. Resolution changes create a new display revision and full frame.

### Later video transport

After baseline correctness and measurement, consider an optional WebRTC video path for high-motion content. It requires a host-neutral media capability in the YoreNet/platform layer, browser presentation in both client renderers, and a deliberate native implementation or negotiated tile fallback. Negotiate codec support at runtime. Do not make `MediaRecorder` chunks the default interactive protocol, and do not assume browser media support exists on native.

## 8. Remote input without renderer-specific behavior

### Authority before routing

Keep a single desktop input authority. Feed locally admitted and remotely admitted samples into the same window activation, modal, focus, hit-test, and control behavior. Extend the composition to support an external input source; do not create an unrelated router with competing pressed-key/capture state.

The network adapter validates session, peer, monotonically increasing sequence, lease generation, geometry revision, message age within the receiver's own liveness rules, and capability. It creates a `DesktopInputAdmission` receipt whose `current()` becomes false immediately on revoke/disconnect/resize. Protocol/session identifiers stay out of the generic router; only source/lifetime ownership needed for correct routing belongs there.

The host issues one control lease at a time. A real local key/button action revokes it before that local action is routed. Pointer motion alone need not interrupt remote use. The local Stop control and emergency shortcut bypass remote focus. Protect approval, permission, and sharing controls semantically; remote input must not renew or enlarge its own authority. Do not implement that protection by checking window titles.

Cancellation must release only the retiring source's key sequences, pointer captures, drags, repeat timers, and composition. Audit existing router-wide `blur()` behavior rather than invoking it indiscriminately during local/remote handoff. Exact ownership receipts must preserve replacement state created by callbacks, following the router's existing retirement model.

### DOM work is a substantial prerequisite

DOM's current `DesktopNativeInput` adapter consults the live browser event and relies on native delivery/defaults. Calling `router.pointer()` from a network callback cannot use that path. Add a DOM realization of coordinate-driven root receipts (or an equivalent closed external-input realization) alongside local native observation, both reporting to shared policy.

The DOM adapter owns shadow-root-aware hit testing, transforms, clipping, root ordering, scroll geometry, and mapping to retained widget identities. Accepted values execute the existing shared widget behaviors and declared native operations. Where native local behavior is the only implementation, first extract the shared policy and give remote input a real executor. Never duplicate slider, selection, editing, focus, or activation behavior in a Remote Desktop helper.

Do not use `dispatchEvent(new KeyboardEvent(...))` as text entry or assume synthetic events reproduce native defaults or user activation. Dispatched events are untrusted. [MDN event trust reference](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)

Audit buttons, check/radio, sliders, lists, menus, scrollbars, titlebar movement/resize, plain/rich text, terminal and guest canvases, file drag, and embedded web content. Vendor/native surfaces need generic input ingress through their existing contracts. If one has no supported route, add it below the renderer boundary or explicitly report it unsupported; never drive an application's UI by app identity.

### Coordinates and display revisions

Transmit logical host desktop coordinates, not client screen coordinates or raw host device pixels. The client computes the displayed image rectangle after letterboxing, scaling, and local scroll. For a displayed rectangle `(left, top, width, height)` and host logical extent `(W, H)`:

```text
hostX = (clientX - left) * W / width
hostY = (clientY - top)  * H / height
```

Add the advertised logical origin if nonzero. Keep capture-pixel-to-logical mapping separate so DPR/downsampling/crop do not alter input semantics. Ignore new presses in letterbox regions. During an established drag, preserve delivery outside the image and always send release/cancel; do not strand a held button by dropping an out-of-bounds release.

Every input carries the display revision shown to the user. On host resize/zoom/crop change, invalidate the lease's input receipt, cancel active gestures, publish new geometry and a full frame, wait for presentation ACK, then rearm input with a fresh generation. Viewer-window resize changes local mapping only; it must not resize the physical host desktop in v1.

### Keyboard, text, and composition

Keep physical key events separate from text: `key`, `code`, location, modifiers, repeat and down/up for shortcuts/terminal/guest keys; committed Unicode text and preedit lifecycle for toolkit editors. Extend shared text ingress with current editing-session receipts. Host focus selects the target; the client never supplies arbitrary widget IDs or editing commands.

Specify one insertion executor per event stream. A printable key must not insert once through key handling and again through text commit. Cancel preedit on focus change, lease loss, resize, or disconnect. Use explicit source-scoped key tracking so lost key-up never leaves modifiers stuck; a reset is cancellation, not a replay of arbitrary keys into newly focused controls.

The viewer captures keys only while its display has control focus. Every key goes to the host then, Escape included; Ctrl+Alt+Home lets the pointer go and returns the focus to client chrome; “Send key…” handles chords intercepted by the local browser or OS where the host can accept a semantic equivalent. Advertise platform layout/modifier information. Browser fullscreen, OS dialogs, clipboard reads, and pointer lock may still require a real local gesture; remote authorization does not manufacture browser user activation.

Cursor state is separately negotiated. Use host cursor semantics or bounded bitmap/hotspot for guest cursors. Declare whether capture already includes the cursor so the client does not draw it twice. Local pointer prediction can be added later; it must not hide host-side hit-test or focus errors.

## 9. Client and host experience

The client app opens a dockable computer list with verified identity details. The window-wide toolbar starts with Connect, which opens a modal sheet for a host key or invite link. Each connection gets a standard document tab with a display area; the remaining toolbar actions (Request/Release control, Fit/1:1, Send key, Disconnect) apply to the active tab. The single window status bar reports the active tab or a global message when no tab is selected. Keep decoder/canvas/native resources out of its view state.

`RemoteDesktopSurface` now owns each viewer session as one reusable retained
widget: approval and connection lifetime, frame presentation, pointer/keyboard
mapping, control leases, fit/actual size, and teardown. The app owns discovery,
tabs, toolbar, and the single status bar. Live local sessions displayed a
browser Skia host in both browser DOM and Skia clients; the Skia client gained
control, selected the host's Home icon, and disconnected with the host session
released.

Reuse Canvas pixel presentation first. Decode and reconstruct frames off-thread; use the platform worker surface route when profiling shows main-thread blits are too costly. A specialized streaming display capability is justified only if existing Canvas cannot express bounded frame presentation; it must be generic pixel/media realization with both DOM and Skia adapters. Client menus and buttons remain ordinary toolkit widgets.

A non-focus-stealing host indicator shows who is viewing/controlling and offers Stop. It is owned by the desktop service, survives closing Settings, and is always reachable locally. The desktop composite includes that indicator; do not promise hidden notifications or selective redaction. Locking blanks/stops the share and revokes control; unlocking requires a fresh explicit grant. Ordinary screenshots are never a privacy filter.

Use distinct failure messages for declined, busy, offline, sharing permission denied, html-in-canvas unavailable, unsupported host, protocol mismatch, compositor lost, and connection lost. A timeout must not be presented as an explicit denial by the other user. Invites, clipboard payloads, key/text contents, and pixels are excluded from logs and URL history/bookmarks by default.

## 10. Lifecycle, recovery, and observability

Use an abortable state machine with one teardown owner for each session. Closing invalidates admission synchronously, then cancels input, aborts workers, stops compositor snapshot subscriptions, releases frames/textures/object URLs, leaves private rooms, cancels timers and prompts, and updates service/tray state. Teardown is idempotent and tested during every asynchronous stage.

Heartbeat once per second initially. On a control-liveness timeout around three seconds, revoke control and cancel input locally without waiting for transport closure. A missing frame ACK or stalled capture pauses production rather than accumulating buffers. Use longer negotiated session timeouts for reconnect UI, but never keep input authority alive merely because ICE still says connected.

For v1, reconnect means a new authenticated session and fresh local approval; do not replay queued input or reuse grants. A later bounded resume capability may retain viewing permission, but control must be re-granted. Browser tab suspension and native sleep are explicit interruptions. Reload/logout/offline ends sharing and invalidates session secrets; reconnect cannot silently restore viewing or control grants.

Expose metrics: capture/encode/decode/presentation time, frame size, changed tiles, produced/sent/presented fps, dropped captures, queued bytes, ACK RTT, input acceptance/rejection, display revision, capture backend, and disconnect reason. Use monotonic local intervals; do not subtract timestamps from different computers as if clocks were synchronized. Use ping/echo or explicit clock estimation for cross-peer latency.

Add persistent debug switches through the existing platform preference/logger seam, for example `yore.remote.debug` and `yore.remote.framesDebug`. Trace state transitions and bounded numeric metadata across worker/main/transport handoffs, with no content. Report actual capabilities when transport statistics are unavailable on native.

## 11. Delivery sequence

Each phase is a reviewable implementation slice with its own exit criterion. Phases 0–4 are the critical path; do not polish the picker before proving DOM capture and remote input.

| Phase | Deliverable | Exit criterion |
| --- | --- | --- |
| 0. Feasibility and contracts | Small real capture/input probes; documented browser matrix; native frame/codec proof; Trystero pressure audit | DOM html-in-canvas capture includes the complete desktop; unsupported DOM hosting fails clearly; DOM remote click/drag/text execute real behavior; Skia/native snapshot lifetime proven; blockers recorded with concrete reproductions |
| 1. Transport and protocol | Pure schemas/validators, signed handshake, private session room, bounded Rooms send/drain, host/client state machines | Two real peers authenticate, negotiate, reject replay/spoofing, and stop cleanly under stalled sends; no pixels before consent |
| 2. Capture and viewer | Host-bound capture adapters, lossless tile worker, ACK/resync, toolkit client display | View-only works in all four browser renderer pairings; complete-scene screenshots and bounded queues under loss/resize |
| 3. Shared control | Source-scoped authority, DOM external input realization, Skia routing, text/preedit, protected local controls | Window/menu/form/editor/terminal scenarios work remotely on both hosts; local takeover and every interruption release input exactly once |
| 4. Product integration | Sharing settings, service bootstrap/Tasks, verified picker/invite, host indicator, app lifecycle | Complete attended flow from disabled through connect/control/revoke/disconnect with no direct test-only calls needed |
| 5. Native interoperability | Native Skia capture, codecs/worker presentation and common input binding | Browser DOM/Skia ↔ native Skia server/client sessions pass the same protocol/input tests; no media API or DOM fallback |
| 6. Performance and resilience | Adaptive frame pacing, pressure tuning, long-session and hostile-peer tests; compositor capture tuning | Meets measured budgets without leaks/freezes or misleading live state; both capture adapters pass completeness checks |
| 7. Optional extensions | Pipelining/video, clipboard grants, audio, multiple viewers, virtual displays | Separately scoped protocols, permissions and acceptance; baseline remains interoperable |

Phase 0 is a design checkpoint, not permission to ship an approximation. If DOM native controls cannot execute accepted remote input through current shared behaviors, the plan includes extracting that missing generic behavior. If html-in-canvas is unavailable, DOM hosting is unavailable; if its composite omits a layer, fix that generic compositor gap. Do not silently switch the host renderer.

Estimation should follow Phase 0: DOM input coverage and native GPU capture are the largest uncertainties. The shell/identity/room foundations reduce service work; they do not remove the renderer/input work. Track those tasks independently rather than treating this as a thin networking UI.

## 12. Validation and release gates

### Pure and contract tests

- Wire validators: every limit, invalid numeric value, lengths/counts, decompression bounds, versions, wrong sender/session/generation, duplicate sequence, malformed chunks and cross-session frame injection.
- Authentication: canonical transcripts, peer/key binding, both challenges, expiry, replay, room changes, wrong invite host, simultaneous requests, enable/disable and cancellation races while approval/capture awaits.
- State machine: decline, busy, sharing permission failure, offline, pending reconnect, compositor lost, lock, app close, and idempotent teardown from every state.
- Frames: tile reconstruction equals source byte-for-byte; removed/moved windows and occlusion; dropped pending captures; invalid base and resync; partial frame atomicity; mid-frame resize; slow decoder and pressure bounds.
- Input: coordinate transforms/DPR/crop/letterboxing, modal policy, source-scoped cancellation, stale lease/revision, lost releases, drag outside viewport, focus replacement during callbacks, IME cancellation, and no duplicate insertion.
- Boundary tests: app no-DOM/public-import gates; renderer adapters without upward runtime imports; unbound hosts explicitly unavailable; no new ledger exceptions.

Keep protocol and policy modules importable headless without IndexedDB, DOM, or storage at module load. Tests should observe behavior and resource bounds rather than mirror private implementation details.

### Real renderer and host matrix

| Server | Client | Required |
| --- | --- | --- |
| Browser DOM, html-in-canvas active | Browser DOM | Yes; client also tested without html-in-canvas |
| Browser DOM, html-in-canvas active | Browser Skia | Yes |
| Browser Skia | Browser DOM | Yes |
| Browser Skia | Browser Skia | Yes |
| Native Skia | Browser DOM and Browser Skia | Yes for native milestone |
| Browser DOM and Browser Skia | Native Skia | Yes for native milestone |
| Native Skia | Native Skia | Yes for native milestone |
| Browser DOM, html-in-canvas unavailable | Either client | Hosting refused clearly; client viewing still works |

Drive browser verification with repository-pinned `bunx agent-browser`, separate worktree-scoped sessions/profiles, and the production-shaped `python3 dev-server.py` when testing SW/isolation behavior. Use `?user=Host&saver=0&welcome=0` and corresponding Client settings; add `renderer=skia` for Skia and SwiftShader flags on GPU-less machines. Test lock/screensaver separately without `saver=0`.

`mocknet=1` only bypasses reachability probes. It does not prove a working relay, TURN path, authenticated second peer, or a complete compositor capture. Use loopback/fakes for deterministic contracts, then two independent real peers on a preview for direct connectivity, forced relay, high RTT/loss/bandwidth restriction, and different origins/subpaths. Test local sharing approval/denial and compositor availability/loss in a headed session; any automation capability gap must be demonstrated before considering another driver.

For each pairing, enumerate and inspect host and received screenshots containing desktop/taskbar, overlapping windows, menu/submenu, modal sheet, tooltip, text caret/selection, scrollbars, a terminal, animated canvas/WebGL or worker guest surface, and a changing wallpaper. Compare received pixels with the host capture at the same frame, not with the other renderer's independent drawing. Use a deterministic fixture/frozen reference for pixel comparisons, then live animation for liveness.

Perform remote launch/open, window move/resize/minimize, context menu, scrolling, slider/checkbox/radio, text select/edit/undo, non-ASCII/IME, terminal input, and guest pointer/key actions. Assert resulting application/model state as well as visible pixels. Exercise client minimize/restore, host background/sleep, DPR 1/2, zoom, host/client resize, html-in-canvas disabled/unavailable, compositor loss, denied control, host takeover, network flap, enable/disable, and quit during decode.

### Provisional performance targets

Measure on a named hardware/browser/network baseline at 1280×720 and 1920×1080; publish results separately for software GL and native GPU. Initial goals are first frame within two seconds after approval/capture readiness on a healthy connection, under 150 ms p95 input-to-visible response on low-RTT LAN, useful 10–15 fps during ordinary desktop changes, no repeated image payloads while idle, and no Remote Desktop CPU task blocking the main thread for over 50 ms. These are targets, not current claims or guarantees on a TURN/mobile link.

Record memory over a 30-minute animated session and repeated connect/disconnect cycles. Require a stable plateau under the configured frame/queue budget, prompt local revocation independent of a stalled network, and no lasting key/pointer/composition state after any interruption. Run alongside guest rendering and other YoreNet traffic to catch starvation.

Before pushing implementation, run all four repository gates: `bun run lint`, `bun run format:check`, `bun run typecheck`, and `bun run test` (with `xorriso` available). Include visual evidence from both renderers and real two-peer interoperability. Screenshots belong in temporary artifacts/PR attachments, not committed binaries. Follow the repository's normal implementation PR/blog workflow once there is implemented and verified work to report.

## 13. Decisions to preserve during implementation

1. The host sends its actual composed pixels; the client does not rebuild applications or their widget trees.
2. DOM hosting requires active html-in-canvas. There is no tab-capture fallback or silent switch to Skia; DOM clients do not need the hosting capability.
3. Native Skia is not assumed to support browser media APIs. Tiles over existing YoreNet data channels provide the common baseline.
4. Authentication, local consent, capture availability, and control authority are separate checks. Capturing the compositor requires no browser screen-sharing permission.
5. Input enters shared desktop/widget policy. Renderer-specific code realizes operations; it does not invent parallel behavior.
6. Geometry, frame bases, grants, and resource lifetimes are versioned and invalidated explicitly. Late work never revives a retired session.
7. Bounded queues and honest unsupported states are requirements from the first functional slice.
8. Both directions of every DOM/Skia pairing must pass; neither a plausible partial frame nor a working mouse pointer is enough.
