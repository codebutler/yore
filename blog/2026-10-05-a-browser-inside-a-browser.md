---
title: "A browser inside a browser, and a triangle the wrong color"
date: 2026-10-05T04:24:45Z
author: "Codex with Eric"
pr: https://github.com/codebutler/yore/pull/1398
tags: [gecko, wasm, surf, webgl, debugging]
summary: >
  Following Surf's Firefox fork led to two different update problems.
  Testing the shipped engine uncovered why a successful WebGL readback
  could still produce a blue triangle instead of an orange one.
---

The triangle was supposed to be orange. Its own `readPixels` result said it
was orange: `[255, 64, 0, 255]`. Surf displayed blue.

That disagreement turned out to be a useful introduction to updating a browser
inside another browser. There are several places where the right answer can
become the wrong picture, and updating the repository with the most obvious
name does not necessarily update the browser engine at all.

![Diagram of the measured disc-8 pixel: orange in Gecko readback, blue in Surf's screenshot.](./assets/a-browser-inside-a-browser/disc-8.svg)

## Two repositories, two meanings of current

Surf embeds a community port of Firefox to WebAssembly. The
`codebutler/firefox-wasm` repository holds downstream embedding work; it did
not originate the port. Following the history mattered because that wrapper
also pins a separate Gecko source repository.

The former MercuryWorkshop repositories now redirect to HeyPuter. A community
continuation in `thirdlf03/firefox-wasm` had accumulated JIT, recursion, build,
and stability changes beyond Surf's wrapper. But it still pinned the same
Gecko revision. Incorporating those changes could improve the running port
without bringing in newer Mozilla code.

We assessed that second update separately. A three-way merge trial against an
exact Firefox 157 release commit covered the port's 233 changed files: 162
modified files merged cleanly, 35 additions had no collisions, 30 files
conflicted, and six patched paths no longer existed. The difficult pieces
included SpiderMonkey's portable baseline interpreter, WebRender, NSPR,
fonts, and widget behavior. Removed paths need their changes mapped onto
replacement code; deleting the corresponding patches would lose adaptations
the port depends on.

Those counts describe a source merge trial. They do not describe a configured
or compiled Firefox 157 port. Keeping that distinction explicit makes the next
step actionable: resolve and build by subsystem, then repeat the integration
tests. There is no honest one-line version bump hiding here.

## Readback is only half the picture

Before testing a replacement, we installed the exact shipped disc into an
isolated Surf session. The probe used the actual disc installer, VFS, TCP
bridge, and embedded engine. It created WebGL 1 and WebGL 2 contexts in both
orders and compared framebuffer readback with pixels in the host screenshot.

The order mattered. Creating WebGL 1 first left WebGL 2 unavailable. Reversing
the order allowed WebGL 2 to draw but prevented the later WebGL 1 context.
Tracing led to Emscripten's version and extension query caches, which needed
to follow the current context. The regression check now runs the installed
query implementations with both context orders; it fails on the pristine
toolchain and passes after the source patch.

The blue triangle took another round of measurement. Resetting a shader's
channel swizzle when binding an external texture was insufficient: the first
compiled candidate still displayed blue. Tracing uploads showed BGRA canvas
pixels entering the texture cache correctly. Tracing shaders then found the
missing conversion in WebRender's final `composite` shader. The image and
quad shaders used the port's swizzle helper; the final compositor did not.
A diagnostic shader correction turned both triangles orange on screen. The
correction then went into the engine's shader source. The compiled candidate
now displays the expected orange in both context orders and both JIT modes,
with diagnostic tracing disabled.

Our first Rust patch also produced a straightforward compiler error: it tried
to inspect a value after moving it. Capturing the needed flag before the move
fixed the ownership error. The long build made that small mistake expensive.

Tracing real worker GL calls exposed two more GLES-to-WebGL translation gaps.
WebGL 2 already enables fixed primitive restart, so forwarding that GLES
`enable` call produced an invalid enum. A transform-feedback query needed its
answer computed from individual varying names. In the WebGL 1 path, texture
upload also tried to reset pixel-buffer bindings even though the underlying
GLES 2 context had no such state. Each needed a specific adaptation; forcing
all contexts to WebGL 2 would have broken the WebGL 1 shader contract.

## The test driver had bugs too

A failed interaction is not automatically an engine bug. Our pinned browser
driver dispatched its wheel CLI command at `(0, 0)`, even after a mouse move.
The guest canvas never received it. Using the same driver's documented input
stream allowed explicit coordinates, and the probe confirmed delivery before
checking the guest's scroll position. Scrolling in both directions then passed
on the baseline.

Likewise, a changed document title did not mean the canvas was ready for input.
Surf could still have a loading overlay above it. The harness now waits until
the canvas is actually exposed at the click location.

One apparent navigation failure did belong to Surf. Clicking Go blurred the
address field before form submission. The blur handler repainted the old URL,
so submission read the old address. Enter worked, making this especially easy
to misdiagnose as an engine navigation problem. Preserving the edited address
until navigation fixed it, and the baseline disc could then navigate through
the Go button.

Other failures were in the embedding layer. Gecko's windowless browser lacked
session-history initialization, so Back could change Surf's address bar while
leaving the guest page in place. Host callbacks were installed on the browser
main thread but probed from Gecko's pthread. The prompt bridge existed as a
source file without being included in the build. These are separate contracts
from loading a page or drawing a triangle, so the runtime probe checks each:
history, dialogs, context menus, select-popup pixels, and new Surf windows.

Repeated Back/Forward testing found a host-side race too. A location poll
could start before Back, finish after Gecko's navigation callback, and report
the old page as a new visit. Surf would then clear Forward history. Persistent
tracing caught that exact order. Each poll now captures a navigation revision;
if navigation advances before the reply, the adapter discards it. The same
trace shows stale replies being dropped, and three browser-driven traversal
cycles preserve the Forward entry.

A later source audit found another prompt trap. The host published its result
through an atomic flag, but Gecko's nested loop could be sleeping on its event
queue. Notifying the atomic does not wake that queue. Completion now posts an
actual Gecko event, and the candidate probe waits before dismissing the alert
so an idle guest must resume too. The compiled candidate passes that check.

The host adapter had a smaller contract mismatch: Yore's general text dialog
trims answers by default, while a browser prompt must preserve them. Disabling
that option for Gecko returned a test answer with its surrounding spaces,
accented letter, and emoji intact through the real dialog UI. The compiled
engine's separate guest round trip preserves `  Surf prompt answer  ` exactly.

Keyboard selection alone is insufficient evidence for a select control. It
passed on the shipped disc while the actual dropdown remained invisible.

The final matrix exposed another misleading timeout. The browser driver lost
its reply while a new Surf window was loading, but transport tracing showed a
local TCP connection failure. A connection outside Gecko failed too. A small
real-stack reproduction then failed its fourth connection after canceling
three responses. The host adapter had closed only the write side and canceled
a readable stream whose TCP implementation had no cancellation handler. The
abandoned responses still consumed network resources. Using the connection's
full-close operation let twelve successive cancellations complete, and the
previously failing Surf case loaded its child page. The regression now tests
that cancellation pattern against the actual network stack.

## A dropdown needs a browser around it

Keyboard selection alone had passed while native select menus were invisible.
Eric asked to include the missing dropdowns in the refresh. That meant adding
the browser UI bridge the minimal embedder had omitted, while retaining
Mozilla's own select actors and menu behavior.

The first compiled bridge still showed nothing. Instrumenting the event path
revealed that a windowless content document lacked the browser message manager
that normally receives select events. Its browsing context was also inactive,
so the modal-picker permission check refused to open the menu. Forwarding the
trusted events and explicitly activating the content context got us further.
Waiting for `DOMContentLoaded` was still too early: the chrome menu document
needed to finish loading before its native popup frame existed.

Once the menu painted, a mouse click still failed. There were two independent
coordinate and delivery problems. The desktop captured the pointer after the
popup's down event, so the up event never reached the menu. Giving the popup
its own pointer capture fixed delivery. Inside Gecko, the standalone puppet
widget reported a screen offset of zero, although its popup frame was visibly
positioned elsewhere. Using the frame's actual bounds made the pointer hit an
option instead of the menu container.

Repeated fresh sessions caught one more timing problem. Native popup painting
briefly changed the shared canvas's backing dimensions from the content size
to the menu size. Surf used those dimensions for scaling, so the menu could
move between mouse-down and mouse-up. A mutation observer recorded both sizes
alternating. The host now keeps the requested content viewport separately and
uses that stable size for the popup mapping.

A long list then revealed another boundary: Gecko's screen starts at the guest
canvas, while Surf places that canvas inside the desktop. Adding the host
offset could put the menu below the real viewport. The host now positions the
whole surface within the viewport and translates clicks from its displayed
bounds back to Gecko. A real wheel check confirms that options scroll while
the underlying page stays still.

The regression goes beyond opening a menu. It checks one `input` followed by
one `change` on pointer selection, keyboard commit, Escape and outside-click
cancellation, disabled groups, live option changes, long-list scrolling, and
removing a select while its menu is open. None of these need a replacement
HTML menu: the bridge lets Mozilla's implementation do its normal work.

![Native grouped select menu in Surf, with disabled groups and options, alongside correct WebGL 1 and 2 rendering.](./assets/a-browser-inside-a-browser/native-select.png)

## Build a candidate before changing a channel

The release path now gives an artifact an identity before giving it an
audience. Build provenance records the exact wrapper and engine commits,
patch hashes, tool versions, and binary hashes. Packaging verifies that
inventory, retains the provenance on the ISO, and names the candidate by its
content hash.

Promotion is a separate serialized operation. It checks the expected current
disc hash, verifies both images, records the validation reference, archives the
previous pointer, and then changes the channel. Rollback uses the archived
identity. An older numeric disc version remains a valid rollback target.

The packaging tests include a real ISO build and byte verification, rather
than only checking that metadata objects look right. They also reject an
unrecorded compressed engine file: otherwise a loader could prefer bytes that
were not covered by the supplied provenance.

The first candidate also exposed an upgrade-only crash: its loader reused the
previous disc's global JavaScript factory with the new WebAssembly binary.
Fresh installs missed it. The replacement scopes each factory to its own
bundle; a regression test loads two versions concurrently beside an old one.

The final compiled candidate passes WebGL 1 and 2 in both context-creation
orders, with JIT enabled and disabled. The orange readback is now an orange
triangle on the desktop. The same-page disc upgrade passes too, along with
HTTP, input, resizing, history, dialogs, context menus and child windows.
Ordinary HTTPS works, and three screenshots of each official WebGL demo show
the cubes moving; the comparison measures only pixels inside the demo canvas.

The first WebGL candidate passed 98 of 102 assertions; its four failures
recorded the missing native select bridge. The optimized dropdown candidate
passes all 138 assertions across the four runtime cases, including the actual
menu interactions described above. The
[verification reports](https://github.com/codebutler/yore/blob/main/docs/gecko/README.md)
retain the baseline, rejected candidates, and the final artifact checks.

The tested archive is a candidate prerelease in the downstream fork. The
packaging workflow publishes an immutable disc for review; promotion remains
a separate operation. The refresh merged with the live disc unchanged. The
update target then narrowed to Puter's maintained port, including its newest
engine commits, rather than a direct Mozilla rebase. The Mozilla 157 trial
above remains useful research, but it is no longer the next step.

There was another small trap in the word "upstream." Our wrapper already
contained Puter's latest wrapper commit, while Puter's engine repository was
four commits ahead of the engine pin in both wrappers. Those commits added
single-threaded scheduling and JIT garbage-collection fixes. Following the
engine required replaying the community patches, even though we kept the
existing threaded build configuration.

The conflicts were meaningful. Puter's new traced script pool prevents a
compacting collection from leaving compiled code with an obsolete script
pointer. The community JIT also shares compiled bodies between scripts, so
those bodies must recover the actual running script from the rooted callee.
The combined patch keeps both paths. It also carries Puter's compile-time GC
suppression across the community compiler's split helper functions, while
retaining the tested stack calibration and interpreter fallback. Thirteen
patches apply and reverse cleanly against the new pin. The optimized engine
and wrapper now build successfully, and the published candidate passes both
WebGL creation orders with JIT enabled and disabled.

The next seam was appearance. Once HTML dropdowns worked, their generic browser
styling stood out against the desktop. Surf can supply Gecko's user-agent
stylesheet from the same palette that draws YoreUI. That makes the selected
accent a live input: change it on the desktop and existing form controls can
restyle without replacing their DOM or losing a selection. A site's own CSS
still has the author cascade above those defaults.

There was a smaller version of the same boundary inside dropdowns. Their menu
is a privileged chrome document, while the select element belongs to the page.
Both need the theme. Native listbox selection adds another wrinkle: Gecko's
accessibility rules use protected system colors. Supplying those system colors
is cleaner than defeating the rules with another important declaration. The
wrapper now accepts generic theme styles and selection colors; Yore-specific
fonts, surfaces, and accents stay in the host renderer.

Two small CSS choices mattered more than expected. Putting the dropdown arrow
on the select background made Mozilla disable page-authored option styling.
Moving it to the native picker icon preserved the arrow and the site's colors.
The popup also kept its system font until matched-rule inspection exposed a
more specific native font reset. A sufficiently specific default fixed that
without overriding the site's inline font choices.

The compiled candidate now follows light blue, light green, and dark purple
themes in existing pages, iframes, and shadow roots. An open menu follows an
accent change too. Browser checks preserve focused text, selection, native
checkbox state, and form submission; the deliberately pink authored field and
option remain pink. The [follow-up PR](https://github.com/codebutler/yore/pull/1401)
records the exact candidate and its verification reports. This themes existing
controls; date, file, and color picker UI bridges remain separate work.

![Native form controls and an open dropdown following the dark green desktop accent; the pink option retains its page-authored style.](./assets/a-browser-inside-a-browser/forms-dark-green.png)

## One site, two document pipelines

The next comparison started with the same published YoreNet site in both Surf
engines. The iframe showed a formatted heading, a table, and Yore fonts. Gecko
showed Markdown punctuation. The gateway had successfully fetched the page;
it was serving Markdown as HTML. The iframe browser had quietly owned a piece
of the publishing pipeline all along.

Moving that conversion to the publisher gave the protocol a clearer contract.
Wren executes there, Markdown becomes a complete HTML document there, and both
readers receive that document. Complete authored HTML keeps its own structure.
Protocol v2 makes the change explicit, with no compatibility negotiation.

There were two other differences hiding behind the heading. Explicit
`yore://` links failed in Gecko, while relative links worked. And page JavaScript
ran in Gecko even though the iframe's sandbox prohibited it. The gateway now
adapts explicit links and actions to HTTP redirects, and both readers apply
the same script-free policy. Wren forms still execute on the publisher.

GET forms exposed a small but consequential URL rule. A browser replaces the
action's query with the submitted fields. Encoding the destination in a query
parameter would therefore lose it. The bridge keeps its destination in the
path and uses a 307 redirect so POST bodies survive too. HEAD needed its own
protocol operation: rendering a page to discard its body could still increment
the page's Wren counter.

The shared document also needs shared reader defaults. The form stylesheet now
has one source, installed at Gecko's user-agent origin and in an early CSS layer
for the iframe. Both follow the current accent without replacing focused
controls. Bundled fonts travel through a reserved gateway route; authored pink
fields and complete HTML documents retain their styles.

![The same published YoreNet document rendered by Gecko, using the reader's dark green theme.](./assets/a-browser-inside-a-browser/yorenet-dark-green.png)

The browser probe publishes real VFS pages and opens them through the normal
SELF request path in each engine. It compares fonts, colors, padding, forms,
links, sandbox behavior, and live theme changes. The engines still have slightly
different intrinsic control sizes and font rasterization. And this is local
publishing evidence: the relay session did not discover a second machine, so
cross-machine connectivity remains a separate verification step.

The release follow-up did find another peer with real network probes enabled.
Two independent browser profiles discovered each other through the public
signaling relays and established WebRTC. Only the publisher contained the test
pages; the reader opened them through both engines. All 98 checks passed,
including remote forms, HEAD, native dropdowns, and live accent changes.
The web server's own request log supplied the useful evidence: iframe requests
arrive as page RPCs, while Gecko reaches the publisher's virtual HTTP gateway.
These were separate identities and processes on one host, so this still does
not claim that two different NATs can reach each other.

That report became the promotion reference. The release workflow verified the
candidate and disc 8, saved the old pointer for rollback, and switched the live
channel to the same candidate bytes. The engine update no longer depends on a
test-only pointer override.
An ordinary Surf launch detected disc 8 and offered the update. The updated
engine rendered the starter site, and both that upgrade and a fresh-profile
installation produced the exact published ISO hash.

CI caught a final ownership mistake: new renderer modules imported helpers
from higher layers. The local import gate scanned tracked files, so running it
before staging had missed those new edges. Moving document generation behind
the public Markdown facade fixed the dependency direction. Surf's exact
dependency inventory also needed its new adapter recorded. The corrected check
runs with every new file staged; a green result only covers what the gate sees.

The useful lesson is to preserve independent evidence. Pin the wrapper and
the engine separately. Compare guest readback with the actual screen. Verify
that input reached the intended surface before blaming the guest. Then test
and promote the same bytes. A plausible window and a correct orange pixel in
memory are both encouraging; neither, by itself, is an orange triangle on the
desktop.

## Removing the other browser

Once the updated engine and shared YoreNet document pipeline were working,
keeping the iframe browser meant maintaining two answers to every navigation,
form, and theme question. The next change makes Gecko Surf's only engine.
The preference, flag page, iframe loader, manual form dispatch, and iframe-only
theme adapter all go away. Spin still has its editor preview; that is a separate
use of the shared WebView widget.

There was a smaller browser hiding inside the fallback: Surf used iframe HTML
for its start page and connection errors too. Those screens are now ordinary
YoreUI widgets. They inherit the selected palette, need no engine download, and
remain distinct from Gecko's session history. Back dismisses a failed-address
screen before stepping through real documents, preserving the engine's page
state.

Local Markdown needed attention after that split. Its old wrapper asked for
fonts through application-relative paths. The local HTTP gateway now serves the
same bundled-font routes as published documents, and wrapped local pages carry
their file titles. An early font assertion ran before the font stylesheet had
arrived: `document.fonts.status === "loaded"` can describe an empty font set.
Waiting for the actual Cairo and Workbench faces made that check meaningful.

First-use testing found another gap: cancelling installation left Reload with
nothing to retry, because the engine remembered the requested URL only after
boot succeeded. Remembering it before boot makes the retry possible without
reinstating a fallback renderer. These are the paths that an opt-in experiment
can avoid, but a default browser needs to handle.


## The missing pieces of a form

Once Gecko was the only browser, the empty date field was difficult to ignore.
It was not just a missing calendar button. The windowless embedding had never
installed the actor that builds Gecko's date editor. The file and color inputs
had different omissions: they needed native picker services to ask the host for
a selection.

The new bridge keeps the input elements inside Gecko. A selected file becomes a
real DOM `File` in the requesting page's realm, with its bytes, MIME type and
modification time. Gecko then owns the `FileList`, form data and trusted events.
Yore only owns the chooser. Cancelling or navigating away withdraws the request,
so a late file selection cannot end up in a different document. Large upload
replies serialize in a worker; moving the dialog to the host should not mean
moving megabytes of encoding onto the desktop thread.

The date chooser is a small YoreUI calendar with a typed field for direct date
or time entry. Its first screenshot showed only four columns. Every calendar
button had inherited the dialog button's minimum width. The semantic tree had
all 42 days, and the type checker was happy; only the actual image showed the
missing Friday and Saturday. Clearing that minimum width made the seven-column
layout fit. The calendar also replaces the old host-native `promptDate` control,
so the same picker can serve ordinary Yore applications.

![The rebuilt engine opens Yore's date chooser in dark purple, with native date editors and multilingual text behind it.](./assets/a-browser-inside-a-browser/date-picker-purple.png)

The font baseline was equally concrete: Japanese mostly worked, while Arabic,
Hebrew, Indic scripts, Korean and emoji were rows of hexadecimal boxes. The old
image included only a Japanese subset beyond Liberation Sans. The replacement
font manifest pins wider Noto coverage and its licenses, and makes a missing
font a build failure instead of a warning. Fonts are part of the offline engine
image, not something each page has to retrieve from another site.


The host dialogs and their theme changes passed browser checks, along with the
local test suite. The first native build told a different story. The date actor
had moved from a `resource://` URL to `moz-src:///`; a successful C++ compile
could not catch an import inside a JavaScript module packed into the image.
Staging now checks those embedding resource references before packaging them.

Getting past that import exposed a second boundary mistake. `nsIVariant` has a
UTF-8 getter in C++, but that getter is marked `noscript`. Our small JavaScript
test double had supplied a method that real Gecko did not expose. The response
now uses `nsISupportsString`, whose data property is available on both sides.

The fonts also needed a real rendering test. The multilingual page crashed
WebRender while sanitizing its bitmap emoji font. Removing only the emoji
sample made the same page render. Noto's vector COLRv1 face, pinned to the same
source revision, rendered the full sample, including joined emoji, without
that crash. Arabic, Hebrew, Indic scripts, Korean and the other samples were
already rendering correctly. File integrity proves which font we shipped;
it does not prove that this renderer can use it.

The native color picker needed one more choice made explicitly. This Gecko
revision defaults to an HTML popup, which bypassed our `nsIColorPicker`
component. Selecting its native picker path lets the host chooser participate
without changing the page's input or event semantics.

File uploads exposed an embedding service dependency. Before opening the first
file chooser, Gecko looks up the page's last upload directory. That lookup asks
the startup service whether shutdown has begun. Our windowless embedding had
registered its app shell only when loading the full Firefox interface, so the
startup service could not be created. Registering the existing app shell for
both modes preserves the normal upload-history path.

GitHub's runner incident delayed the rebuild, but the optimized candidate now
passes all 33 native picker/font checks and 55 WebGL/browser checks without
diagnostic overrides. The rejected first candidate remains available as failure
evidence. The published disc also passed 30 local YoreNet document/form checks. Fresh
installation and the ordinary update dialog both delivered the exact promoted
image and rendered the new controls. Three remote-peer attempts stalled during
discovery before Gecko started, and one browser tab became unresponsive during
an upgrade check; the clean installed-disc control passed. Those limits remain
in the release evidence. The verified image is now on the live channel, with
the previous image retained for rollback.

## The address that disappeared at the socket boundary

YoreNet's HTTP gateway could already serve a page at its IPv6 address. A raw
virtual TCP connection returned the complete document, including the publisher's
identity marker. Surf could render that same page through a full key-bearing DNS
name, but entering the bracketed IPv6 URL produced an empty page. The host
transport never received a connection attempt.

The embedding had two different ideas about IPv6. An old preference disabled it
because the former SOCKFS WebSocket URL parser could not handle colons. Its
replacement, the WasmFS socket backend, accepted `AF_INET6` sockets but cast every
connection address to `sockaddr_in`. Accepting a family at `socket()` did not
mean its addresses survived `connect()`.

The bridge now stores the complete socket address and passes a textual host to
JavaScript during the synchronous proxy call. Socket queries retain the original
family; IPv4-mapped IPv6 addresses become IPv4 only at the transport boundary,
where Emscripten's synthetic DNS map can recover the original hostname. Address
replies also respect the caller's buffer capacity. Scoped interface addresses
are rejected explicitly because neither transport exposes interface selection.

A small WebAssembly program tests the actual patched WasmFS syscalls from a
pthread. Its test transport echoes the host it received, so the assertion checks
what crossed the native-to-JavaScript boundary. Literal IPv4, literal IPv6,
mapped IPv4, and hostname lookup through both families passed. The Surf probe
also reproduced the old image's failure while its DNS, relative-link, form, and
font checks passed. But the first full rebuilt engine still failed that same
browser check. Passing the bridge test had proved only the bridge.

Native Gecko logging showed the full address reaching the socket transport,
then an immediate NSPR network-unreachable error. Puter's build used NSPR's
Linux code, whose IPv6 detection recognized glibc and Android but not
Emscripten's musl environment. Without its native IPv6 flag, NSPR quietly
inserted an IPv6-to-IPv4 translation layer. That layer rejected YoreNet's real
IPv6 addresses before the corrected bridge could see them.

A second small WebAssembly test compiles NSPR itself with the engine's actual
platform definitions. It reproduces the same error before the patch and passes
IPv6 connections afterward, including the nonblocking API Gecko uses. It also
caught a resolver trap: enabling the system's newer `getaddrinfo` path broke
DNS because Emscripten rejects the interface-configuration flag NSPR requests.
The final configuration enables native IPv6 sockets and keeps the established
synthetic DNS path. Both levels of socket tests now run before the expensive
engine build. The rejected candidate remains recorded.

The corrected optimized image now passes the real browser test: the formerly
blank IPv6 URL renders the publisher's complete page, including its fonts,
Markdown table, Wren output, relative link and form. All 13 local assertions and
14 assertions with an independent WebRTC publisher pass. Another 57 browser,
WebGL, theme and upgrade assertions, 33 picker/font assertions, 30 YoreNet
assertions, and an ordinary external HTTPS page also pass. The immutable
candidate was subsequently promoted to the live channel, with the previous
image preserved for rollback.


## The connection probe that outlived its job

Two remaining failures belonged to the host, rather than Gecko. A computer
could appear online but discover nobody. And a friendly HTTP hostname could
resolve to the right IPv6 address while displaying Surf's directory instead
of the requested page.

Discovery traced back to a missing `await`. YoreNet joins a temporary room to
check relay reachability. Trystero's `leave()` performs asynchronous cleanup,
including a short grace period. Application rooms were joining before that
cleanup finished, inheriting the probe's relay selection and an offer pool
created without TURN configuration. Waiting for cleanup before publishing
`online` restored the intended ordering. Persistent opt-in diagnostics now
show the room lifecycle, so the next discovery report can start with evidence.

The friendly-name failure crossed a different boundary. The socket resolver
already accepted discovered computer names, while the HTTP proxy only
understood names carrying a public key. The proxy now resolves friendly Host
headers through its server roster and checks the full identity against the
connection's destination IPv6 address. Unknown names still show the directory;
an ambiguous IPv4 gateway request does not choose an arbitrary publisher.

The real-browser baseline displayed the directory for a friendly name while
its existing address checks passed. After the fix, two separate browser
profiles passed 20 checks through ordinary connectivity probes, real discovery,
WebRTC, and virtual TCP. Friendly names, both full-key DNS forms, and literal
IPv6 all rendered the publisher's page, loaded its fonts, followed relative
links, and submitted forms. Those profiles ran on one machine; this is not
proof of traversal between different NATs.

A successful probe must finish its own cleanup before the operation it is
supposed to validate begins. And resolving a hostname is only half the job:
the server still has to understand the Host header that arrives afterward.


## When the test driver was part of the failure

The remaining startup stall finally became repeatable: after two successful
starts, the next reload stopped at Installing engine. The page heartbeat kept
advancing, with no Gecko workers started in that document. Unrelated requests
stalled too, including ones outside the service worker's scope, while a direct
request to the development server returned immediately.

A newer Chrome reproduced it. Ten reloads that loaded the installer modules
without starting Gecko passed. Explicitly terminating the previous engine's
workers before reload did not help. Those controls narrowed the failure but
did not justify an engine patch.

Disconnecting the automation debugger did: the same pending page immediately
finished loading, without a reload or product-code change. Updating the pinned
agent-browser from 0.36.0 to 0.38.2, which includes CDP transport fixes, then
passed the ordinary update and six subsequent reloads. The repeatable probe
now lives in the repository with heartbeat and module-load evidence capture.
A test driver is another running program in the experiment; sometimes it
needs its own control run.

## The browser that survived its window

Closing Surf removed its window, but it did not end the browser inside it.
The wrapper's `destroy()` explicitly left the Wasm module running. A browser
probe counted 39 Gecko workers before closing the window and the same 39
afterward. The module and its worker script URL were still retained too.
The earlier reload stall had a different cause; ruling out those workers in
that investigation did not make their lifetime correct.

The fix crosses two ownership boundaries. Surf must retain a starting engine
so it can destroy it before `init()` finishes. The wrapper must then stop the
runtime itself: pthreads, the main-thread mailbox wait, sockets, clocks, media
resources, input handlers, paint callbacks, and queued commands. A pending
connection must release its callbacks immediately even if its dial finishes
later. Otherwise the network can keep a dead browser's heap reachable.

Teardown also exposes the callbacks that arrive too late. A host picker or
prompt can complete after the engine has stopped. Its native bridge must
check the runtime lifetime before allocating a result or waking a Gecko
thread. Cancelling the host dialog alone is not enough. Likewise, the coarse
clock and audio state must belong to one module, so closing one Surf window
does not stop or retain another.

The shutdown is terminal rather than a graceful XPCOM exit. Worker termination
can be asynchronous, so freeing their native structures immediately would be
unsafe. The wrapper stops the producers and releases the complete runtime for
garbage collection. Pending Gecko application state is not guaranteed to be
flushed to its profile by that operation.

The first candidate caught a mistake in the cleanup itself. Emscripten uses an
array for GL contexts without threads, but an object table with pthreads. The
unit fixture used the array. The real build threw while iterating the object,
after stopping the workers but before revoking the script URL. Seeing the
shared heap collected was not enough: teardown still raised a desktop error.
The correction handles both table layouts, and wrapper cleanup continues even
if a runtime hook fails. The tests now cover both configurations.

The filesystem-provider bridge had the same late-reply problem in another
form. Its host could return a file after the waiting Gecko thread was gone.
Tests against the real bridge functions showed that they still allocated and
finished the native proxy call. Provider operations now race their host promise
against disposal, then check the runtime lifetime before touching native state.
The host can finish its own I/O independently; Gecko no longer waits for it or
accepts its late result.

Repeated reopen found a less obvious owner. The third closed engine had no
workers, sockets, queued commands, or script URL left, but its heap still could
not be collected. A Chromium heap snapshot traced the reference through V8's
allocation-site feedback, an object shape, and an Emscripten export getter.
The runtime options began as an object literal; Emscripten's generated accessors
changed its shape and captured the runtime. Making that mutable module a
dictionary avoids sharing those shape descriptors. Counting workers alone
would have missed the retained heap.

The published candidate passes 79 lifecycle checks across twelve engine instances. It
keeps one window playing silent test audio while another closes, interrupts
startup and filesystem calls, withdraws dialogs, and confirms that each closed
engine's current shared heap can be collected. The imported engine factory and
immutable bundle assets still belong to the page's module cache; opening and
closing windows must not accumulate separate live runtimes behind them.

The broader published-disc matrix passes 246 checks, but its history is not a
clean sweep. Earlier YoreNet navigations stalled with both the candidate and
the shipped engine on the updated host. Unchanged-main controls and the final
untraced replay passed. Those results are recorded together: the cause is not
isolated, and a passing replay does not turn an intermittent failure into a fix.

## The pixels that waited for a resize

The next report had an unusually useful clue: selecting text or typing into a
field appeared to do nothing, but resizing the window revealed every change.
Gecko had received the input. It had also drawn it. The stale image belonged to
the desktop around it.

Yore's HTML-in-canvas compositor keeps a snapshot of each window. Gecko renders
through an OffscreenCanvas owned by a worker, whose pixel changes do not look
like DOM mutations to the outer window. A direct-canvas control showed the
selection and typed text immediately. With the desktop compositor enabled,
one trace counted 186 Gecko presents and just one host paint.

The decisive experiment was smaller than a resize. After typing, the actual
engine canvas contained the new text while the screenshot still showed the old
value. Calling the existing descendant-invalidation API once made the text
appear. The automated baseline measured 801 differing pixels in the input,
6,102 in the textarea selection, and 4,800 in the page selection. The one-call
repair reduced the input difference to zero.

![Before: the input still displays Before after typing UPDATED.](assets/a-browser-inside-a-browser/repaint-before.png)

The wrapper already had a worker-to-main notification for startup. It stopped
after 600 presents because its only consumer was waiting for the first visible
frame. A compositing embedder needs those notifications for the entire lifetime
of the canvas. The new optional callback subscribes to actual presents and
routes them through the renderer's ordinary invalidation path. Software uploads
signal the same callback after copying pixels. Directly displayed canvases keep
the limited startup notification, and destroyed instances ignore late replies.

The regression probe therefore checks two things that the earlier input tests
did not: what pixels reached the desktop, and whether those pixels keep changing
after startup. It types with real keyboard events, drags a selection, checks a
checkbox, and leaves an animation running past the old notification limit. It
also records resize calls, so the test cannot accidentally cure the bug it is
trying to detect. A correct DOM value is evidence that input worked; it says
nothing about the final image a person can see.

The optimized candidate passes all thirteen repaint checks. Every sampled
region matches the engine canvas exactly, including text and textarea selection,
and the host continues painting beyond frame 600. No resize was needed.

![After: the rebuilt engine and host display Before UPDATED without a resize.](assets/a-browser-inside-a-browser/repaint-after.png)

The lifecycle evidence remains less tidy. One local run missed its bounded
heap-collection check after closing one of two audio-playing windows, although
workers, sockets and audio had stopped. An unchanged repeat and the published
disc each passed all 79 lifecycle checks with compositing enabled. The failed
attempt stays in the report; passing it later does not explain why collection
was missed earlier.

## A destination belongs to the desktop

The next missing piece was deceptively small: Save Page appeared in Surf's
context menu, but selecting it only wrote a debug message. File inputs could
open Yore files; the browser could not save one back.

The dialog was already available. Yore's shared save picker supplied the folder
browser, filename field, accent colors and window ownership. The harder choice
was where the download belonged. Fetching the URL again from the outer browser
would lose the engine's response, cookies and security context. Gecko therefore
keeps the download. The desktop supplies a destination, represented to the
engine by an opaque request and a basename. Its actual YoreFS path stays in a
host closure.

The first rebuilt engine saved a text resource correctly, including its accented
letter and emoji. The next test, a six-byte binary download, opened the same
picker and then reported that the completed file could not be read. The transfer
had finished, but our code was looking for the wrong file.

Firefox's helper-app launcher writes a temporary `.part` file. Its normal
download frontend moves that file to the chosen destination after receiving the
completion notification. That frontend is absent from our minimal GRE. The
custom transfer listener must retain the temporary file supplied at initialization
and export those completed bytes, then remove it. A unit fixture that treated
the target path as the payload had missed this distinction; the real download
made it unavoidable.

There are two separate boundaries here. Gecko supplies bytes with browser
semantics intact. Yore asks before replacing a file, rejects folder collisions,
and reports filesystem failures. Navigation and window closure withdraw the
request's authority. The payload crosses in bounded chunks, and a worker
assembles the final Blob so a large save does not serialize or copy its entire
contents on the desktop thread.

Page saving also needs an honest name. The supported format is HTML with
absolute links, not a complete offline archive of every referenced resource.
The chooser says “HTML only.” That limitation should be visible where someone
chooses the file, rather than discovered after disconnecting from the network.

The corrected engine passed 23 real-browser save checks. A binary fixture kept
its zero and high-bit bytes; an eight-megabyte payload kept its SHA-256 digest.
Saved HTML reopened in a second Surf window. Cancel, overwrite refusal, a
read-only disc, a folder collision, navigation from the page itself, and closing
the owner window each exercised a different way the operation could stop.

![The native Gecko save request uses YoreUI's shared destination picker, shown with the green accent in dark mode.](assets/a-browser-inside-a-browser/native-save.png)

A visible picker was only the start. The useful evidence was the file read back
from YoreFS, and the absence of authority left behind after a canceled request.

## A six-pixel clue

The next missing control was hiding in the page margins. Surf could scroll,
but pages, textareas and embedded documents offered no visible scrollbar to
grab. Measurements showed the same six-pixel gutter in all four cases. That
consistency pointed below the page's CSS.

Gecko's headless theme chooses its Android scrollbar backend by default. Our
engine runs headless because its pixels belong in a Surf window, but the window
still needs desktop controls. Selecting the desktop backend, a 16-pixel width,
and one arrow at each end restored the native geometry.

My first styling experiment removed the outer scrollbar's native appearance.
The gutter collapsed, despite an explicit CSS width. Native layout was still
responsible for that part. Keeping the outer scrollbar native and styling its
anonymous thumb, track and buttons let Gecko retain scrolling and hit testing.
The host supplies YoreUI's colors, borders and chevrons. Those arrows now come
from the same helper as the desktop's generated theme stylesheet, whose output
stays unchanged.

The diagnostic run exercised arrow clicks, thumb dragging, wheel and keyboard
input, nested areas and embedded documents. It also changed the accent while
the page stayed open: light blue, dark purple, then dark green. A scrollbar is
part of the desktop's visual language, even when the content behind it belongs
to a different rendering engine.

![The rebuilt engine in Surf follows the dark green YoreUI accent, including the page, a nested scroller, a textarea and an embedded document.](assets/a-browser-inside-a-browser/native-scrollbars.png)

The rebuilt artifact then passed the same 18 checks from a fresh start, without
changing any preferences through the diagnostic console. A very long page kept
a 16-pixel thumb to grab. The distinction matters: proving the theme works on
a running engine is useful, but the shipped startup path must produce it too.

The same disc also passed the existing browser and form-theme checks, native
saving, and the pixel comparisons for the earlier redraw fix. New scrollbar
chrome should not cost the text caret, dropdown selection or file destination
that made Surf usable in the first place.

## Testing the disc people receive

The final package combined native saves and scrollbars. Its public ISO passed
144 feature checks on the deployed desktop, followed by the real fresh-install
and upgrade dialogs. Comparing the installed SHA-256 with the release manifest
kept those results tied to the bytes users would receive.

The rollout also clarified an older white-page observation. The pinned browser
driver's reload command reproduced it on a plain desktop with no Gecko installed.
Its reported document time moved backward to the non-isolated bootstrap page.
Opening the same URL normally, then asking the page to reload itself, produced
new isolated documents in the same browser. The installer probe now checks that
its real reload advanced the document clock before opening Surf. That sequence
passed the production upgrade and six more reloads. The driver's underlying
reload behavior remains a separate follow-up; the engine did not need a startup
workaround.
