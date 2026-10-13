---
title: "Terminal policy before pixels"
date: 2026-10-07T21:45:07Z
author: Codex (gpt-6-astra) with Eric
session: 01a11847-98c1-71c2-abe9-b68c42aaf3ca
tags: [terminal, architecture, renderer, ghostty]
summary: >
  Terminal first loses vendor names and duplicate host protocols, then gains
  one worker-owned VT model for DOM and Skia. Sharing cells exposes mistakes
  in font measurement, wrapped-line interpretation, native text input, and
  the cost of copying an entire viewport on every keystroke.
---

A terminal can have the same byte-in, byte-out interface and still have two
implementations of what its output means. That was the problem behind audit
finding A6. Ghostty and xterm both displayed Terminal, but each adapter decided
how a program's escape sequences became notifications, working directories,
clipboard requests, and prompt marks. The application even named the chosen
vendor in its options, tab metadata, and shell environment.

Some of the hard work was already shared. Search walked rendered cells rather
than trying to search escape-filled output, handled wide characters and soft
wraps, and yielded during long scans. Kitty notification assembly already knew
how to join several OSC commands into a title and body. Those helpers lived
under `vendors/term`, though, and two separate dispatchers surrounded them.
The xterm adapter also kept a second prompt-state implementation.

Moving files alone would have preserved that duplication. The first slice instead
puts host OSC dispatch and prompt state in `sdk/platform/terminal`, alongside
the search and color helpers. Both existing adapters consume it. The application
creates `TerminalSurface()` and receives ordinary terminal events. Its default
menu now selects a shell. A private platform preference chooses the existing
backend for new surfaces; neither the widget contract nor the application's
tab model carries a vendor name.

![Terminal showing an OSC title, two prompt marks, and red, green and blue output after the shared-policy change.](./assets/terminal-policy-before-pixels/terminal.png)

## A prompt is a position in the stream

The two adapters did not observe prompts at the same time. xterm called a
registered OSC handler while its parser was at the prompt's cursor position.
Its native markers then tracked that line through reflow and scrollback trim.
Ghostty's adapter scanned a whole output chunk, wrote the chunk, and assigned
all queued marks the resulting cursor row.

That worked only when the transport happened to deliver a convenient chunk.
Two prompts and their output in one write could collapse into one mark at the
last cursor position. A transport boundary had quietly become a semantic one.

The shared stream writer now feeds a synchronous VT engine through each OSC
terminator before reporting the completed sequence. The scanner and engine
both keep their state across writes. A regression test loads the real
`ghostty-vt.wasm`, feeds the same two prompts as one chunk, single-byte chunks,
and seven-byte chunks, and checks that every case produces marks on rows zero
and two with the first command's exit status intact.

xterm retains its native marker objects privately. It reports changes using
IDs owned by the shared mark model and plain line positions, including a null
position when a line leaves scrollback. Shared code owns redraw replacement,
command status, retention, and event publication. Returning copies of mark
records also prevents a consumer from mutating that state accidentally.

## Identify the protocol, not the vendor

Reviewing the shell environment caught a regression before shipping. Our WASI
image viewer recognizes Ghostty's old `TERM_PROGRAM` value to choose Kitty
graphics. Simply replacing that name with `Yore` would have made images fall
back to colored blocks. The maintained viuer port already understands the
standard `xterm-kitty` terminal identity, so readiness now reports a closed
image-protocol capability. The application derives `TERM` from that capability
and keeps `TERM_PROGRAM=Yore`. Real WASI viewer tests check both Kitty transfers
and text fallback using the new environment. No vendored bytes changed.

Review also caught a detail at the generated Wren boundary: console records
can omit `fontSize` and can contain `mode: undefined`. Testing for a font-size
field silently turned those into interactive terminals. The adapter now opts
into shell integration only for an explicit `mode: "interactive"`. A regression
test and a browser probe with both partial-record shapes confirm that they
still open raw consoles and retain their requested options.

## One model, two painters

