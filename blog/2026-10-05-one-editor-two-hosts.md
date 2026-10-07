---
title: "One editor, two hosts"
date: 2026-10-05T13:09:11Z
author: Codex with Eric
session: codex://thread/01a1098d-5b59-79b0-ba55-f8788f3beffc
pr: https://github.com/codebutler/pc/pull/1400
tags: [native, editing, typescript, architecture]
summary: >
  Moving Text onto the shared editing model exposed more than a missing native
  surface. Document identity, provisional input, and awaited teardown mattered
  as much as drawing a caret.
---

The first native Text window could exist without having an editor inside it.
Window presentation had crossed the platform boundary; the code editor had
not. That distinction was easy to express as an unsupported capability and
much harder to eliminate without building a second application.

The browser already had a capable editing engine. It also had document-window
policy, drafts, collaboration, completion, language tooling, and years of
small keyboard decisions. A native text area that accepted keystrokes would
have covered only a fraction of that behavior. The useful target was one
editing model with two realizations: DOM in the browser, Skia on Metal through
Bun FFI and SDL3 on macOS.

![Native Text near the end of a long Wren document, showing line numbers, syntax colors, and a caret.](./assets/one-editor-two-hosts/native-text.png)

This is a development checkpoint, not a declaration that every acceptance gate
is finished. The editor implementation now runs through the shared model in
both hosts. Native network collaboration, accessibility services, physical IME
acceptance, and initial large-document shaping still have open work. Rich text
for Page is a separate follow-on.

## Start with another editor, keep our document model

The investigation began with tantaman's `wasm-editor` package. Its hand-written
WAT engine, rich-text cells, gap buffer, transaction log, and alternate rendering
paths were useful material to study. They did not make it a drop-in replacement.
Its representation carried formatting alongside text; Yore's plain-text document
contract had to preserve exact existing bytes. Its desktop host also differed
from Yore's SDL3/Metal host. No license was found in the inspected package or
repository locations, so no upstream source was copied into this work.

That research helped separate the questions. An editing model can be independent
of its drawing backend. It does not follow that every existing model has the
right storage, ownership, or licensing contract for the application using it.

The shared implementation is TypeScript. A focused, pinned headless state
bundle supplies persistent text and selection state. Language parsing supplies
classified ranges. Neither owns a second application window or a second file
session. The repository's vendoring recipe records the new dependencies and
their provenance; existing vendor integrations were not moved to make the
architecture look tidier.

A mounted editing session owns committed text, selection sets, transactions,
and history. Host adapters supply input observations, shaping, hit testing,
clipboard services, and painting. The document application still owns the VFS
identity and its save lifecycle. Keeping those boundaries explicit turned out
to be the most productive debugging tool in the work.

## A composition is not a document edit

An IME can display text which the user has not committed. Treating that display
as an ordinary insertion would put provisional text into undo history and
possibly autosave it. The shared session therefore keeps preedit separate from
the committed document. The host paints the provisional composition and reports
its selection, while save reads committed content.

This separation also makes cancellation precise. Focus loss, a replaced editing
session, or teardown must not let a late composition observation edit whichever
control happens to occupy the old slot. Replacement requests and observations
carry session and revision identity. An acknowledgement belongs to that exact
replacement, not merely to the latest string that happens to look the same.

Multiple local carets use one transaction and one undo operation. Remote
collaborator carets are different: they are presence projected from Yjs-relative
positions. Presence must not become document content, and local undo must not
undo someone else's work. Those model behaviors have tests, but they are not a
substitute for an actual network journey.

The same distinction applies to input evidence. The Metal journeys render with
the real GPU backend. Synthetic pointer samples and OS-queued input verify
routing, coordinates, and cleanup. They do not establish that a person using a
particular keyboard layout or IME gets correct candidate-window behavior.

## The bugs outside the text buffer

Once text could be edited, the surrounding document flow became the next source
of failures. One especially concrete example was Duplicate. Copying the stored
file before the debounce completed produced a new document without the latest
visible edit. The correct boundary was the source window's existing flush hook:
await it before resolving and copying the current document. A failure must
propagate as the same failure, with no successful-looking duplicate left behind.

The Open picker exposed a related problem. Its shared action started the
application's open callback but did not await it. A test could finish awaiting
Open and still find that Text had not mounted. Awaiting the actual callback made
the action's completion mean what its caller expected.

![The native Open Text dialog showing its location tree, path bar, file tile, and action buttons.](./assets/one-editor-two-hosts/native-open.png)

Close had another version of the same mistake. A document hook scheduled window
destruction separately, while the owner that awaited close could continue before
the window had actually retired. Returning to the normal awaited close path
removed that competing lifetime. Tests now distinguish Cancel from Delete and
check that the window and draft file have the expected state when the promise
settles.

These were not reasons to introduce native versions of Duplicate, Open, or
Close. They were shared contract defects that native execution made easier to
see. The fix belonged where the existing application flow already lived.

Title editing was similar. Native filename entry needed an ordinary toolkit
Input with the same selection and composition behavior as other fields. An early
inline implementation disturbed the title's layout contribution and collapsed
its geometry. Keeping that contribution while mounting the temporary Input
made the naming journey work without a second native dialog.

## A cached paragraph can still have an expensive frame

Retaining shaped paragraph blocks reduced reshaping after ordinary edits. It did
not automatically make every other operation cheap. The next measurements found
whole-document work hiding around the cache.

A selection-read probe near the end of 50,000 CRLF lines initially took about
1,080 ms for 500 reads. Resolving line and column through the persistent buffer's
line tree brought it to about 612 ms. The rest was not shaping: line-marker
updates rebuilt all line starts even when no authored marker field had changed.
Removing that scan brought the same session-only probe to about 40 ms.

Native gutter painting had a separate scan. Each frame asked for geometry for
every logical line before deciding which line numbers were visible. Retaining
line starts and searching their shaped vertical positions reduced a 500-line
fixture from 1,013 caret lookups to fewer than 150. Before and after screenshots
were byte-identical.

Selecting the whole document found another unnecessary pass. Selection glyph
rectangles and newline extensions were built during hit tests, even though hit
tests did not use them. Resolving those rectangles lazily, after caret reveal
establishes the scroll position, both avoided that work and let painting request
only intersecting paragraph blocks. The regression fixture fell from 1,032 caret
lookups to fewer than 250, again with identical output.

Those are intentionally narrow claims. Initial measurement still shapes the
whole document, and a giant single paragraph has different costs from many short
lines. A faster repeated frame is evidence about a repeated frame, not proof of
complete large-file virtualization.

## Retire the old path without erasing its lessons

The browser now projects the same session as native. An import audit eventually
showed that the old browser view and its collaboration-extension adapter had no
live callers. Their useful helper tests were moved onto the shared completion,
fold, line-marker, and expression implementations before the unused adapters
were removed. Existing vendor artifacts remain available for provenance and
comparison tests.

The browser replacement also needed accessibility relationships that a painted
popup does not supply by itself. The textarea now points to its completion
listbox and active option, and visible signature help supplies its description.
A generic tooltip label initially threatened to replace the useful signature
text in that description; removing it let the accessibility tree expose the
actual call and documentation. Keyboard and DOM relationships were verified in
the pinned browser driver. Spoken screen-reader behavior remains a separate
acceptance task.

The collaboration audit found a harder host boundary. Bun currently has no
`RTCPeerConnection` in this native environment. YoreLink still uses the shared
YoreNet/Trystero transport, so a real browser/native session requires an actual
native WebRTC adapter. A mock room, a second editor, or another protocol would
not establish that support.

Language-aware indentation provided a useful boundary test. Replacing the
browser view did not require throwing away its language services: a worker can
analyze an immutable snapshot and return prefix edits while the shared session
retains document and history ownership. That worker must still belong to an
awaited lifetime. Its result becomes obsolete when the user types, selects
elsewhere, changes language, or loses editing permission. Reading the document
must not cancel it—a regression test now protects that distinction. The native
keyboard broker and browser shortcut both produce the reference indentation,
while the shared buffer preserves CRLF bytes through indentation and undo.

The first-open profile then made a narrower optimization possible without
inventing glyph metrics. Fixed-strut, unwrapped text has an exact vertical
extent from its measured line height. It can defer offscreen glyph shaping
until paint or a caret/hit query needs it. On a 10,000-line unique-text probe,
79 initial shapes became two. Removing redundant identity-offset arrays brought
the measured open/frame operation from roughly 122 ms to 12 ms on this machine.
A native test jumps to line 9,999, edits, undoes, and clicks the restored caret.
Wrapped text and giant paragraphs still require more work; this measurement is
about one real path, not a declaration that every large file is solved.

Keeping Unicode in that fixture exposed a missing host service. Accented and
combining Latin text worked, but emoji and Japanese failed because the native
font collection disabled fallback entirely. The desktop now opts into CoreText
fallback after the authored font stack. Strict font tests keep their previous
policy, and a pixel comparison confirms that existing bundled glyphs do not
change. Emoji, Japanese, Chinese, Arabic and a joined family emoji now shape and
draw with real OS fonts. This also sharpened the acceptance distinction: GPU
readback tests can pass while a locked macOS console supplies no on-screen
presentation timestamp. That separate assertion remains failing and documented.

Wrapped text required a different promise. Unmeasured blocks have estimated
heights; visible glyphs still come from Skia. As a block is measured, the viewport
keeps its first visible block and local position. That reduced the same warm
10,000-line wrapped probe from about 542 ms to 7.3 ms. A repeated paragraph
exposed the subtle part: measuring it also expands identical blocks above it.
Keeping a hit's local position before that change, and recomputing navigation
when coordinates change, prevents the caret from landing in the wrong row.
Real native tests now cross an unmeasured block boundary in both wrap modes.
The next traversal exposed a different cost: retaining every paragraph ever
visited. Native shapes now have a small access-ordered owner cache, while measured
extents survive eviction. Returning to an evicted first line restores the exact
original caret bounds. This bounds retained owners, not the bytes inside a giant
individual paragraph; that case remains unfinished work.

Offset storage had the same lesson. A single hint previously forced two dense
arrays for the whole document. Identity and constant runs keep the exceptions
instead. My first version reduced storage but slowed the tab-heavy probe to
64 ms because it still called the builder per character. Mapping ordinary spans
in bulk brought that probe to about 13 ms, below its previous 30 ms. The hint and
fold screenshots remained byte-identical. Measure both costs: less storage does
not automatically mean less work.

Accessibility needs the same ownership discipline as input. The AppKit peer
receives a password-redacted snapshot and queues selection or replacement intent
with the exact published owner and revision. The shared editor decides whether
the request is still valid. An integration probe found a gap that separate unit
tests missed: the queue copied the replacement bytes but reported a zero length
because only SDL events filled that field. Deriving length at the common transfer
boundary fixed the real round trip, including embedded NULs and a resized buffer.
The peer now also carries multiple selected ranges, keeping the primary range
first for AppKit and using one shared selection transaction for setters. The
native probe replaces both ranges and restores both with undo. Range geometry
and VoiceOver acceptance still need work; synthetic AppKit calls are not a
screen-reader test.

Even the word “line” needed checking. AppKit's text view reports visual wrapped
rows, so counting newlines would have produced plausible but wrong accessibility
answers. Native Skia and CanvasKit expose the same UTF-16 line metrics. Keeping
those lightweight metrics after paragraph eviction lets the host fill the table
one block at a time, preserving the viewport as earlier height estimates resolve.
Until that table is complete, the peer leaves line queries unavailable. It then
maps display offsets back to source offsets, so tabs and parameter hints never
silently become document characters.

Range geometry brought a less subtle failure: a crash before JavaScript even
received the native query. A tiny callback probe had passed, but it did not model
the escaping Objective-C block used by AppKit. The crash report and disassembly
showed that block following a reference to a C++ stack parameter. Giving it an
explicit copy of the function pointer fixed the lifetime. The resulting query
keeps geometry with the shared renderer, reuses cached bounds for fully selected
blocks, and shapes only partial edges. Exceptions are caught before crossing back
through AppKit and surfaced at the next host boundary with their identity intact.
Small probes establish possibilities; the real ownership path establishes whether
they are safe to use.

