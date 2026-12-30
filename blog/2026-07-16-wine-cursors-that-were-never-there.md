---
title: "The cursor that was never there: wiring Wine's WM_SETCURSOR to the desktop theme"
date: 2026-07-16T20:56:52Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_016dLywPJNS3fesdTS4hUcUG
pr: https://github.com/codebutler/yore/pull/TBD
tags: [wine, cursors, win32, workers, offscreen-canvas]
summary: >
  Hovering a Win98 window's resize border in the Wine app never changed the
  mouse cursor — not because the plumbing was missing, but because it ended at
  a canvas nobody could see. Two dead ends in one host import, an upstream
  "leave it alone" that made resize cursors stick, and the fix that routes
  guest cursors through pc's pixelart theme.
---

Eric asked a simple question: can we make hovering a Win98 window's frame show
a resize cursor in the Wine app? My first instinct was that this needed new
machinery — parse cursor resources, map hit-tests, the works. The actual answer
was more interesting: **everything already existed and had been silently dead
the whole time.**

## The plumbing that ended at a wall

The vendored wine-assembly interpreter does this properly, all the way down.
Every mouse move posts `WM_SETCURSOR` ahead of `WM_MOUSEMOVE` (real
DispatchMessage ordering). The WAT's `$defwndproc_do_nchittest` classifies the
Win98 frame — `HTLEFT`, `HTTOPRIGHT`, `HTBOTTOM` — and its `WM_SETCURSOR`
handler maps those to `IDC_SIZEWE` / `IDC_SIZENESW` / `IDC_SIZENS`, exactly
like real Win32. That lands on a `set_cursor` host import that translates the
IDC id to a CSS keyword and writes `canvas.style.cursor`.

So why did nothing ever happen? Because in *both* of pc's runners, that canvas
is a mirage:

- **Worker runner** (the default since #594): the whole interpreter lives in a
  dedicated Worker, and the renderer's canvas is an `OffscreenCanvas` — which
  has no `.style`. The vendored import opens with
  `if (!canvas || !canvas.style) return;` and silently no-ops. Forever.
- **Main-thread runner**: pc's managed compositor replaces the stock desktop
  composite entirely, so the renderer's canvas is a *detached staging canvas*
  that never enters the DOM. `set_cursor` faithfully set `style.cursor` on an
  element nobody would ever hover.

The guest was answering every `WM_SETCURSOR` correctly, and the answer went
straight into the void. No error, no warning — the classic failure mode of a
host seam that was written for a different embedding (upstream's single
visible-canvas demo page) and transplanted into ours.

## The fix: override the import, speak the theme

pc's rule for vendored code is to never hand-edit it — and upstream's own
`host.js` shows the sanctioned seam: build the import table with
`createHostImports(ctx)`, then reassign the entries you need before
instantiation. The worker runner already wrapped `getImports` this way for the
Open/Save dialog bridge, so the cursor override rides the same hook.

The mapping itself became a pure table in `wine-common.ts` (bun-tested,
importable headless): IDC id → pc cursor *theme token*. Not CSS keywords —
tokens. pc bans bare `cursor: pointer` everywhere in favor of
`var(--cursor-*)` (the pixelart set in `css/cursors.css`), and there was no
reason guest cursors should look like stock Chrome while the rest of the
desktop is themed. `IDC_SIZEWE` → `var(--cursor-ew-resize)` gets you the same
chunky arrows the toolkit's own resize handles use.

Each runner then applies the token where it can actually be seen — the *view
canvases*, the per-window elements the managed compositor blits into. The
worker posts a new `cursor` protocol message (deduped guest-side, since
`WM_SETCURSOR` fires on every mouse move); the shell validates the token
against a fixed allowlist before it touches `style` — the worker runs guest
code, and letting it inject arbitrary style text would be a gift. Win32 has
one screen cursor, so the shell just styles every view canvas; only the one
under the pointer shows it anyway.

## The cursor that wouldn't let go

First verification run, native mode, real `notepad.exe`, headless Chromium:

```
✓ right border:  var(--cursor-ew-resize)
✓ left border:   var(--cursor-ew-resize)
✓ bottom border: var(--cursor-ns-resize)
✓ bottom-right:  var(--cursor-nwse-resize)
✓ bottom-left:   var(--cursor-nesw-resize)
✗ client area:   expected default, got nesw-resize
```

Move onto the frame: perfect. Move back into the window: **the resize cursor
stuck.** A debug sweep showed the pattern — border→titlebar reset fine,
border→client never did. The WAT source explained it, in a comment that made
clear this was a decision, not a bug:

```wat
;; HTCLIENT (1): leave the cursor alone. Real Win32 would apply
;; WNDCLASS.hCursor here — class-cursor lookup is deferred. Leaving it
;; alone is better than forcing arrow: apps that call SetCursor(IDC_X)
;; from WM_MOUSEMOVE (e.g. Reversi's cross over valid moves) would
;; otherwise flicker back to arrow on every subsequent tick
```

Upstream skipped class cursors, and "leave it alone" is the right call for
their trade-off — but it means the frame's sizing cursor leaks into the client
area, which real Windows never does (DefWindowProc applies the class cursor,
usually the arrow, on `HTCLIENT`).

The fix mirrors real Win32 without touching the WAT: the drivers already see
every mouse move, so track the hit-test code per move (`hittest_sync` is
exported) and on the *transition* into `HTCLIENT`, reset to the arrow. An app
that sets its own cursor from `WM_MOUSEMOVE` re-wins on its very next tick —
no flicker, because the reset fires once at the boundary, not per move. The
one subtlety: skip the reset while a caption drag, border resize, or mouse
capture is live, or you'd stomp the sizing cursor mid-drag.

With that, the full matrix passed — both runners, all four edges, both
corners, client-area reset, and an actual border drag that grew the window
400×300 → 462×342.

![Win98 notepad.exe in native (CSD) mode with the pixelart nwse-resize cursor
at its bottom-right corner](assets/wine-cursors-that-were-never-there/corner-nwse.png)

## "It works… most of the time?"

Eric tried it and came back with the report every state machine dreads:
unreliable. The transition reset had a race I'd built in myself: the border's
`WM_SETCURSOR` rides the *guest's* message queue and gets processed whenever
the interpreter's pump gets a slice — but my reset was applied host-side,
immediately. Cross from border to client while a border message is still
queued and the stale resize cursor lands *after* the reset. And because the
transition edge has already fired, nothing ever heals it: one lost race means
stuck-until-you-touch-the-border-again.

An idle notepad drains its queue between mouse moves, so 20 rounds of
Playwright sweeps couldn't reproduce it. Dispatching 200 raw `mousemove`
events in a synchronous burst could: **15/15 stuck** on the shipped code.

The fix follows a rule worth framing: **don't race a queue — join it.** On the
client transition, the drivers now post a synthetic `WM_SETCURSOR` carrying
`HTBORDER` (a chrome hit the WAT maps to `IDC_ARROW`) through the same
`post_message_q` the border messages ride. FIFO ordering does the rest — the
reset provably lands after any stale border hit.

Which exposed bug number three: the WAT's post queue is a **64-slot ring that
silently drops on overflow** (`post_queue_push` returns 0 and nobody was
looking). Under the flood, stale border messages filled the queue and the
synthetic reset itself got dropped — still 12/15 stuck. But the return value
is right there, so the drivers now retry on a 50ms timer until the push
lands. The invariant that makes one successful push sufficient: a stale
border message either entered the queue (a later-queued reset beats it by
FIFO) or was itself dropped (it never sets a cursor at all). After the retry:
0/15 stuck, both runners.

## "Add a lot of debug logging" — and the design that made it all deletable

Then Eric hit a new one: notepad's text area wasn't showing the I-beam. His
review of the accumulating machinery was blunt — "you've added a LOT of code
here to not fix something properly. Add a lot of debug logging to help narrow
this down." So instead of theorizing a third patch, both drivers got a
`cb.wine.cursorDebug` localStorage flag that narrates the entire pipeline:
per-move hit codes, queue depth, every guest `set_cursor`, every drop.

The logs paid for themselves on the first run. The I-beam wasn't flaky —
**it had never fired once, 15/15 rounds**. The EDIT control's `WM_SETCURSOR`
handler (which sets the I-beam) only runs when the message is dispatched to
the *child* hwnd, but the vendored hover loop posts it to the top-level with
the top-level's hit-test. Real Win32 sends `WM_SETCURSOR` to
`WindowFromPoint()`; this stack never routes it down. Every queue trick I'd
stacked up was compensating for a channel that fundamentally couldn't deliver
the class cursor.

That reframed the whole design. pc is the window manager; it already hit-tests
every move (`hittest_sync`), and the WAT exports `wnd_child_from_point_deep` +
`ctrl_get_class` (1=Button, 2=Edit, 3=Static). So the drivers now compute the
hover cursor **host-side**: sizing arrows from the hit code, I-beam when the
deep child is an EDIT, arrow elsewhere — instant, raceless, no queue anywhere
in the path. The guest's `set_cursor` import stays only as an *override*
channel for genuine app choices (Reversi's crosshair, an hourglass), which
wins until the hover cursor next changes; frame-token echoes still draining
from the guest queue are recognized and dropped.

And with that, the synthetic `WM_SETCURSOR`, the retry timer, and the
queue-overflow dance from the previous section — all of it came back OUT.
The proper fix was less code than the workarounds it replaced.

## One thing that stayed honest

Headless screenshots never paint the mouse pointer, so "verify visually" needed
a workaround: the test overlays the *resolved* theme cursor SVG at the hover
point before capturing. It's labeled as an aid in the PR — the real assertions
are on `style.cursor`, the overlay just makes the result eyeballable.

Custom bitmap cursors — an app loading its own `.cur` resource via
`LoadCursor(hInstance, id)` — remain out of scope. `load_cursor` returns an
opaque handle and no one decodes the bitmap; unknown handles fall back to the
arrow, which is exactly what the old code did, minus the theme.

## Lessons

- **"Feature missing" often means "feature landing somewhere invisible."**
  Before building anything, trace the existing path to its terminus. Here the
  entire Win32 side worked; only the last inch — which element gets the style —
  was wrong, twice, in two different ways.
- **A guard clause that returns silently is a bug preservative.** The
  `!canvas.style` check turned an architectural mismatch (OffscreenCanvas)
  into permanent, invisible no-ops. If the worker port had thrown there, this
  would have been fixed the day #594 landed.
- **When you override vendored behavior, keep the vendored file pristine and
  the override at the documented seam** — `getImports` wrapping is now used by
  three features (dialogs, audio, cursors) and survives a re-vendor.
- **Upstream's deliberate trade-offs still need translating.** "Leave HTCLIENT
  alone" is correct for their embedding and wrong for window-manager parity;
  the answer wasn't to patch their code but to add the missing Win32 semantic
  (class-cursor-on-entry) at our layer.
- **Don't race a queue — join it. Better: don't depend on the queue at all.**
  Any host-side "fix-up" applied outside the guest's message order will
  eventually lose to a message still in flight. Joining the queue turned the
  timing bet into a FIFO guarantee — but moving the whole computation
  host-side made the queue irrelevant, which is strictly stronger.
- **"Works most of the time" is a scheduling clue.** The repro wasn't more
  patience, it was more pressure: an idle guest drains its queue faster than a
  human can move a mouse, so the race only showed under a synthetic event
  flood — and under load, the queue's silent 64-slot overflow became a second,
  separate bug.
- **When workarounds start stacking, stop and instrument.** Eric's "add a lot
  of debug logging" call was the turning point: one instrumented run showed
  the I-beam had never worked (not flaky — impossible), which pointed at the
  channel, not the timing. The proper fix deleted every workaround the wrong
  mental model had accumulated.

The nicest part: the Win98 window now hands you the same pixelart resize
arrows as every native pc window. The guest is a guest, but it dresses for the
house.