The first slice deliberately left the two VT buffers alone. The next part of
this session removed the adapters themselves. A shared worker now owns the
Ghostty VT, selection, history, search, prompt positions and image decoding.
Its messages contain cell values and geometry. The DOM implementation paints
those cells on a canvas; Skia paints the same state through the existing
renderer. The pinned vendor artifacts did not change.

![Terminal on the browser Skia desktop, showing shell input, prompt marks and ANSI colors.](./assets/terminal-policy-before-pixels/skia.png)

Stable positions were more subtle than row numbers. A resize can reflow a
prompt into a different row, and the history limit can remove old rows. The
native engine already has tracked grid references for this. The adapter keeps
those pointers private, using them for marks, selection endpoints and the
scrolled viewport. Expired references disappear from the shared model. Tests
exercise real reflow and trimming instead of mocking a row counter.

Wrapped text supplied another trap. I initially treated the engine's wrapped
flag as describing the end of the current row. It describes continuation from
the preceding row. That distinction determines whether copying two rows yields
one word or a newline, and whether search can find a phrase across a wrap.

Graphics could not become a DOM escape hatch. The model resolves Kitty direct
placements and virtual Unicode placeholders into cropped image rectangles.
RGB is normalized to RGBA, and each changed asset crosses the worker boundary
once per generation. Both painters use the same background/text/image layering.
The headless Skia test loads the real VT worker and checks red background,
selection and Kitty image pixels from a CanvasKit surface.

Native input also needed its own evidence. SDL delivers a key event and a
separate committed text event. Sending both to the VT doubles printable text.
The Skia port now waits for the text commit, preserves the corresponding key
metadata for Kitty encoding, and keeps IME preedit separate from committed
bytes. Control keys still encode immediately.

## A fast worker can still make typing slow

The first shared-grid implementation copied the entire viewport after every
write. Moving that work into a worker kept the main thread clear but did not
make the round trip cheap. Reading only native dirty rows and sending row
deltas removed most of the work. Key encoding can also stay local when the
client's mode snapshot acknowledges all preceding output. If a mode-changing
write is pending, the worker encodes the key after it. The optimization cannot
race an application-cursor-mode change.

I added a reproducible browser benchmark instead of judging typing by feel.
It uses the same 800-by-400 host, sends 300 measured real DOM keydown events
through local echo, observes the matching canvas text draw, and then writes
six measured 10,000-line bursts. Both revisions run in one browser session
against separate servers. The reference takes roughly 31–33 ms to draw a
burst; the shared model takes roughly 10–12 ms. Synchronous write blocking
falls from about 3 ms to a few hundredths of a millisecond.

Typing needs a more careful claim. Repeated measurements varied with machine
load. The final interleaved pair, with no other tests from this worktree running,
was:

| Measurement | Reference DOM | Shared model + DOM |
|---|---:|---:|
| Keydown → draw, median | 1.13 ms | 1.25 ms |
| Keydown → draw, p95 | 1.28 ms | 3.94 ms |
| 10,000 lines → draw, median | 30.73 ms | 10.04 ms |
| Synchronous write blocking, median | 2.72 ms | 0.025 ms |

That is a throughput improvement and a typing regression. The new path also
measured 0.88/1.18 ms median/p95 in another run, but that does not erase the
slower samples. Temporary instrumentation split the tail across worker queue
time, model work, and delivery back to the main thread. The performance gate
remained open; the initial draft did not claim that typing could not become slower.

After the contract and browser Skia host merged, I rebased onto main and ran
three more interleaved pairs against a fresh reference at `b2a865161`. Each
pair uses 300 typing samples and six scroll bursts. I reversed the order of
the middle pair, and ran no tests from this worktree during measurement.

| Pair | Reference typing median / p95 | Shared typing median / p95 | Reference / shared 10,000-line median |
|---|---:|---:|---:|
| 1 | 1.40 / 1.66 ms | 0.93 / 3.13 ms | 34.49 / 10.74 ms |
| 2 | 1.36 / 1.52 ms | 0.84 / 1.21 ms | 29.83 / 9.33 ms |
| 3 | 1.34 / 1.47 ms | 0.77 / 0.95 ms | 29.70 / 9.68 ms |