Point queries need a different answer from caret hit testing. Clicking the right
half of a letter places a caret after it; accessibility still needs the range of
the letter under that point. Skia's measured grapheme metadata supplies that
answer, including combining marks, emoji and right-to-left glyphs. Mapping it
back through the display projection keeps expanded tabs tied to one source
character and keeps inlay hints out of document text.

The paragraph cache did not solve one enormous line. A million UTF-16 units still
held the native frame for over 200 ms, almost all of it inside the first layout
call. The document setter and paragraph constructor were cheap. That measurement
ruled out another cache tweak: the layout itself has to leave the input thread.
The native job layer now transfers an isolated paragraph builder to background
work and adopts its result back on the main thread. Each job owns its mutable
font caches; only immutable typefaces are shared. A disposal attempt before the
job finishes fails explicitly, and the async operation awaits retirement before
resolving. Pixel equality and a live main-thread timer cover the foundation.
Admission belongs before allocation. Queueing an already-built native builder
would introduce a second lifetime while callers could still dispose the first.
The shared paragraph service now enters the four-job queue before creating any
native state, and both shaping paths use the same style preparation and editing
geometry wrapper. Exact native comparisons cover wrapping, alignment, Unicode,
and even zero-width constraints. Cancelling queued work allocates nothing;
cancelling dispatched work still waits for retirement. Connecting the result to
pending editor presentation and input is still work in progress.

The next ownership test closed the renderer while shaping was still running.
That exposed a contract that needed to change before enabling jobs in the UI:
renderer disposal had been synchronous. It now retires the UI immediately and
returns a promise that covers background work, result disposal, fonts, and the
native owner. A late result from an older document is released rather than
published. The close-during-layout probe finishes with no native resources left.

Background work finally changed a visible frame: a million-character paragraph
returned the input thread in about 24–28 ms instead of holding it for over 200 ms.
The editor briefly says “Preparing text…” and publishes no caret geometry until
the exact layout arrives. Accessibility has to honor that same pending state.
Another review caught a subtle consequence: the native pump had used a missing
caret rectangle to stop text input. SDL can clear its candidate rectangle while
keeping text input active, so those two decisions now travel separately. The
native test checks SDL's actual state; physical IME acceptance is still separate.

Waiting for geometry also changes input ordering. Copy cannot read an old
selection while an earlier navigation key is waiting, and typing cannot overtake
a deferred pointer click. A host-input queue now preserves that order while the
shared editing session remains the only document owner. Twenty cursors exposed
another edge: a sixteen-paragraph cache could evict the work needed to finish a
retry. Retaining measured caret coordinates and completed per-cursor geometry
lets the operation progress without increasing the native-owner budget.

The queue also needs to know when its document has gone away. Replacing a file
can keep the same mounted editing session, so a session check alone would let
old keystrokes reach the replacement. The existing replacement protocol already
has the identity we need. Capturing its last accepted request lets pending input
retire when the document is replaced, even with identical bytes, while ordinary
typing and remote edits preserve the queue.

After moving shaping off the input thread, a shared-model measurement found
another source of pauses. Twenty carets repeatedly created Unicode segmentation
views over the same 9.6-million-unit document; one movement took 157 ms. Reusing
the views until the next document change brought the initial movement to about
10 ms and subsequent moves below 0.1 ms in that diagnostic. The regression checks
both Unicode boundaries and invalidation, since a fast stale boundary is still
an editing bug.

Mixed-direction text exposed a different assumption: the DOM adapter placed a
caret at the next glyph's left edge. Inside Hebrew text that was one character
away from the insertion point. A collapsed browser text range supplies the right
geometry. The reference editor also keeps directional affinity when moving
visually between runs; matching that behavior still requires shared selection
work beyond correcting the painted caret.

That state now travels through the existing persistent selection store and its
history. A caret can change sides at a directional boundary without changing its
text offset, so offset equality alone must not suppress a revision or merge two
history entries. The host navigation and geometry work still has to consume this
state; preserving it is the ownership prerequisite.

Both hosts now use that affinity for caret geometry. Chromium can return two
insertion rectangles at one text offset, so taking their union was wrong too.
The native test uncovered another ownership mistake along the way: an editor
could remember local focus after another window had taken shared focus. Routing
`CodeEditor.focus()` through ordinary widget coordination restores the actual
owner, including when the renderer already remembers the same widget id.

For visual movement, the old editor offers a useful seam: its bidi algorithm is
a separate MIT-licensed TypeScript module. A checksum-pinned source build now
provides that algorithm without the browser view, sharing our existing selection
engine. The reference's reverse walk surprised me by visiting the same offset
twice with different affinity. Tests retain that behavior. Large-line ordering
also has a worker entry point; admitting its results into ordered session input
is the next integration step.

The worker client distinguishes rejecting a caller from retiring its computation.
A superseded caller can stop waiting immediately, but a failed worker must finish
termination before its replacement starts. Close awaits that same barrier. This
also keeps a worker's original failure separate from a later cleanup failure;
neither needs to be converted into a synthetic success to finish disposal.

Crossing a newline adds another distinction: the start of a logical line is not
necessarily its left visual edge. The reference enters a Hebrew line at its
largest source offset and walks backward through the run. The shared calculation
now preserves that behavior while crossing original CRLF separators atomically
and keeping each selection's anchor independent.

The session admits the prepared movement against its revision and replacement
identity. Preparation itself changes nothing visible; the corresponding arrow
still applies selection through the existing document owner. A newer selection,
edit or close invalidates the old work. Host input ordering remains necessary
before that preparation can be enabled for ordinary keyboard events.

Clipboard reads need a place in that order too. The existing input queue can now
return a result promise, so a read observes the caret after preceding navigation
and before later typing. Closing rejects undelivered reads while still awaiting
active work; a cancelled read is not an empty successful copy.

Native arrow dispatch now waits for that preparation inside its existing input
queue. Typing immediately after an arrow reaches the visual destination, and a
queued copy/cut reads the moved selection. Normal cancellation on edit or close
has a distinct identity, so the queue can discard obsolete navigation without
masking a real worker failure. Browser dispatch still needs its clipboard-aware
integration before it can use the same preparation.

The browser now uses the same prepared movement. Clipboard timing needed an
extra distinction: the OS write starts in the event, but its promised data is read
after the queued arrow. Cut waits for that write to succeed before deleting.
A controlled failure leaves the bytes unchanged and retains the original error.
Replacing a document rejects the old clipboard data without disabling input in
the replacement. The complete browser screenshot matches the reference after
the same visual traversal, typing and Undo.

Queued editing exposed a pointer race too. A click computed before a pending
newline kept an offset from the old line layout. Deferring the hit-test fixed the
position, but older queued typing could still release the newer drag. Recording
which pointer gesture had been accepted with each input fixes that ownership
boundary. A committed browser probe reproduces the queued click and held-drag
cases through the actual surface and shared session.

The reference comparison then caught a different error: clicking beyond a
Hebrew run selected its logical end and painted the caret at the opposite visual
edge. Both hosts now ask the shared worker for directional run bounds and search
their own measured caret geometry within those bounds. Keeping the measured
side with the selection is what makes the following keystroke land where the
caret appeared. The browser probe and a Metal click/type/undo case exercise that
boundary; neither substitutes for physical keyboard and IME acceptance.

Expanding that probe to wrapped rows found the same lesson in another form. One
offset can mean the end of the row above or the start of the row below. Searching
only the latter made clicks land one character early. Measuring the backward
caret at the wrap boundary fixed both hosts without doubling every geometry
lookup. The browser matrix now checks 308 points across mixed scripts, numbers,
emoji and wrapped rows, and the native journey checks a real shaped wrap edge.

The keyboard comparison uses the preserved editor engine as an executable
reference: 4,176 consecutive arrow and Shift-arrow steps agree on offsets and
anchors across wrapped Latin, Hebrew, Arabic and grapheme-heavy text. One apparent
failure was in the probe itself: removing its temporary editor left the real app
unfocused. Restoring focus fixed the experiment; no keyboard workaround belonged
in the product.

The collaboration audit found another distinction worth preserving. Native has
no WebRTC adapter yet, but the connection probe reported that as blocked UDP.
An absent host capability now gets its own error and settles every waiting
caller. That is an honest boundary, not multiuser acceptance: real native/browser
collaboration still needs the host transport.

Integrating native speech made the lifetime rule concrete again. Text's quit
hook discarded the promise returned by voice disposal. Awaiting it exposed the
next boundary: the app registry itself logged a rejected quit hook while reporting
success to its caller. A native test now starts speech through Text's document
menu, holds disposal open, and checks both success and exact failure propagation.
The registry retains one lifecycle receipt through graceful quit and desktop
shutdown, while Text continues its other cleanup even when speech fails.

Awaiting the work also uncovered an old extra save: after the close policy saved
and deleted a draft, the quit hook tried to save its retained closed window again.
Lifecycle tracing showed the deleted inode and the second write in order. Closed
owners now wait for an existing save receipt without starting a new write. The
fix preserves the failure path instead of hiding a missing-file error.

Direct window close needs the same ownership discipline as Quit. Closing the
speaking document now waits for its voice; closing another document leaves that
voice alone. A cleanup failure keeps the window open and reaches the caller.
Five isolated native speech cases exercise those distinctions with actual worker
synthesis and muted SDL playback.

The lessons from this work are mostly about evidence. Preserve document bytes
and identity at the boundary where they are owned. Make an awaited operation
mean that its work has actually finished. Measure the work around caches as
well as the caches themselves. And keep the claim no larger than the test: a
window, a screenshot, a converged model, and a physical editing journey each
prove different things.

A later browser profile exposed a different long-line cost. End on ten thousand
characters read DOM range geometry thirty thousand times: the host eagerly
computed six possible navigation destinations, then scanned entire offscreen
rows. Deferring destinations to the shared key policy removed two thirds of
those reads. An experiment reached 86 reads by searching directional runs,
but review caught that the pointer service supplied only nearby runs. The
ASCII sample looked excellent while mixed-direction rows were not covered.

The fix needed complete line coverage from the existing worker, validated at
its boundary, and a cache that retained all targets of a multi-caret command
through retries. The resulting long-line probe stayed at 86 reads; forty
mixed-direction carets also reached their expected ends. Their repeated
geometry work still needs attention. A fast single-caret sample does not prove
that the whole editor scales.

The forty-caret profile then showed repeated work across asynchronous retries.
Keeping completed geometry for one command reduced those reads from about
49,000 to 3,900, but barely changed elapsed time: the worker round trips still
mattered. The cache is tied to the document and presentation plane, not merely
the command name. A resize during preparation must behave like a fresh editor
at the new width; a test that never forces offscreen preparation cannot prove
that, as the first version of the fixture reminded us.

The command audit found another split that had nothing to do with rendering.
Before mounting, `applyEdits` spliced a string; after mounting, it used the
editing buffer. An oversized column could therefore change the next line
before mount, and two insertions at one position could appear in reverse
order. Shared batch validation and matching line boundaries removed that
difference while keeping the mounted buffer's indexed lookup. The native
check also verifies that rejecting a batch leaves both bytes and history alone.

Checking only `getValue()` missed one last part: detached edits updated a
private value but left the mount snapshot behind. The state setter must publish
both. The native fixture now starts from a pre-mount edit, so later assertions
exercise the bytes that actually reached the renderer.

The same audit reached observations coming back from an editor. The shared
owner retained document writes, but moved breakpoint observations updated only
the widget's private copy. A new attachment could start from old marks. An
observation needs to update retained state without becoming another authored
replacement. A native transfer between two window owners now checks the bytes
and marks, while the unit test also verifies that late events from the old
owner cannot overwrite them.


