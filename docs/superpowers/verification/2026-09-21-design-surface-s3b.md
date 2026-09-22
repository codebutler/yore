# S3b verification — text editing and keyboard in the flagged author view

Reference: `origin/wrench-i14-s1-slide-extract` (`95b7b4c96`), one reference
worktree, `python3 dev-server.py` on 8014 (this tree) / 8015 (S1), two
agent-browser sessions. **Both sessions asserted at 1280x900 before every
comparison** (the S3a colour-shift lesson). Chromium headless, dpr 1. Window
720x540 at (100,60); other windows hidden; window opacity asserted 1; PNGs read.

## Input driver

`agent-browser mouse` cannot express a click count or held modifiers, so it
cannot produce a real double-click, Shift-click or Alt-drag (S3a recorded the
modifier half). Those inputs, and only those, go through
`Input.dispatchMouseEvent` / `Input.imeSetComposition` on the SAME
agent-browser session's CDP endpoint (`agent-browser get cdp-url`), with
`clickCount: 2` for a double-click. No Playwright. Keys use
`agent-browser press`; navigation, evaluation and screenshots use agent-browser.

## Text editing (flag ON)

- **Real double-click** on a text object enters the edit: the object becomes
  the `interact` item, the contenteditable has focus, the format bar shows.
- Typing, `End`, Backspace inside the text edit the text and never delete the
  object. A real click inside the text places the caret (typed `_` landed
  mid-word).
- **Bold / italic / underline round-trip through runs**: mouse-select a range,
  press B (and I + U on a second range), dismiss: the model holds
  `[{c plai, b}, {n }, {text, i, u}]`.
- **IME**: `imeSetComposition("にほ")` keeps the edit open mid-composition
  (`compositionstart`), `insertText("日本")` ends it; the committed text is
  `edge日本`.
- A press on the artboard outside the object ends the edit (`onDismiss`);
  a press on the toolbar ends it by blur. Either way the model changes once:
  one undo restores the old text, a second undo changes nothing.
- Pressing a format-bar button does not dismiss, although the bar lies outside
  the item's rectangle (unit test + browser).
- Format bar at the right edge (text at x=590, y=0): same position as S1
  (730,175 88x28), not clipped. Decision recorded in the addendum: the artboard
  does not clip while `interact` is active.

## Double-click dialogs (PR #1012's note)

On S1 a real double-click opens nothing: pointer-down re-renders the card, the
node is replaced, and Chromium never delivers `dblclick` (confirmed with
`clickCount: 2` on S1 for text, button and shape). The flagged path does not
have the bug - the capture layer is retained across the selection change - and
a real double-click opens the Button dialog and the Shape dialog. The Shape
dialog then hits the colour-input `setSelectionRange` exception that PR #1012
fixes; that fix is not in this stack and is not S3b's.

## Keyboard (flag ON, through `Window.onKey`)

Real keys with a button object selected: arrows moved it +2,+1; Shift+arrows
resized it +1,+1 from the south-east corner; Delete removed it; Ctrl+Z
restored it; Ctrl+Shift+Z removed it again; undo walked back through the
resize. None of these fire while a text edit, a text field or a control that
owns its keys has the input (pure mapper, bun-tested).

## Gestures re-run (flag ON, real mouse)

Seven variants (plain text, rich text, button, image, rectangle, ellipse,
line) on both layers: move plus all eight handles per object, 126 drags, all
correct; six of them are the minimum-size clamp holding `h = 10` where an
unclamped resize would give 4. Shift multi-select (2), group move, Shift-click
toggle-off and marquee pass on both layers. With a temporary `grid(10)` (not
committed) a +13,+7 drag snapped to +10,+10 and the same drag with Alt moved
+13,+7.

Inertness: all 16 item wrappers are `inert` in pointer mode; twelve Tab presses
never put focus inside the items; during a text edit exactly one wrapper is not
inert and focus is inside it; after dismissal all 16 are inert again and focus
is on the design surface.

## Budget (S3a ruling: <= 8 ms / <= 2 ms)

| Case | 50 objects median / p90 | 3 objects median / p90 |
| --- | ---: | ---: |
| S1 reference | 1.13 / 1.20 ms | 0.54 / 0.60 ms |
| Flag ON, S3b tree | **5.45 / 6.12 ms** | **1.30 / 1.71 ms** |

Pass. (S3a measured 4.91 / 1.21 ms; each text object now carries one more
computed and one event handler.)

## Flag OFF

Author, selected, paint (real stroke), Play, text-edit and Present are
byte-identical to S1 (`cmp`) on the final tree. The shared
`SlideTextEditor` changed (format-bar selection fix, optional placement,
`commit()`); the rest state is unaffected.

## Not covered

Collaboration peers, PDF raster parity, HiDPI, light theme, the other five
paint tools, touch input. A card switch, layer toggle or collaboration echo
WHILE a text edit is open was not exercised: if the wrapper retires before the
`editing: false` patch lands, the renderer stops the editor without committing
and the edit is dropped. S4's parity pass should cover it. A real IME (OS candidate window) was not available
headless; composition was driven through CDP.

## Gates

`bun run lint`, `bun run format:check` and `bun run typecheck` pass (exit 0).
`bun test`: 3,527 pass, 3 fail, all timeouts, run while the host's load average
was about 188 (other agents): the two ruled load-sensitive timeouts
(migration idempotence 15 s, renderer-import category check 5 s) and
`scripts/renderer/single-window-policy.test.ts` "calculator operation
scenarios" at its 5 s timeout. That file passes 3/3 with `--timeout 60000`
under the same load and passed in the S3a run; no assertion fails. No timeout
was changed.