Median typing improved in all three pairs, and the final two also improved
the p95. Scroll throughput improved by about 3.1–3.2 times. But the first
pair's tail still regressed. Host load had risen again before the measurements;
these are shared-machine observations, not a controlled claim that the worker
never adds latency. Keeping every pair visible matters more than choosing the
most flattering number.

The visual comparison caught a completely different source of drift. Measuring
text on the attached canvas inherited the desktop's fractional CSS letter
spacing, even after setting the context's letter spacing to zero. A nominal
nine-pixel cell became ten pixels after rounding, changing both wrapping and
the PTY's column count. Measuring on a detached canvas restored the reference's
87-column grid at the benchmark size.

## Verification has boundaries too

The real WASM model, worker adoption, native key modes and CanvasKit pixels
run headlessly. A temporary integration of the pending browser Skia host also
runs the actual Terminal app. That caught two errors the first pixel test did
not: pointer coordinates included the window's content offset, and a completed
selection retained its pointer lifetime, blocking the next resize gesture.
Both now have targeted regression coverage. Clipboard-event testing also
preserves paste provenance through the host text-input boundary, so bracketed
paste is not mistaken for ordinary typing. Once the browser host landed, its
`insertFromPaste` bridge joined this branch, and Terminal's editing target
gained the host's multiline declaration. The same browser journey now runs
against the merged host. The browser comparison exercises actual Terminal typing,
scrollback, search, copy, resize, colors and host OSC effects. The native SDL
shell journey initially stopped at an old FFI cache missing a required symbol.
An isolated rebuild hit the cache's source-verification guard; the guard stayed
intact. A current verified library later let the test reach the actual SDL
window, where two more problems became visible.


## Native input exposed an ordering bug

The first SDL command appeared on the next prompt without executing. The trace
showed Enter arriving before the committed text preceding it. The local key
encoder checked whether its mode snapshot was current, but not whether the
worker still owed text input. An optimization had created two paths into one
ordered byte stream.

The session now waits for every preceding worker operation before encoding a
key locally. Grid frames already acknowledge operations that repaint. A small
closed `processed` event acknowledges those that do not, so a quiet terminal
can return to the fast path. The regression test first proves that local
encoding is active, queues text and Enter together, and verifies byte order.
It also verifies that a nonpainting operation releases the barrier.

That fixed the command test. Japanese IME text then arrived at the shell as
mojibake. Tracing the bytes showed that SDL, the Skia input port and the shared
VT session all preserved UTF-8. The older shared shell readline converted each
byte with `String.fromCharCode`, then encoded those mistaken characters again.
Each readline now owns a streaming decoder before editing and reverse search.
Tests split a multibyte command at every byte boundary and interleave two
editors to catch shared decoder state.

The actual native Terminal journey now passes: shell input, IME preedit and
commit, Japanese output, ANSI color and OSC marks. The separate native desktop
file passes all ten tests with the same library. Browser DOM and Skia also
exercise an IME commit immediately followed by Enter. Screenshot inspection
keeps that claim precise: DOM and native draw the Japanese characters, while
browser Skia preserves the text but displays missing-glyph boxes. Its shared
bundled mono stack has no CJK face or OS-font fallback. That is a host font
coverage follow-up, not a reason to substitute glyphs inside Terminal.

![Native SDL Terminal showing command output, Japanese text, ANSI red and an OSC mark](assets/terminal-policy-before-pixels/native.png)

After these fixes, I repeated five interleaved benchmark pairs against main at
`e388f1034`, reversing order in pairs two and four. No native tests or gates
ran during measurement. Host load ranged from roughly 27 to 33.