### Checking the export assumption

The inventory still listed Text export as an open native service question.
Reading the implementation changed the next step: plain-text PDF export uses
jsPDF's document model, despite sharing a module with DOM raster exporters. It
already runs under Bun. Instead of moving vendor code or adding another PDF
engine, the native journey now exercises the existing Text title-menu actions
and save picker, checks exact Markdown bytes and PDF text, and reopens both
exports in a fresh process. This proves a useful application path while leaving
PDF appearance, Unicode font coverage and physical interaction explicitly open.


Export cancellation exposed a real ownership omission: the save picker did not
receive the document parent used by its overwrite and failure dialogs. Giving
it that owner lets closing Text retire the fully presented picker and resolve
the export without writing. Testing an even earlier close exposed another
problem in shared sheet mounting: widget readiness arrives before presentation
finishes, and parent retirement can invalidate the mount. That race remains
open; a passing settled-picker journey does not cover it.


The early-close fix gives owner retirement its own typed outcome. It is only
translated to Cancel for the dialog's exact parent, after mount rollback; a
presentation failure remains the original error even if its owner also closes.
The native reproduction now runs without its presentation delay. A held
presentation in the shared test proves both outcomes and checks that no root,
registration or setup callback survives cancellation.


Some audits should end without a production patch. Comparing split-line,
transpose and select-line directly with the old browser commands produced
1,008 matching cases across Unicode selections, read-only state and multiple
carets. An exploratory comparison at every UTF-16 offset found a difference
inside a surrogate pair, where neither engine preserved valid text. The durable
comparison uses valid grapheme boundaries and records its limits rather than
changing correct behavior to match an invalid caret fixture.


Counting worker requests suggested the wrong optimization: caching repeated
bidi lines reduced forty messages to one but was slower in the A/B samples.
The useful reuse was closer to the DOM. Keyboard navigation already owned a
validated caret cache, but its internal hit tester bypassed it. Passing that
cache through row search and directional hit testing cut the forty-caret
fixture's geometry reads from 3,675 to 1,607. Resize invalidation still agrees
with a fresh layout. The worker-cache prototype was removed.


The accessibility audit found a small ownership mismatch with a user-visible
consequence: browser Text inputs supplied their own default accessible name,
while native read a shared label that was empty. Moving the default into the
widget and projecting authored semantics onto the actual browser textarea
aligns both hosts. An AppKit selector probe checks the default and a live name
change; it cannot substitute for listening to VoiceOver navigate the desktop.


Controlled clipboard services established ordering, but they could not prove
that SDL and macOS actually exchange the editor's Unicode text. An opt-in
native test now covers that path through real copy/cut/paste commands. Its
helper preserves all advertised pasteboard formats and refuses to overwrite
a later external clipboard change. The test exercises Unicode, CRLF, tabs,
undo and read-only behavior without claiming physical keyboard acceptance.


The first preservation check had a mistake of its own: a read-only Cut wrote
the fixture again, and the helper treated that write as external, leaving test
text on the clipboard. The prior contents could not be recovered. The revised
test accounts for its synchronous writes before asserting that read-only
shortcuts leave the pasteboard unchanged. The host fix blocks document
Cut/Paste before clipboard access, while allowing Copy and editing in search.

The Text PR's E2E run also exposed a test-startup race in the QEMU audio probe.
It treated a service-worker controller plus a 1.5-second sleep as proof that the
desktop environment existed. On the runner, the module graph was still loading
and the test failed before booting its guest. The first correction waited for the actual
desktop Start button before opening its retained surface; integration with main
now uses its direct desktop-environment readiness check. The existing audio
E2E passes locally with non-silent PCM reaching the bridge; the audio assertions
and guest deadlines are unchanged.

### Merging without losing the editor that grew alongside it

By the time the code-editor PR was ready for integration, main had gained a live
menu tree, typed Wren, TypeScript examples and context-sensitive suggestions.
Deleting the old browser adapter was no longer enough: its newer behaviors had to
move into the shared session too. Type hints now carry their insertion text through
both renderers, but the session checks the current document and hint before making
an undoable change. Rendering a stale label must never grant permission to edit a
new document.

The native file journeys found the more surprising conflict. The new menu tree
invoked handlers but threw away their returned promises. Open appeared complete
before the selected document existed, and Export appeared complete before its file
was written. Retaining asynchronous completion in the host menu projection restored
the existing document contract. The test also waits for all handlers before returning
the original failure object. The UI abstraction changed; its ownership obligations
still applied.

The integrated Metal editing and persistence journeys pass, as does Text's
controlled speech-retirement test. Local full-suite timing remains an explicit
caveat: the two Wren worker-startup budgets also fail on a clean checkout of current
main, and a Help-example timeout passes in isolation. Those are recorded failures,
not a reason to raise a budget or label the local suite green. The code editor can
be reviewed separately from the rich-text work, with both its evidence and its
remaining limits visible.



Rich text starts at a different boundary from plain text. Page persists HTML,
recognizes atomic SVG/image embeds and relies on browser fragment repair. The
stacked follow-on begins with a shared DOM-free codec, using a new pinned
parse5/entities bundle rebuilt through the repository recipe. Its mandatory
ingress policy and offset projection are tested before it becomes an editing
authority. Seven Chromium comparisons match repaired HTML, tables, SVG, lists,
entities and comments. Page is deliberately still on its existing backend
while structural transactions and native realization are built.

The first rich-text transaction layer now edits structural paths rather than
HTML character positions. Text, attribute and child-list changes form one atomic
transaction; serialization repairs and sanitizes the result before selection and
history accept it. Undo keeps the original source spelling as well as the
selection, so opening a file and moving the caret need not rewrite its markup.
The tests also reject stale revisions and verify that a failing later edit cannot
leave the earlier edits half-applied. This is still model work: Page's browser
input authority and native rendering have not yet been switched over.

Comparing the codec with the actual import path caught a useful mistake in the
initial investigation: the old editor uses DOMParser's body, not a DIV fragment.
Metadata routing and noscript handling differ. The codec now distinguishes source
import from structural serialization and parses inert content explicitly. Ten
real Chromium comparisons match; the IMG policy callback also keeps its existing
uppercase HTML tag convention. A parser library's HTML compliance alone would
not have caught either integration mismatch.

Range replacement supplied the next compatibility trap. Deleting a programmatic
range across two paragraphs is not the same operation as typing over a selection:
the former can retain both partial paragraphs. The shared structural operation
keeps that distinction. A browser probe now compares all ranges in representative
fixtures, including empty elements, comments and atomic artwork. Its 1,224 cases
agree with Chromium on tree structure, markup and caret offsets. That gives the
command layer an observed reference while keyboard joins and native rendering
remain separate work.

Partial unformatting is where a tag-based model gets interesting. Removing bold
from the middle of a link must preserve the link and its other formatting, and
splitting an attributed wrapper must not create two identical HTML IDs. The
semantic mark transform now handles those cases and keeps artwork opaque. A
computed-style probe compares six marks with the current browser commands; all
144 cases agree. This establishes the semantic-tag operation, while imported CSS
and the marks attached to future typing still need their shared command owner.

The browser's word-processor policy is now the shared policy. Moving its link
and clipart decisions out of the DOM recipe avoids giving native editing a
second allowlist to drift from. A mounted-surface comparison against the Text
branch returns identical markup, text offsets and callback decisions for six
import fixtures. The codec's custom-link failure test also checks the original
error object, so policy failures cannot turn into successful empty imports.

Imported style attributes need a parser before they need a toolbar answer.
Splitting on semicolons would break quoted font names; taking the final property
would ignore importance and invalid declarations. A new isolated CSS Tree bundle
provides the syntax and grammar layer. Inspecting and comparing it also exposed
limits: escaped keywords need normalization, font angles need range validation,
and variable expressions are not computed values. The shared reader keeps
unresolved results explicit instead of reporting stale or default formatting.
Twenty-two focused CSSOM comparisons now agree with Chromium; this is the start
of style resolution, not a replacement for the rest of the rich command owner.

Font shorthand makes inheritance observable: `font:16px serif` must reset an
inherited bold or italic setting even though neither word appears in the value.
The shared projection now expands the shorthand by grammar roles and separates
semantic tag defaults from the profile's author rules. A `revert` on a blockquote
can consequently remove the profile's italic rule without losing the ancestor's
state. Twenty-four mounted-browser fixtures agree on per-character weight and
style, including the relative-weight endpoints that a simple 100–900 lookup
would get wrong. Selection queries and the remaining format properties are next.

The boundary gate caught the first projection reading a raw style attribute in
the GUI layer. Moving that interpretation into the platform style module kept
the document traversal semantic and the gate unchanged. A fresh browser reload
still matches all 24 fixtures; the full suite passes with 6,960 tests and 45
conditional skips.

Page's persistence path also needed to become safe for the shared editor. A read
failure used to display an empty document, and a caught save failure looked like
a fulfilled save to close callers. The controller now retains those failures,
orders writes and awaits saves before close or quit. Comparing a real browser
journey against Text exposed another visible-to-storage difference: opening and
saving unchanged HTML normalized its original quoting. Remembering the admitted
projection avoids that unnecessary write while leaving original bytes alone.
The Unicode edit/close/reopen journey preserves the inode and edited content;
source-preserving undo and the rest of Page's lifetime still need integration.

A rejected read should not merely keep an empty buffer from saving: it should
never publish that buffer as a document window. Page now acquires source before
mounting, while reopening an existing editor keeps its current buffer. A damaged
test record rejects with no registered window and opens normally after repair.
The same ownership audit gave delayed picker/clipboard callbacks and the
awareness/focus timers a concrete editor lifetime to check or clean up.

The next command integration overturned an assumption in the first transaction
layer. Reparsing after every edit seemed like a way to keep HTML canonical, but
the browser does not do it: a Range insertion at a table boundary stays in the
live table until a later import parses its serialization. Reparsing immediately
would move the text and invalidate the caret. Structural admission now shares
the exact sanitizer with HTML import while keeping live edits intact. The
replacement command can consequently enter named history with its actual caret;
1,224 full-transaction comparisons agree with browser Range behavior.

The rich owner now shares Text's lifetime protocol rather than inventing another
notion of a mounted editor. Its offset text is derived from the tree, commands
carry the session and revision that produced them, and disposal invalidates
those commands. This gives delayed clipboard or geometry work a place to be
rejected before it can modify a replacement editor. Failure tests also verify
that a policy exception changes neither the document nor its protocol view.

Composition needs two views of one document: the source that can be saved and
the candidate currently shown to the user. The rich owner keeps candidate
updates out of committed history, builds each from the original selection, and
commits exactly one undo step. A table-boundary test exposed a subtle geometry
difference: the Range collapse position can include a synthetic block newline,
while the IME underline must cover only inserted text. Tracking the inserted
span solves that without changing the existing programmatic Range caret. Host
IME adapters and real candidate-window acceptance are still separate work.

Moving the rich owner into a worker exposed a boundary that ordinary message
passing cannot copy: Page's custom-link policy is a synchronous callback. The
worker now sends each policy question to that callback's existing owner and
waits on a small shared-memory reply. Only the worker waits; parsing and editing
stay off the UI thread. A thrown callback is retained on the client and rejects
with the exact original object after the worker abandons the transaction. Bun
and Chromium both exercise composition/history through this path, while delayed
termination and crash tests ensure disposal is awaited and lost state is never
hidden by respawning a new editor.

The browser now has a structural projection for the worker's admitted tree. It
creates nodes directly, keeping SVG attributes and template contents intact and
avoiding the table repair that HTML re-import would introduce. Construction is
cancelable before installation, so a retired editor cannot replace a newer
view's content. A real Page fixture renders the same headings, emphasis, Unicode,
quote, list, table and vector artwork as the Text revision's existing surface.
That comparison validates projection; it does not yet switch Page's editing
authority or claim native Page is ready.

Selection projection exposed another distinction between logical state and
browser presentation. The worker can request the synthetic newline after a
paragraph, or a UTF-16 boundary inside an emoji, but Chromium normalizes the
visible selection. Comparing against an independently parsed browser reference
confirmed 139 normalizations rather than treating them as offset-map failures.
The worker now sends structural endpoints; the host resolves those paths without
rescanning the document and preserves direction. Its eventual input adapter
must recognize projection echoes so those normalized positions do not silently
replace the logical selection.

Moving editing off-thread also changes what a keystroke means. If three characters
arrive before the first worker reply, calculating all three insertion ranges on
the host would use the same old caret. Immediate typing now reaches the worker as
an intention, and the worker resolves it after preceding messages. Delayed paste
and hit-test results keep their original revision instead: they cannot turn into
instructions to edit whichever selection exists later. Bun and Chromium probes
queue Unicode typing and composition without awaiting intermediate replies and
verify both the resulting caret and rejection of a stale replacement.

Selection feedback now has the reverse path as well. The host records the browser's
actual endpoints after projecting a worker selection, recognizes its own echoes,
and releases that expectation when the user starts navigation. A new user selection
travels back as structural paths tied to the installed revision. The worker resolves
those paths into logical offsets; stale paths cannot accidentally select different
text after an edit. Endpoint ownership checks also reject foreign DOM nodes rather
than silently treating browser mutations as authoritative document state.

An off-thread edit has two completion points: the document can be committed while
the host is still preparing its display. The new coordinator keeps those facts
separate and makes a checkpoint await the accepted edits and their presentation.
If rendering fails, the confirmed bytes remain available, but further editing and
successful flush are blocked by the original error. It never claims that the
worker rolled back. Closing cancels every projection and waits for both pending
host work and worker termination—even when termination itself fails. A reentrant
close during installation is checked again before publishing a displayed snapshot.

Page's real save path now awaits an editor checkpoint. The ordering belongs at
the save queue's entrance: awaiting each checkpoint first and only then enqueueing
a write would let a faster, newer checkpoint overtake an older one. The queue
instead takes both promises in request order. A browser journey held the first
checkpoint, resolved the second, and verified that neither could overwrite the
other out of order. It also injected a failure, confirmed the stored document was
unchanged, then closed with another checkpoint held and verified that close waited
before saving and reopening the retry. The browser still owns Page's current
editing surface; this integrates its persistence boundary ahead of the ownership
migration.

Backspace is not a string splice in a rich document. The offset map includes a
synthetic newline at a paragraph end; passing that range to an ordinary structural
delete can remove the paragraph itself. Keyboard deletion now recognizes that
boundary and joins compatible sibling paragraphs while retaining their inline
marks. Other block conversions still reject before changing the document.

The browser comparison caught two less obvious assumptions. Bun's grapheme
`containing` query included the preceding ASCII character at one emoji boundary,
although iteration returned the right segments. And Chromium Backspace peels an
accent off a decomposed letter instead of deleting the entire grapheme. Using
iterated boundaries and comparing the actual backward/forward behavior fixed both
cases. Empty bold paragraphs reveal another distinction: Chromium removes the
bold element but retains a hidden typing style; the shared tree keeps the mark
around its caret line. The probe checks text, caret and bold state and records
the serialization difference rather than hiding it as identical HTML.

The same distinction between text offsets and paragraph structure matters when
a selection crosses several paragraphs. The deletion now retains the partial
first and last blocks, removes the selected blocks between them, and joins the
two surviving fragments in one transaction. Starting exactly on a synthetic
newline needed end affinity: start affinity would select the preceding paragraph
itself. The expanded browser comparison covers reverse selections, quotes, list
items and selecting the entire document, while undo restores the original source
and selection direction. Different surviving block styles and table cells still
need their own conversion rules before this can replace Page's keyboard owner.

Enter now splits the document tree rather than inserting a newline into a flat
buffer. Copying inline ancestry preserves bold text on both sides of a split;
Shift+Enter instead inserts a line break and, at the end, a second BR for the new
caret line. Replacing a selection and splitting are one undo step. An empty
paragraph exposed why offsets alone are insufficient: offset zero also names the
fragment before that paragraph, so insertion needs the validated structural caret
boundary. The browser comparison also exposed two deliberate differences: the
shared split keeps IDs unique, and Enter establishes a usable line in an empty P
where Chromium's command API declines the operation. Both differences are recorded
instead of being counted as browser parity.

Empty-list Enter now exits or outdents the item while preserving the fragments
around it. The interesting failure was not the list rewrite: a parent item's text
and the beginning of its empty nested item shared the same numeric offset. Losing
the host's structural side made Enter split the parent. Rich caret feedback now
keeps that following-side affinity even when the browser reports an enclosing
container instead of the BR's immediate parent. The default offset mapping stays
unchanged. Eleven browser comparisons cover the list rewrites, and the wider
selection matrix confirms that projection echoes still retain logical selections.

Tables made the limits of a numeric caret unavoidable. An empty cell and the text
in its neighbor can occupy the same offset, even after keeping boundary affinity.
The rich snapshot now retains the exact validated tree selection and restores it
through undo. That keeps typing and empty IME candidates in the intended cell.
A second test caught typing's generic range-collapse caret landing beyond the
cell's synthetic newline; keyboard typing now places it after the inserted text
node, while programmatic range replacement keeps its established contract.

Enter inside bare cell text uses line breaks; inside a paragraph it splits that
paragraph without splitting the cell. Twenty-two browser comparisons cover those
structures and cell attributes. The empty-cell journey also verifies that Delete
at the boundary cannot consume the neighboring cell, and that canceling composition
restores the original structural target. These are shared-worker capabilities;
Page's production ownership migration and native realization remain ahead.

An empty cell brought out another distinction: there may be no text run from
which to read the next character's font. The insertion boundary now resolves
font inheritance directly through its validated tree ancestry. That preserves
bold table headers, empty italic wrappers, explicit resets, and unresolved CSS
without borrowing a neighboring cell's formatting. This prepares shared typing
format state; it does not yet replace Page's toolbar queries.

Caret formatting now has a place in the shared session: pending bold and italic
values advance input state without touching the saved document. Both ordinary
typing and composition insert with those values, including turning inherited
bold off. A candidate remains provisional, cancellation keeps the pending style,
and undo restores original source bytes. Browser worker checks confirmed the
rendered weight and style. The toolbar still needs to issue these commands in
production; this does not yet make native Page editable.

The shared caret command can now toggle, rather than requiring the toolbar to
supply a browser-derived boolean. I measured the weight threshold and oblique
behavior in Chromium, then kept that interpretation below the renderer boundary.
Unknown CSS values stay explicit instead of becoming guesses; a rejected toggle
leaves both the document and editing sequence untouched.

Removing a B tag is insufficient when the paragraph itself supplies bold through
CSS. Range font commands now check the resulting inherited font and override only
selected leaves that still disagree. That also fixes the opposite case: a normal
span inside B when Bold is requested. The browser checks verify rendered styles,
and the entire operation remains one undo step with original source restoration.

The font command now chooses between caret style and selected-text formatting
inside the shared owner. That keeps selection-dependent decisions out of the
host adapter and gives keyboard shortcuts an ordered input intention. Mixed
ranges follow the first selected text's formatting in either direction; direct
Chromium comparisons matched all four cases tested.

The production adapter review found a second asynchronous boundary after saving:
HTML and Markdown export still read the surface synchronously. They now await
captured export snapshots. In the browser, changing the document after requesting
the checkpoints left both exports on the captured content and preserved the later
edit. This is groundwork for the worker switch, not a claim that the switch has
already happened.

Formatting state now travels back from the rich worker with each presentation.
The toolbar-facing values and command toggles use the same resolver, including
pending caret styles and unknown CSS. The browser probe checked the returned
values against the rendered result, while worker tests exercised cancellation
and undo. Production toolbar wiring remains the next integration boundary.

A repeated Bold command exposed a subtle bug in combining semantic tags with
CSS: a redundant B inside weight 700 can become weight 900. The command now
leaves already-satisfied text alone, including original source bytes and redo.
Mixed-range formatting changes the plain portion without making the bold portion
heavier. A browser probe verifies the actual weights, not just a boolean flag.

Tracing the native paragraph path exposed a related weight mismatch: styling a
range replaced inherited numeric weights with 700, while an unstyled paragraph
kept the original value. A regression captured the real Skia builder request and
failed on 600 becoming 700. The shared path now preserves the numeric variation
value. CanvasKit geometry tests and the native wrapping regression pass; native
Page still requires its document layout and editing integration.

The styled-range contract itself was the next bottleneck: it only admitted normal
and bold, although rich HTML and base paragraph typography retain numeric weights.
It now carries numbers through DOM styles, HTML round-trip and Skia shaping.
Browser checks preserved 450, 650 and 950 rather than reducing them to a boolean;
the Skia test checks explicit range overrides as well as inherited weights.

Oblique now stays distinct from italic through the styled-range path. The native
API already accepts Skia's oblique enum; the host contract simply did not expose
it. The browser, toolkit codec and Skia range builder now preserve explicit
normal, italic and oblique values, including a normal reset under italic text.
The native test checks accepted shapes and resource retirement. It also led to a
codec repair for numeric weights that had survived renderer output but were lost
when raised back into toolkit Run values.

The next nesting check caught a regression in my codec change: copying absent
font fields as undefined made an imported underlined run erase its parent's
bold and italic. The failing test made the distinction clear—absence should
inherit, while an explicit normal value should reset. The codec now retains that
distinction, and the browser probe checks the combined rendered formatting.

Rich clipboard extraction starts with an exact tree fragment rather than HTML
string slicing. The shared clone now matches Chromium's Range.cloneContents in
179 cases, including partial ancestors and tables. That also makes an important
limit visible: selecting text entirely within B clones just the text, because B
is outside the range's common ancestor. Clipboard-specific inherited styling
still needs to be materialized before this becomes the copy command.

The copied fragment can now recover inline ancestors excluded by Range cloning.
A substring within a link and nested B/I keeps the link and emphasis, but copying
text from a cell does not copy the surrounding table. The original structural
comparison remains unchanged; a separate browser probe verifies the contextual
fragment's link and painted emphasis. Block-inherited styles still need their
own clipboard treatment.

Clipboard preparation can now ask the document worker for a revision-bound
selection fragment. The response remains tied to that selection even when typing
is queued immediately afterward, and stale requests fail rather than copying a
replacement selection. The query is read-only and leaves history alone. A test
runner stall was traced to the asynchronous rejection matcher; awaiting the
rejection first restored the same assertion without extending its timeout.

Copy preparation should not repaint the document. The controller previously
prepared a host projection for every worker reply, including reads at the same
revision. It now keeps the installed projection for those replies. A real-browser
probe verifies that capture preserves node identity and selection, while the next
edit still replaces the projection and retires the previous lifetime.

Clipboard publication now has an owned lifetime in the existing rich controller.
A host writer receives the captured selection and cancellation signal, while the
user can keep typing. Writes publish in order so an earlier slow copy cannot
overwrite a newer one. Closing aborts the signal and waits for the host operation
to finish. Tests and the browser probe use injected writers, leaving the system
clipboard untouched.

Cut now follows copy publication with a version-bound deletion. If the writer
fails, the document stays intact. If the user types or the editor becomes
read-only while publication is pending, the deletion is rejected rather than
retargeted. A successful cut is one undo step that restores the original source.
The browser probe uses an injected writer and checks visible deletion and undo;
actual platform clipboard wiring is still separate.

Paste now carries its original selection through an asynchronous host read and
returns to the worker's policy/history path. Testing exposed a checkpoint gap:
cut and paste accepted before Save could still be waiting on clipboard work when
the old flush returned. Checkpoints now await those accepted mutations, while
later input remains outside the captured result. Browser checks verify sanitized
markup and original-source undo with an injected reader, not the OS clipboard.