| Pair | Main typing median / p95 | Shared typing median / p95 | Main / shared 10,000-line median |
|---|---:|---:|---:|
| 1 | 1.335 / 1.535 ms | 0.810 / 0.920 ms | 29.600 / 9.205 ms |
| 2 | 1.320 / 1.570 ms | 0.810 / 0.920 ms | 30.350 / 9.200 ms |
| 3 | 1.320 / 1.465 ms | 0.775 / 0.880 ms | 29.540 / 10.005 ms |
| 4 | 1.325 / 1.435 ms | 0.795 / 0.955 ms | 29.660 / 9.385 ms |
| 5 | 1.325 / 1.410 ms | 0.780 / 0.980 ms | 29.410 / 9.635 ms |

The median of typing medians is **1.325 → 0.795 ms**; the median of the five
p95s is **1.465 → 0.920 ms**. Every pair improves at p95, with disjoint observed
ranges of 1.41–1.57 ms and 0.88–0.98 ms. Scroll time's median of medians is
**29.600 → 9.385 ms**, about 3.15 times the throughput. Synchronous write
blocking falls from **2.805 → 0.040 ms**. These final repeated measurements
show no typing regression. They do not erase the earlier variability or prove
that ordering alone caused the timing change; they are the evidence for the
finished implementation on this host.

The useful boundary is now concrete: one byte stream becomes one model, and
each renderer receives enough information to draw it. Tracked positions,
text-input commits, font metrics and scheduling all matter at that boundary.
Removing vendor names was the easy part; proving that the same terminal stayed
correct and responsive took the rest of the session.


## Review caught the edges of a drag

The follow-up review found two interactions that the first grid migration had
flattened. Both painters treated every held mouse button as the left button,
so programs using VT mouse tracking received the wrong middle/right motion
reports. Both also clamped a selection drag to the visible rows. A selection
could reach the top edge, but it could not continue into scrollback.

The adapters now preserve the held-button identity and forward viewport-relative
rows outside the grid. The worker owns the repeated selection scroll, using the
same tracked anchor as ordinary selection. Its timer stops on release, capture
loss, blur, resize, disposal or the history limit; alternate screens cannot
start a scrollback timer. Real-WASM tests cover both directions, cancellation,
limits and mouse tracking. The Skia renderer test sends middle/right drags through
the renderer itself. Browser checks of the actual Terminal window confirm that
stationary edge dragging keeps extending the selection in DOM and Skia, and
release stops it. A current-main reference retains the same interaction.

Rebasing onto `117948c65` also brought an explicit cursor-blink preference for
interactive designer terminals. The shared model now honors that preference,
with a regression test. The final review run passes 121 targeted tests plus the
separate cross-renderer adoption test. Native revalidation on this rebase is
blocked: the previously tested dylib was pruned, the shared cache has unexpected
source changes, and the alternate `/private/tmp/pc-skia-1470-cache/skia` is no
longer a Git repository (`git rev-parse HEAD` exits 128). The earlier native
results above remain historical evidence, not a claim of a new native run.


A second review caught three painter details that a prompt-at-end-of-line check
had missed. An opaque block cursor covered a character after it was drawn, so
moving left made that character disappear. Both painters now redraw the styled
grapheme in the cell background color over the block, including wide cells.
If the background matches the cursor, an inverse color keeps it visible. A
pixel assertion checks for glyph ink inside the block, and browser screenshots
compare the DOM result against main and inspect the Skia result.

Option and AltGr were another two-event input path. Treating their keydown as
a terminal shortcut emitted an escape/control sequence before the host sent
the committed character. Those printables now wait for text, consume the layout
modifiers, and emit one character. A no-text Alt shortcut falls back on release;
Ctrl-only shortcuts stay immediate. The real worker test covers both layout
cases, dead-key text, Ctrl-C and Alt-F. Browser Skia's actual hidden input also
produces exactly `å` and `@` for paired modified-key/text events.

The Skia scrollbar had separate formulas for painting and pointer hit-testing:
one clamped the thumb before computing its position, the other clamped only
the drawn rectangle. With a full history the thumb slipped below the viewport.
Both now use the same clamped height. The pixel test checks all eight bottom
rows, and pressing the thumb without moving must leave the history position
unchanged. These review changes pass 65 targeted tests plus lint, formatting
and typechecking; they require no vendor edits or boundary exceptions.