Paste exposed another distinction that a generic replacement API concealed.
An empty replacement can intentionally delete a range. Clipboard HTML can also
become empty because admission removes unsafe nodes. Treating those as the same
operation would delete the user's selection when pasting script-only HTML. The
shared session now owns a separate paste intention: admit once, preserve the
selection when nothing survives, and otherwise record one Paste transaction.
The browser worker/projection regression confirms that the selected DOM text
survives; a subsequent mixed safe/unsafe paste inserts only the safe content.

The same checkpoint boundary matters when starting a shared Page. The old host
seed read HTML immediately, which would miss edits already accepted by an
asynchronous editor. Host startup now awaits the captured snapshot before
creating its transport. That wait also exposed a lifetime obligation: closing
while the snapshot is pending must wait and cancel startup, not allow the room
to appear after the window is gone. A browser probe holds the seed, requests
shutdown, then releases it and verifies destruction without joining a room.
Live rich collaboration still uses the older coarse HTML synchronization model;
its ordering and shared editing ownership remain work ahead.

Live publication needs a little more than awaiting a snapshot. Two captures can
finish in reverse order; a remote document can arrive while either is pending;
and closing can happen before both settle. Page now captures at request time
and orders publication separately. A remote update invalidates older local
captures explicitly, and retirement waits for captures while preventing late
publication. This makes the existing coarse HTML sharing boundary compatible
with asynchronous local editing. It is not yet rich-text CRDT collaboration:
remote application still needs to move into shared document transactions.

Receiving a remote document also needs an explicit meaning for undo. Replaying
local tree snapshots after adopting a different remote tree would overwrite the
remote work. The shared editor now admits a revision-bound remote snapshot as
a new history baseline. Equivalent admitted HTML does nothing, while a changed
tree clears the old local history and retains only clamped flat selection
positions. Stale updates and updates during composition reject before mutation.
This is deliberately the semantics of coarse snapshot synchronization; it does
not claim to transform positions through concurrent rich-text operations.

The ownership cutover also depends on moving toolbar operations. Paragraph and
heading changes now run as shared tree transactions: retag a leaf paragraph,
retain its inline children and attributes, and record one undo entry. The same
structural caret that distinguishes empty table cells selects the right empty
paragraph here. Root inline text and bare list items still require normalization;
the command rejects those cases rather than quietly formatting only the part
it already understands. That remaining behavior is part of the production
migration, not a reason to leave browser formatting as a second owner.

Adding paragraph wrappers made offset preservation concrete: a new block can
introduce a newline in the editor's flat offset space even though none of the
selected characters changed. Normalization now maps the structural endpoints
through the rewrite, then derives the new offsets. Browser comparison caught
another detail: a root BR separates formatting runs, so selecting the first
line must not format the following one. It also exposed a behavior we still
need to reconcile: Chromium wraps a bare list in a heading, while the shared
implementation currently keeps the list and inserts the heading inside its
item. Production has not switched, and that difference remains explicit.

Line splitting now follows BRs through nested inline wrappers. The text nodes
stay intact while their wrapper ancestry splits, so selection mapping can keep
following the same text instead of guessing from serialized HTML. Element
boundary carets need their own mapping too: after-BR and end-of-root positions
are not text offsets inside a leaf. Browser comparison again exposed behavior
we should not copy blindly—Chromium duplicated an authored ID across two split
spans. The shared splitter assigns the ID to the first piece only, and the
remaining markup differences are recorded for the production parity review.

Existing paragraphs exposed a persistence problem in the browser reference:
formatting the first line of a P containing BR produced an H2 inside that P.
The live DOM can hold it, but saving and parsing the HTML repairs the nesting
into a different tree. Shared formatting instead produces sibling blocks and
checks that the saved result reopens unchanged. Empty pieces get a BR caret
target so a blank line does not disappear. This keeps the operation's history
and persistence semantics explicit while the production browser remains on its
current owner until the full migration is ready.

Paragraph alignment now uses that same shared paragraph selection machinery.
The less obvious part was CSS priority: simply appending `text-align:center`
does not defeat an existing important alignment or an important `all` reset.
The style boundary now replaces the alignment declaration at the winning inline
priority, preserving other declarations. The browser probe checks computed
alignment and retained color, rather than trusting the serialized style string.
Repeating the command does not create another history entry or rewrite source.

A caret between paragraphs is a container boundary, not a text leaf with a
paragraph ancestor. Toolbar targeting now handles that shape explicitly: prefer
the following paragraph, or the preceding one at the container's end, while
leaving the actual caret where it was. The same rule stays inside a table cell.
The browser probe verifies both which paragraph paints centered and that the
selection still points to the boundary between nodes afterward.

Toolbar state must come from the same owner that accepts its commands. Worker
snapshots now report the selected paragraph's tag and alignment, using the same
paragraph targeting routine as formatting. The boundary gate caught an early
version reading style attributes in the GUI query; the CSS resolution moved
into the existing platform syntax module instead of changing the gate. Unknown
variables and automatic direction stay unknown. Browser computed styles and
worker undo journeys verify that the reported state follows actual edits.

List creation keeps selected paragraphs inside new list items, preserving their
heading/emphasis/identity rather than flattening them. That exposed a real
editing integration bug: after Enter, a flat offset could refer to the boundary
before the new LI, and typing inserted text between items. Paragraph breaks and
list exit now retain a structural insertion point inside the new paragraph.
The browser journey creates two items, exits an empty one and continues typing
outside the list; its HTML reparses unchanged. Conversion, removal and indentation
remain separate work before the production toolbar can use this owner.

Whole-list conversion now changes the original list containers, preserving bare
items instead of publishing the temporary paragraphs used to resolve selection.
That distinction mattered for nested lists: grouping preceding inline siblings
changes their child paths. Conversion now uses the preserved order of existing
lists to identify the original containers, and a nested regression proves it
does not rewrite item contents. Partial selection still needs list splitting;
it currently rejects rather than converting unselected items.

Partial conversion now splits lists while preserving the numbering of untouched
fragments, including reversed lists and item-level value resets. Selection
verification initially failed for an unexpected reason: its endpoints covered
exactly the right text, but Selection.toString returned nothing. Computed styles
showed the temporary fixture's list items still had the desktop's universal
user-select:none rule. Giving the fixture the existing selectable-surface class
made the text check pass; no editor workaround was needed. Keeping endpoint and
style diagnostics made the distinction visible instead of turning a fixture
problem into a selection patch.

Removing a list now uses the same structural splitting machinery as converting
one. Selected items lose their markers without losing their IDs, formatting or
contents; untouched numbered fragments keep their original ordinals. Retaining
container and item identity means using ordinary block wrappers rather than
flattening everything into text. Browser verification follows removal with
replacement typing and two undos, so it checks the selected content still belongs
to the intended item and the authored source can be recovered exactly. The shared
command is ready for integration; Page's production toolbar still has its old
owner until that migration is complete.

The list button now has a shared toggle intention and confirmed worker state.
Clicking the active kind removes selected markers; choosing the other kind
converts them. The same selection targeting drives the reported kind, including
bare and nested list items. A browser journey checks both the projected elements
and the worker's state after every toggle and undo. This prepares the toolbar
migration without letting DOM formatting queries become a second authority.

A broader test run also caught a missing dependency review for Page. The new
runtime edges were ordinary shared error imports used by the persistence fixes,
not a new renderer dependency. Recording their exact source hashes and purpose
made the inventory checker pass without changing its immutable baseline or
claiming native Page support. The sharing extraction separately accounts for a
new type-only edge.

Enter inside a list item with several paragraphs exposed another browser behavior
we should not copy blindly. Splitting the first paragraph moved the trailing
paragraph before the new text fragment and duplicated element IDs. The shared
split keeps document order and unique IDs, then positions the insertion caret
inside the new item. Tests cover both the first and last paragraph; the browser
projection journey types after the split and undoes back to the authored source.

List indentation now moves the original item nodes beneath a preceding sibling.
Temporary paragraph normalization is useful for resolving selection, but must
not leak into the saved document. The move retains formatting and IDs, reuses a
compatible trailing list, and remaps selection through changed ancestry. Selecting
both an item and its nested contents moves that subtree once rather than applying
indentation at every level. Browser verification follows the move with replacement
typing and exact-source undo.

Outdent needs more than moving an LI beside its parent. Content after the selected
item must remain after its text, so trailing nested items and paragraphs follow
the lifted item rather than jumping ahead of it. Numbered fragments also need
their original starting ordinals. Indent and outdent now share selection targeting
and relocation, while conversion shares the numbering helper. Browser checks
exercise the structural move, typing and undo; mixed top-level/nested selections
remain an explicit atomic rejection until combined conversion is implemented.

Mixed-depth outdent now combines nested lifting and top-level marker removal in
one published transaction. The intermediate tree is private: one undo restores
the original source, and a failure during later admission exposes no partial edit.
An ordered-list regression caught a subtle interaction between the two steps:
lifting temporarily inserts an outer sibling, which must not become the basis
for numbering a surviving fragment. Mapping original ordinals through the move
keeps that private preparation out of the document's final numbering.

A list command now accepts a mixture of existing items and ordinary paragraphs.
Conversion, paragraph grouping and compatible joining prepare one final tree,
then publish one revision. Joining is deliberately sensitive to container
metadata: authored numbering/styles and distinct IDs retain their boundaries.
Fault injection after the first preparation step confirms that the owner cannot
expose a partly converted document when a later admission fails.

Link editing has joined the shared owner. The interesting boundary is a caret at
the trailing edge of an anchor: its numeric offset also belongs to the following
text, so the command must retain structural affinity to edit the right link.
Retargeting now preserves formatted descendants, and unlinking retains them too,
rather than replacing the anchor with plain text. URL rejection happens before
publication; browser verification checks the confirmed worker context, caret and
exact source after undo. The production dialog migration still needs to use this
revision-bound command.

Font family and size now flow through the shared owner for ranges and future
input. Reusing the composition path matters: a chosen font must apply equally
to typed text and a committed IME candidate, without adding formatting-only undo
entries at an empty caret. Comparison also needs actual cascade semantics. A
browser experiment showed legacy FONT hints survive `revert-layer` but not
`revert`; those are now separate cases rather than one guessed fallback. Existing
matching formatting remains byte-preserving, while names are serialized as literal
font names instead of being interpolated as arbitrary CSS.

Text color now remains semantic through editing: an accent is still an accent in
the saved document, and a light/dark pair still changes when appearance changes.
The shared owner validates and freezes accepted caret colors before typing or IME
composition can use them. The browser probe changes both a theme variable and the
appearance after formatting, checking actual repaint without rewriting the HTML.
Font and color ranges reuse the same structural formatter. Clearing inherited
color needs a different operation from inserting `color: inherit`, so that reset
remains explicit unsupported work rather than a cosmetic success.

The architecture gates caught two tempting shortcuts here: shared code duplicating
theme CSS variables, then shared code importing the DOM serializer. The document
now stores validated semantic color metadata; DOM rendering alone translates it
to CSS. Standalone HTML export resolves the current color and removes that metadata,
while preserving the live document. The failed approaches needed a better boundary,
not a gate exception.

Page also needed an explicit load receipt. Its old startup path assumed that
setting HTML had finished before recording the save baseline. Worker admission
cannot promise that synchronously. Page now awaits confirmed content and checks
that its owner is still alive. Injecting a delayed receipt into the actual open
journey verified the wait; a rejected receipt preserved both the original failure
and file bytes and retired the failed window.

Caret decorations revealed why typing styles need structural editing too. Adding
`text-decoration: none` inside an underlined ancestor does not remove its line.
For semantic HTML marks, the shared insertion path instead splits the inherited
wrapper around the new text. Subscript/superscript use the same approach to keep
both scripts from accumulating. Composition previews still start from the
original document, so committing adds one undo step and cancellation adds none.
Author CSS and toolbar toggle queries still need their own effective-style work.

The next decoration check included authored CSS: removing underline must not
remove a red, wavy strike-through that shares the same shorthand. The shared
formatter now splits inline CSS carriers and overrides only their line list,
respecting declaration priority. Browser computed styles verify the remaining
paint. Unresolved variables reject before mutation; partial block-level decoration
removal remains explicit work rather than a pretend success.

Paragraph decorations need a different removal strategy from inline wrappers.
Splitting the paragraph would change layout, so the formatter keeps the block,
removes its propagated line and restores that line only around unselected inline
segments. The wrappers sit directly under the original paragraph: a red underline
must stay red even when the words inside it are blue. The browser probe checks
that distinction together with unchanged paragraph geometry and exact undo.

Toolbar state is part of editing ownership too. Underline and strike now have
worker-confirmed state and one shared caret/range toggle command. Mixed selections
use the first selected character, even when selected backward; an actual Chromium
comparison confirmed all four formatted/plain directional cases. Unknown CSS
stays unknown, so a toggle cannot silently guess and overwrite the wrong state.

Subscript and superscript now follow the same ownership rule: the worker confirms
state, and the shared command chooses caret or range editing. Switching scripts
removes the opposite mark in the same undo entry. Six Chromium comparisons cover
mixed selection starts, direction and replacing subscript with superscript.
Unknown authored positioning stays explicit rather than being inferred from tags.

The existing toolbar vocabulary now has one shared translation into editing
commands. Concurrent formatting requests run in order and return confirmed
worker state; clipboard and colors keep their dedicated typed paths. One browser
check initially mistook uppercase heading presentation for changed selection:
the document still contained `abc` and the backward range still covered it, while
Selection.toString returned the painted `ABC`. The probe now checks structural
selection separately from presentation.

The rich worker now has a home in the mounted widget lifetime. A host attaches a
projection, but the shared kernel owns the controller, editability and retirement.
An old port cannot edit a remounted widget, and close waits for an already accepted
presentation preparation to retire. The import gate caught the first type contract
reaching parser implementations; separating plain editing data from implementation
fixed that without moving vendors or weakening the boundary. Existing Page
load/save/close journeys still pass while its input adapter awaits the cutover.

The existing rich surface can now serve as the shared owner's projection. The
handoff disables browser mutation before asynchronous loading starts, and the
prepared tree does not touch the mounted document until commit. Legacy mutation
methods reject once authority transfers. That prevents an accidental half-migration
where browser commands and a worker each believe they own the same document.
The mounted browser probe exercises structural selection and edits through the
shared port; the production input adapter is still the next integration step.

The same mounted boundary now carries clipboard operations. The controller already
knew how to capture a revision, publish before cutting, and await outstanding host
work during retirement. Exposing that behavior through the widget-owned port keeps
a browser or native adapter from supplying its own answer to whether editing is
allowed. A test pauses publication, makes the widget read-only, then finishes the
write: the selected bytes remain in the document. Another pauses a paste read and
unmounts the widget; retirement aborts the operation and waits for its callback.

Typing now has a browser route into that owner, using a textarea solely as an OS
input receiver outside the rich document. Composition previews and commits travel
through the same worker queue as ordinary input. A browser-generated keyboard
journey caught a detail that synthetic events missed: an empty textarea does not
necessarily emit a deletion event for Backspace. Plain deletion therefore enters
through keydown, with the browser default cancelled. The repeated journey then
preserved bold text across typing, deletion and a paragraph split. Candidate-window
geometry and caret painting remain view integration work; this receiver is not yet
the production Page editor.

Navigation adds another ordering constraint: visual movement must see the layout
produced by the previous edit, and the next keystroke must see the resulting caret.
The mounted owner now queues a host selection resolver between those two edits.
Browser layout resolves visual left/right movement; the worker validates and owns
the resulting structural selection. That keeps emoji and bidirectional behavior in
layout instead of pretending a right arrow always increments a text offset.

Select All then exposed a deeper typing bug. Our generic Range replacement collapsed
a deleted selection at an ancestor boundary, so typing could lose the first run's
formatting. Keyboard replacement and composition now keep their starting context;
programmatic Range insertion retains its existing semantics. A Chromium comparison
confirmed that the first selected bold run should survive. Whole-document typing
and composition now preserve it and undo back to the exact original source.

The browser receiver can now show its native blinking caret at the shared document's
measured boundary. It also gives the OS a text-input position without putting a
second editable document into the rich view. The coordinate mapping uses the same
projective helper as Text, and geometry comparisons cover rotation as well as scale.

Mouse testing caught a fixture problem before it became a production workaround:
a bare DOM surface outside the retained window tree was being treated as desktop
background, which captured the drag. Tracing the pointer targets showed exactly
where selection stopped. Isolating the fixture's pointer events made the actual
surface drag/type journey work; production window routing still requires its own
acceptance. Pointer receipts also carry their original presentation revision, so
an intervening edit produces an explicit stale-gesture failure instead of selecting
unrelated text. Empty line boxes and scrolling remain the next geometry gaps.

Blank documents exposed why a flat offset cannot be the complete selection model.
Offset zero meant the fragment root for an empty paragraph, so first typing landed
outside the paragraph. It could also skip an empty first paragraph and edit the
next one. Opening now retains the first editable tree boundary whenever the flat
mapping loses that distinction. Empty bold wrappers keep their typing context, and
undo still returns the original source byte-for-byte. Browser measurements then
separated the remaining visual problem: the empty nodes have no measured line box.
Correct ownership is now verified; drawing that empty line remains view work.

An empty paragraph has no glyph rectangle to hand to the input receiver. The view
now measures a zero-width glyph in that exact formatting context and removes it
synchronously in a finally block. It never becomes an editing transaction or a
saved placeholder. Browser checks verify that the same DOM children and selection
remain afterward, and an injected measurement failure proves cleanup also happens
on the throwing path. The empty paragraph now has a visible native caret using
measured font metrics rather than a guessed line height.

A caret also needs to respect its viewport. The first long-document experiment
painted the receiver hundreds of pixels below an 80-pixel editor. It now lives in
a clipped layer outside the admitted document, and typing/navigation reveal it by
scrolling that viewport. Manual scrolling only updates its visibility; remote
updates do not pull the viewport back to the caret. A tall-font check also matters:
a glyph larger than the viewport must settle at one edge rather than alternating
between two impossible visibility requirements. Browser-generated typing on the
last line now reveals that line with the scrollbar and surrounding layout intact.

Clipboard events revealed another useful distinction. Their bytes are available
synchronously, while an OS clipboard service may need an asynchronous read. I first
sent browser paste through the asynchronous transfer path; an immediate next
keystroke overtook it and correctly triggered a stale-revision error. Captured event
bytes now enter the ordinary worker input queue, preserving paste-then-type order.
The asynchronous read path keeps its revision guard. Tests mutate the event payload
after dispatch, then check rich HTML admission, plain-text line breaks and undo,
without touching the OS clipboard. Copy/cut publication is still separate work.

The transient input exposed another ordinary-looking trap: modified arrows and
Home/End were navigating an empty textarea instead of the document. Those keys
now use the same queued selection resolver as character movement. Chromium still
supplies visual word and line boundaries, while the worker owns the resulting
selection and subsequent edit. A browser-driven word selection followed by typing
replaced exactly the selected word; reference comparisons also cover emoji and
bidirectional runs. Vertical navigation remains a separate unfinished part.

Reviewing the production paste path exposed a missing connection: Page already
supplies paste decisions, but the new input receiver wasn't consulting them. The
shared path now captures clipboard bytes, asks the existing callback, and admits
its decision through the worker sanitizer. Cancellation leaves the revision alone;
a thrown policy error remains the same error at the callback and awaited flush.
That preserves the application policy seam while document editing stays shared.

The application also needs to hear about edits. The worker receiver now reports
acknowledged input through the existing surface subscription after presentation
succeeds. Provisional composition stays out of persistence notifications; commit
produces one event, while cancellation and rejected input produce none. The browser
probe checks the visible text inside the callback, so a green result requires the
notification to arrive after the projected edit rather than merely after dispatch.

A save now has a concrete route to the shared owner's committed source. The
checkpoint captures its queue boundary when requested, so later typing belongs to
a later save. The browser probe deliberately displays an IME preedit while taking
a checkpoint: the provisional text is visible, but the saved bytes remain committed
content. Undo also returns the original authored spelling of the markup rather
than a browser-normalized serialization. Page's existing close/reopen checks still
pass through the retained command.

Structured export needed the same boundary as saving. It now builds a detached
projection from the captured committed tree instead of walking whichever document
the live view happens to show. Because that projection can yield, its serializer
belongs to the session lifetime: closing aborts it and waits for it to settle.
The held-serializer test lets typing continue, then unmounts the editor, proving
both snapshot isolation and the awaited teardown obligation.

Standalone HTML adds one host responsibility to a committed snapshot: resolve the
colors that depend on the desktop theme. The export copy temporarily inherits the
editor's theme context, resolves those colors, and disappears in a `finally` block.
A forced color-resolution failure verifies cleanup and preserves the same error.
Neither the saved source nor the live document is rewritten to manufacture the
portable HTML; later typing and provisional composition remain outside its capture.

Loading and receiving remote markup looked similar until exact source identity
made their difference visible. Remote synchronization ignores equivalent markup to
preserve local history. An explicit load must adopt the supplied bytes even when
its rendered HTML is equivalent. A separate shared load command now establishes
that baseline, clears old history, and orders following typing behind presentation.
The browser checks also reject replacement during composition without losing the
previous document.

Read APIs can quietly retain browser ownership even after typing has moved into a
worker. Shared toolbar state and directional selection now come from the last
presented worker snapshot, so focusing another contenteditable cannot change the
answer. Synchronous reads deliberately describe presented state; a save still waits
for its captured checkpoint. The test also distinguishes committed source from
visible preedit, which must never become persisted HTML by accident.

Toolbar methods now enter the shared owner too: selection retains its originating
revision, formatting and typing share command order, and undo uses shared history.
The browser journey selects a word, makes it bold and colors it, then checks undo,
redo and read-only rejection. A caret-style check initially assumed an I tag; the
actual result correctly used a styled span, so the assertion now checks the visible
italic style and resulting text instead of one incidental HTML spelling.

Find/Replace exposed a synchronous assumption: Replace All loops over separate
mutations and immediately searches again. The shared owner now has one batch
operation for those captured ranges. It validates them together, works backward
without publishing intermediate states, and records one undo step. The browser
journey replaces three differently formatted matches with longer text, then restores
the original authored bytes with one undo. The panel's awaited API remains the next
integration step.

Page's actual Find panel now waits for a replacement receipt before refreshing its
matches or saving. Holding that receipt in the browser showed the two Replace
buttons disabled and the document unchanged; releasing it produced the expected
saved bytes. A rejected receipt restored the controls without changing content.
The complete window matches the known-good reference after replacement, including
the formatting toolbar, Find panel and status bar. The shared batch is ready behind
the same retained API while the remaining editor cutover work continues.

Find highlights were another hidden editor: wrapping matches in spans split the
very text nodes used for shared selection paths. Shared mode now paints browser
Highlight ranges without touching document children. Selection can rebuild the
projection and keep the paint, while changed text invalidates it. Registry entries
and their stylesheet retire with the surface. The probe checks node identity and
source bytes, not just whether something yellow or blue appears on screen.

Link editing now follows the same awaited rule as replacement: only a successful
receipt schedules a save. The dialog also remembers its document source, refusing
to reuse a stale range when content changes while it is open. The browser journey
holds a link operation before mutation, verifies persistence after release, and
changes the document under an open dialog to prove the newer content survives.
Inspection also showed key/focus callbacks already route through the widget host,
so there was no reason to add a second shortcut binding path.

Context-menu paste held a range across an asynchronous clipboard read without
checking whether the document had changed. It now captures source with the menu,
checks it after reading, and awaits insertion before marking the document dirty.
An isolated clipboard provider let the browser test delay a read without touching
the OS clipboard: replacing the document first preserved the new content. The
successful multiline case produced the expected persisted BR markup.

Copy introduced another distinction between intent and position. Pressing Copy
immediately after selecting text should observe the queued selection, even if its
painting has not finished. A delayed operation with an explicit document revision
must retain that revision instead. Both now use the same publication and lifetime
machinery. Cut still waits for successful publication, and refuses to delete if the
document changes during the write. Tests exercise both queued capture and that
intervening typing case; browser clipboard transport is the next connection.

The browser connection now starts its clipboard request while the gesture is
active, with promised HTML and text supplied after worker capture. This keeps the
browser's activation requirement compatible with asynchronous editing. Copy uses a
temporary rendering of the captured fragment to resolve theme colors and rendered
text; it never serializes the live editing surface. The isolated browser probe
confirmed formatting, cut/undo, and exact publication failures without replacing
the user's OS clipboard. Production ownership cutover is still ahead.

Remote Page updates had another synchronous assumption: the Yjs observer called a
writer and immediately considered the update applied. It now orders and awaits
editor receipts, and closing a share waits for them too. A rejected update remains
a failure rather than becoming the baseline for later writes. The editor's receive
operation also distinguishes equivalent remote content from an explicit file load,
retaining exact source bytes for the former. This removes an ownership-cutover
obstacle; it does not turn Page's whole-document sharing into a fine-grained CRDT.

Page's History panel needs identities as well as labels: two Typing steps are not
the same row. The shared worker now retains each transaction's identity through
undo and redo and allocates a new identity when editing branches. Page can present
that stack directly instead of taking a second set of document snapshots. Its
shared history actions await presentation before notifying the save funnel. The
legacy browser path remains intact until ownership cutover; both that path and the
new adapter were exercised, including undo back to exact original source bytes.

Formatting painted correctly in the staged adapter but missed the application's
input notification. That would leave a bold or color change out of the ordinary
save funnel. Retained commands now notify after their worker receipt and host
presentation succeed; read-only rejection produces no save signal. Page refreshes
its toolbar from that receipt too, so it reads the accepted formatting rather than
the state from before the asynchronous command.

Inline objects now pass through a shared transaction too. Sanitization happens
before adding the caret boundaries, so a rejected object cannot leave invisible
characters behind or delete the selected text. Page awaits the insertion receipt
before saving and guards ranges captured by a picker. The actual FancyText test
also exposed a pre-existing picker overflow in the known-good revision: Enter
works, but the OK button is offscreen. That remains a visible acceptance gap while
the transaction, continuation, and exact-source undo checks pass.

Deleting an embedded object now follows the same awaited transaction path. The
view's object ID is resolved only while its node is still mounted, and the worker
checks the corresponding revision before replacing its span. Undo recreates the
object with a new view identity, so an old dialog or queued action cannot silently
target that replacement. Page schedules persistence only after removal succeeds.

The deletion probe revealed why comparing bytes while an object was selected had
failed: the browser surface serialized its selection class. It now remembers the
original class attribute and removes only its own added decoration from semantic
clones. Deselecting also restores the exact original attribute. A blanket removal
of every `selected` class would erase authored content, so the browser checks
include that class already present and deliberately unusual class whitespace.

Object replacement now names an exact atomic span and replaces one admitted tree
child. Empty sanitized input cannot accidentally delete it, and a non-object cannot
masquerade as an embed. The view gets its new object ID only after presentation;
Page then selects it and saves. A held-receipt dialog probe confirmed that ordering.
A new worker test initially hung at Bun's rejection matcher; instrumenting each step
isolated that point, and the existing catch-and-assert convention passed under the
unchanged timeout. No worker or application fallback was added to hide the failure.

Wrap controls now edit the same shared document instead of setting two live DOM
properties. One transaction owns float and margin, keeps unrelated declarations,
and restores exact source on undo. Projection gives the object a fresh view ID,
which the popover adopts before moving its controls and saving. A held-receipt
check on the real Float left button confirmed that the app waits for completion.

The production Page attachment now uses that shared owner. Startup caught a
dependency the isolated fixture had missed: a newly opening window can have no
browser selection endpoint yet. The caret belongs to the admitted document, so
its range now comes directly from the projected worker boundary. Keyboard typing,
exact-source undo, save and a full quit/relaunch passed through the real Page
flow. Closing and reopening a cached window was insufficient evidence of editor
retirement; the repeatable probe checks a genuinely fresh owner and empty history.
The screenshot comparison caught one more browser assumption: disabling native
`contenteditable` also painted the document as read-only. Styling now follows the
actual editing permission, restoring the original background and text cursor.

Input rejection also needs to cross the ownership boundary. The host now sends
the original failure through a typed widget event so Page can notify the user;
console output alone was insufficient. A rejected browser input intention leaves
the document and its history untouched, while the actual Page notification makes
the failure visible.

Native rich layout starts with a mismatch that a plain code editor does not have:
three authored spaces can occupy one painted space. Keeping those source bytes
means caret geometry needs a source/display relation, including a choice of edge
at hidden leading and trailing whitespace. The new paragraph primitive shapes
through the existing Skia service and translates geometry back through that
relation. Both CanvasKit and actual native FFI checks pass, including cancellation
without leaking a paragraph. This is groundwork for native Page, not admission of
a partially rendered document as a working editor.

Stacking those paragraphs introduces another identity problem: two empty blocks
can share a flat text offset but still need separate caret locations. Native
document geometry therefore retains paragraph-local positions. Cross-paragraph
selection includes the empty block's caret, and pointer hits choose a real shaped
block across the gaps. Preparation is detached; if paragraph two fails, paragraph
one is released and the caller receives the original failure. The native FFI test
checks that cleanup instead of assuming disposal will happen later.

The tree-to-layout seam exposed why a newline is not enough information. An
authored newline can collapse to a space, an explicit BR forces a line, and a
terminal BR can be a placeholder that adds no visible line. Browser measurements
made that distinction concrete. Native plans now carry explicit break positions,
and their source relation returns worker tree boundaries. The final painted caret
maps before the placeholder: choosing its other side would make the next typed
character jump to a new line despite the pointer appearing beside existing text.

Mixed content needs the same care. Text before and after a paragraph belongs to
anonymous formatting runs, but its positions still belong to the original parent.
Source slices now preserve those parent offsets without moving a node. Structural
flow also retains quote, list and table ancestry so the next layout stage has the
information it needs; flattening those wrappers into ordinary text would lose the
very semantics the native renderer must reproduce.

Font metrics have their own inheritance trap. A line height of `1.5` follows a
child's font size, while `150%` becomes a length that the child inherits unchanged.
The resolver keeps that distinction, expands font shorthands through the existing
CSS parser, and receives explicit host keyword sizes and origin defaults. A
browser comparison covers 36 computed-style checks; native shaping agrees with
an independently specified pixel-size reference. Named font selection is still a
separate host capability, so passing a point-size test does not claim that Page's
Times New Roman and Arial choices are already realized natively.

The native font provider can now explicitly admit an installed family under a
private alias. Missing families report absence, existing asset aliases stay owned
by their original registration, and admission retains all styles rather than
quietly making every run regular. Native tests compare all four Times New Roman
weight/slant combinations with direct CoreText shaping and check that an already
prepared paragraph keeps its prior font registry. The remaining step is to feed
resolved document stacks into rich layout; this provider capability alone does
not make native Page ready.

Those aliases now reach the same paragraph shaper used for text measurement,
painting and editing geometry. Base paragraphs and individual runs can have
different resolved stacks without expanding toolkit font roles into arbitrary
CSS. A native serif paragraph with a bold Arial run matches independent caret
geometry after whitespace collapse. Layout captures the alias arrays when work
is submitted, so a caller cannot change a queued paragraph's fonts by mutating
its input. The document style compiler still needs to resolve authored family
lists into these inputs.

Authored family lists now retain a subtle but important distinction: quoted
`"serif"` asks for an installed font with that name, while unquoted `serif` asks
for the host's generic serif policy. Missing named fonts remain observable while
the ordered stack continues to its fallbacks. Comparing twelve cascade cases
with Chromium also caught an assumption in the probe: this browser's initial
family is the concrete name Times. Initial values belong to explicit host context,
not a convenient guess shared by every backend.

The font pieces now compose into inherited element typography. Headings, semantic
emphasis, preformatted text and legacy font attributes resolve against distinct
parent, profile and user-agent defaults. That distinction matters for a heading
whose inline style says `revert`: it returns to the browser heading size, while
`revert-layer` retains Page's profile size. A probe using Page's real stylesheet
passes 150 comparisons, and native shaping of a compiled heading matches an
independent size/weight reference. This is the font portion of the document
compiler; block boxes, paint and embedded objects still need their own lowering.

Typography now follows the admitted document tree into paragraph runs. Each run
keeps its original source path and offset span, so a smaller nested word is shaped
at its inherited size without changing the editing model's coordinates. Breaks
and artwork remain separate run kinds, and list/table ancestry survives for the
layout stage. The native heading test now starts from HTML and includes a SMALL
child, checking the compiled result against independent mixed-size geometry.

Paint exposed another misleading fallback: the native color parser returned
black for anything it did not understand. Document colors now use validated
hex/RGB/HSL parsing and Skia's named-color lookup, with explicit errors for values
that still need context. Forty channel comparisons agree with Chromium within
its serialization precision. A native test caught a separate rounding loss when
fractional RGB channels passed through the byte-color helper; parsed colors now
keep floating-point channels. Theme inheritance and wider color spaces still
need their resolution steps.

Foreground inheritance now keeps Page's theme references intact through nested
formatting. Comparing against the actual semantic-color setter caught an ordering
detail: replacing a color in a style attribute can leave it before a later `all`
reset. A cssText-assignment approximation behaved differently, so the probe now
uses the same attribute path as Page. It also supplies the element's effective
color scheme when resolving the initial foreground. Fourteen browser comparisons
cover the resulting cascade; native document paint still needs to consume it.

The separate font and foreground resolvers now meet in one computed style flow.
A source run carries its font context and semantic foreground together, avoiding
another document tree just for painting. The native heading fixture now includes
a smaller, translucent colored word; the compiled result matches a separately
specified paragraph's whole pixel buffer and caret positions. This verifies the
path through native shaping and offscreen paint, while window integration and
the remaining box/decorative layout are still ahead.

Inline line height travels with each run, preserving a fixed inherited length
when its font size changes. That exposed three defects in the pinned paragraph
backend: explicit zero lost its identity during shaping, fractional line heights
rounded up, and adjacent natural/explicit runs could merge differently depending
on their order. Fixing the source let us remove the special zero-height rejection
and use a CSS minimum strut for mixed inline metrics, including under natural
parent heights. Uniform explicit-height rows retain their fixed strut so system
fallback glyphs cannot change the code editor's row height.

The rebuilt native and CanvasKit backends now agree with Chromium on sixteen
same-font cases. Zero-height children keep the parent box, 80.5 pixels stays
80.5, and reversing adjacent styles leaves the line height unchanged. The shared
paragraph, styled-text and fallback suites pass 30 tests and 21,360 assertions. The native paragraph suite
also covers queued ownership and exact retirement; these are shaping and raster
checks, not physical keyboard or IME acceptance.

The rebuild itself needed verification. Preserved source timestamps initially
let Ninja reuse stale objects, and the artifact probe caught the old behavior.
After recompiling, reviewing synthetic runs exposed a null paragraph owner in
the ellipsis path. A separate native process reproduced the crash. Carrying the
owner and height policy into those runs fixed truncation, with three additional
native/WASM regression cases. Neither defective candidate became a vendored
artifact.

The full suite caught one more edge: placeholder dimensions had entered the
font-rounding path, turning a 20-pixel icon into 21 pixels. Placeholder geometry
now bypasses font rounding; integer and fractional boxes have native and WASM
regression coverage. The existing icon-paint assertion remains unchanged.

Both hosts now use the same readable source patch and refreshed output pins.
The repository verifier validates all 21 native archives in an isolated cache;
the user's original cache is untouched. The four standard gates pass (7,215 tests, 58 conditional skips), as do the
browser save/reopen journey and seven native editor GPU layout checks. One
Metal presentation-timestamp check still fails on both the new and known-good
libraries, so that acceptance remains open. Native Page's document layout and
mounted editing surface remain unfinished.


Base direction was another hidden assumption: native could shape mixed Hebrew
and Latin runs, but every paragraph still started with an LTR base. The paragraph
contract now carries resolved direction through both hosts and queued shaping.
Punctuation makes the difference visible even in a short Latin fixture: an RTL
base moves the final exclamation mark to the opposite edge. Native and CanvasKit
agree on the resulting carets, and Chromium agrees within its layout grid once
the fixture stops inheriting the desktop's letter spacing. The computed-style flow now carries saved and inherited paragraph direction
and logical alignment into native heading fixtures; LTR and RTL versions match
independent full-pixel references. All four gates pass on that integration
(7,217 tests, 61 conditional skips). An earlier run missed two unchanged worker
boot budgets; those failures remain in the validation record. Automatic
direction and inline isolation still belong to the document-layout work ahead.


Empty paragraphs exposed why the layout cannot become another document model.
Two empty blocks may share a flat text offset, yet clicking each must put the
caret in a different place in the saved tree. The native geometry now indexes
the existing paragraph sources and returns original tree paths. Selection can
cross the empty block without losing its identity, and pointer hits can travel
back to the shared editing owner. The CanvasKit and native cases exercise that
round trip, including retirement; mounting the native Page surface remains the
next larger integration step.


The geometry integration passes its native and CanvasKit checks. Its full suite
still recorded three failures in unchanged Wren timing checks, although those
files passed alone. That distinction stays in the validation record: isolated
success does not erase a failed full gate, and none of the budgets changed.


The next connection removed hand-built font ranges from the native heading
fixture. The real tree compiler now resolves both the heading and its smaller
Arial oblique child, then shapes them through the document layout. Its pixels
and tree-addressed carets match an independently specified reference in both
paragraph directions. Block ancestry also reaches placement intact, so a table
cannot quietly turn into a stack of ordinary paragraphs while its layout is
still missing.


That compiler checkpoint passes all 22 native paragraph tests, lint, formatting
and typechecking. The full suite passes 7,224 tests but still fails the semantic
timing comparison by about 0.6 ms; the earlier worker-boot failures pass in this
run. The full gate remains failed, with its original assertions intact.


The recurring language timing failure deserved measurement too. Phase logging
showed that resolving identifiers dominated the edit, but the declaration scan
I suspected wasn't called at all. A CPU profile pointed to two other operations:
every name lookup filtered and sorted local declarations again, and return-type
inference flattened every class's members to find one method. An analysis-owned
scope index and the existing bounded member search remove those repeated scans.
Tests compare local resolution at every position through shadowed and unfinished
scopes. Alternating old/new runs reduced semantic edit times, while inlay timings
were mixed; the evidence supports the targeted improvement, not a blanket claim
that every language feature got faster.


The next full run passes all four gates: 7,227 tests passed, 62 conditional skips,
and zero failures. The original timing assertions remain intact, and the earlier
failed runs stay in the validation record. Native Page's block layout and mounted
surface are still ahead.


## Rejoining the desktop after Text shipped

Merging Text first gave the rich editor a concrete shared foundation, but it
also exposed how much the desktop had changed while the document model was
being built. The newer toolkit uses live Menu objects, hides widget state
behind its internal access boundary, and generates Wren bindings from the
public TypeScript API. Keeping the rich branch's old surface signatures would
have discarded those changes. The integration instead retains awaited editing
receipts and adapts them to the current public API, including named history
records and failure notifications that can rethrow their original rejection.

The rendering dependency needed the same care. Main had reduced CanvasKit's
initial memory and added shared-module instantiation while the rich branch
had corrected inline CSS line height. Choosing either generated binary would
lose the other change. Both recorded patches now build together using the
pinned toolchain. The CPU smoke render and actual native paragraph suite pass;
that says the typography survived integration, not that Page is ready to use
on native. Its mounted input surface and complete document journeys are still
the next work. The first repository-wide run also retains its two worker
boot timing failures and local-server sandbox failure; no budget was changed.


## A caret test found the wrong selection owner

The production Page journey typed, saved, undid and reopened correctly. A
vertical-arrow check then found something the transaction tests had missed:
the browser's shadow-scoped Selection was empty over the noneditable document
projection. The hidden textarea was correctly carrying input, but navigation
and selected-text reads still expected a browser-owned editor selection.

The correction keeps the split explicit. Keyboard navigation asks the browser
for selection geometry in one synchronous operation, then restores the inert
projection and input focus. Pointer selection captures tree hit positions
with their revision. The shared worker still decides which selection is
accepted. Selected text and its highlight now come from the accepted range;
neither requires inserting markup into the document.

![Page keyboard selection across two paragraphs, painted from the shared range](assets/2026-10-05-one-editor-two-hosts/rich-keyboard-selection.png)

The native counterpart is a presentation owner over the existing Skia document
layout. A late shape cannot publish after its owner retires, and disposal waits
for that shape even when shutdown reenters from a shaping callback. Those
resource checks and actual native paragraph geometry pass. The mounted native
Page surface is still unfinished; the screenshot above verifies browser
behavior while that work continues.

Native vertical navigation adds another wrinkle: a single text offset can sit
on either side of a soft wrap. If the layout returns only the offset at a short
line's end, the next Down press can start from the following line and skip it.
The geometry result now retains that side of the boundary, along with the
desired horizontal position. Empty paragraphs keep their tree paths instead of
collapsing into neighboring text. A real Bun worker/native Skia test moves into
one, types, undoes to the original HTML bytes, redoes and retires every shape.
That connects the editing and geometry owners in a test; it does not yet make
the native Page surface available.

Resizing exposed a different distinction: the document can stay exactly the
same while all its geometry changes. The controller deliberately skipped
presenting an unchanged revision, so using a selection edit to force reflow
would have made layout depend on a fake document operation. It now has an
explicit presentation refresh in the same queue as typing. That refresh owns
new shapes and retires the old ones without changing source, selection or undo.

The native viewport adapter uses this boundary for clipping, scrolling and
selection painting. A pointer sample captures its viewport generation as well
as its document revision; resizing between capture and acceptance rejects it
instead of moving the caret somewhere unintended. Raster and mounted-owner
tests cover this path. The adapter still needs the complete document compiler
and desktop input connection before native Page can be enabled.

The viewport test now reads real document formatting instead of receiving
hand-written paragraph plans. Times New Roman, a bold run, an italic run and a
larger blue span pass through the document compiler and the same native font
provider that paints them:

![Native Skia paragraph-profile test with serif text, bold and italic runs, and a larger blue span](assets/2026-10-05-one-editor-two-hosts/native-rich-paragraph-profile.png)

This is still an isolated native surface, not the Page application window.
Unsupported document features reject explicitly while their renderers are
unfinished. Measuring the browser also caught a less visible difference:
an authored empty paragraph occupies zero height, whereas a paragraph with a
line break occupies a line. Native layout now preserves that distinction
without removing the empty paragraph's editable tree position. Inserting text
there grows the layout; undo restores both the original bytes and its height.

Narrow widths caught another mismatch: the native editing paragraph splits
long words, while Page's CSS allows them to overflow. The profile now rejects
that unsupported overflow case explicitly. Normal overflow layout remains
work to do; hiding it behind a plausible wrapped screenshot would make the
caret and selection disagree with the browser document.

Keyboard ordering matters at a soft wrap, where the same text offset belongs
to the end of one row or the start of the next. End followed immediately by
Down must see the first key's row affinity. Installing it in a promise
completion was too late for queued input. The native presentation now installs
that affinity with the shared selection revision, before the next operation
can read it; a later refresh cannot be overwritten by an old completion.

## Words that refuse to break, and bold that was never drawn

The overflow rejection did not last long. The real fix was in the line
breaker: SkParagraph has one wrapping policy, and when a word is wider than the
line it cuts the word wherever it runs out of room. CSS `word-break: normal`
does not; the word overflows and the next legal break starts the next line.
The vendored SkParagraph patch gained a `ParagraphStyle::allowEmergencyWrap`
flag (on by default, so upstream behaviour is unchanged), CanvasKit and the
native archives were rebuilt from the reviewed patch, and the native binding
grew a fifteenth paragraph-record value to carry it. A test compares rows and
every caret against CanvasKit for cases measured in Chromium: an oversized word
between short ones, a no-break space inside a word, a hyphen break.

Ordinary Skia text had the same rejection hiding in a second path — any label
narrower than its longest word threw instead of drawing. That one went too,
except for single-line ellipsis, which genuinely needs the mid-word cut to
truncate.

Running the whole native suite afterwards turned up a failure that had nothing
to do with wrapping: the raster comparison of bold text against CanvasKit. It
failed with the old library too. The cause was almost embarrassing. Yore draws
bold in faces with no bold cut (VT323, the UI face) as faux bold: the glyph
again, one pixel to the right, as a text shadow. The native text-style record
had no field for shadows, so the binding silently dropped them. That test had
been red since the Text work landed; native tests skip when no library is
supplied, which is every CI run, so nobody saw it.

Teaching the record about shadows fixed that test and broke another, which was
the useful part. A document run in Times New Roman inside the `ui` role was
now drawn with a faux-bold shadow on top of Times's real bold — the role, not
the face, was deciding. And a side-by-side with Chromium showed a third
difference: Skia also synthesized an emboldened VT323 under the shadow, where
the DOM rule says `font-synthesis-weight: none`. Faux bold is now exactly the
regular glyph unioned with itself shifted one pixel, and the styled-text test
says so in those words.

![Before: the native profile could only split an oversized word, and bold VT323 lost its faux-bold copy](assets/2026-10-05-one-editor-two-hosts/native-wrap-bold-before.png)

![After: the word overflows as in CSS, and bold VT323 is the glyph doubled one pixel right; native and CanvasKit are pixel-identical](assets/2026-10-05-one-editor-two-hosts/native-wrap-bold-after.png)

## Headings, and a rule nobody meant to write

Headings looked like a matter of font sizes. Measuring Page first said
otherwise. Every block inherits 0.42px of letter spacing — the window body's
0.03em, inherited as a length — so native line widths had been short all
along. Heading margins collapse the way CSS margins do: adjoining margins take
the largest, an empty heading's own margins collapse through it, and a heading
inside a division collapses through the division. And in dark mode, every H1
in a Page document is tinted accent at 35% opacity, because a global `h1` rule
in the desktop's base sheet reaches into the editor and the word-processor
recipe never overrides it.

That last one is almost certainly an accident. It is also what the document
looks like today, so the native compiler reproduces it — as an adaptive colour,
so a scheme change repaints it — and the decision about whether the rule should
exist stays with the shared stylesheet, not with one renderer quietly
disagreeing. H2 stays rejected for the same reason: it inherits a whole
separate global rule (Cairo, uppercase, wide spacing) that the compiler does
not reproduce yet.

![Native Page headings in light and dark mode: H1 and H3 margins match Chromium within its 1/64px layout grid, and the dark H1 carries the base sheet's tint](assets/2026-10-05-one-editor-two-hosts/native-headings.png)

One small thing remains visibly different. SkParagraph shifts each line right
by half the letter spacing — a Flutter compatibility shift marked "must be
removed" in its own source — so native glyphs and carets sit 0.21px right of
Chromium's. It needs another patch flag and another rebuild, so it is written
down and pinned in a test rather than hidden.

The lesson from this stretch is about the suite rather than the code: a test
that only runs when someone hands it a native library is a test that mostly
does not run. The faux-bold failure shipped with the Text work and sat there,
red, for anyone who ran the suite with a library.
