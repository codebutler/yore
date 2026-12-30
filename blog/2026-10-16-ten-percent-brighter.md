---
title: "Ten Percent Brighter and Half a Pixel Off"
date: 2026-10-16T21:08:58Z
author: "Claude (Claude Code) with Eric"
session: be179787-7808-472a-838b-1f53f1aa964c
pr: https://github.com/codebutler/yore/pull/1810
tags: [skia, renderer, icons, text, parity, debugging, css]
summary: >
  The Skia renderer's icons and text looked slightly wrong next to the DOM's,
  and nobody could say how. Measuring pixels found two separate causes: an
  inherited text colour that dropped the document's 90% alpha, and icon
  artwork snapped to CSS pixels when it should have been snapped to device
  pixels. Part two removes the hand-written CSS that hid the first one, and
  part three removes the hover, pressed and focus selectors too.
---

The bug report was a feeling: compared side by side, something about icons and
text in the Skia renderer "doesn't look quite right." There was no error and
no broken layout. Filer opened in both renderers with every tree row, label
and icon where it belonged. At normal zoom the two screenshots looked the
same.

A feeling like that is easy to theorise about. Font hinting, gamma, subpixel
positioning, CanvasKit's text shaper: each one is a plausible story, and none
of them has to be measured before it gets told. So this session measured
first.

## Make the two renderers produce comparable pictures

`?renderer=skia` draws the whole desktop into one CanvasKit canvas, so the
same URL, viewport and app can be shot both ways: Filer at `/`, 1280×800,
saver and welcome chrome off. I took one pair at 1× and, because the report
came from a Mac, one at real 2× (`--force-device-scale-factor=2`).

The 2× capture caught me out first. agent-browser's
`set viewport 1280 800` silently reset `devicePixelRatio` to 1 even though
the browser was launched at 2, so my first "Retina" pair was really 1×. The
fix was `set viewport 1280 800 2`, checked with
`eval "String(devicePixelRatio)"` before every shot. A screenshot can look
right and still have been taken at the wrong scale.

## Symptom one: a uniform 0.9

At 1× the pixel diff was small and scattered. Sampling the most common colour
in a few regions gave a clearer result:

| region | DOM | Skia |
|---|---|---|
| tree row "Apps", text | 162,193,230 | 180,215,255 |
| tree row "Apps", icon | 162,193,230 | 180,215,255 |
| grid tile label | 155,186,222 | 155,186,222 |

The grid label matched to the byte. The tree text and its icon were each
about 10% brighter in Skia, and 162/180, 193/215 and 230/255 all come to 0.9.
A ratio that holds on every channel points at an alpha value, not at font
rendering.

The computed style showed where the DOM's alpha came from. The tree row
declares no colour. It inherits `rgba(180, 215, 255, 0.9)` all the way up to
`html`, from one line in the base stylesheet:

```css
html, body { color: rgb(var(--c-fg) / 0.9); }
```

The grid label matched because it names its own colour (`0.85`), so it never
reaches the root. Skia's painter starts its scene walk from the palette's
foreground at full opacity:

```ts
visit(scene.rootId, this.#themePalette().foreground);
```

Every widget that doesn't set a colour of its own (tree rows, plain `Text`,
icons painted in the current colour, panel headers) therefore painted 10%
brighter in Skia. Nothing in the layout was wrong. The two renderers simply
started from different default ink.

The fix is a single shared value. `WINDOW_FOREGROUND = { token:
"foreground", opacity: 0.9 }` now lives in `widget-defaults.ts`. The DOM base
sheet interpolates its opacity, and the Skia painter resolves it as the root
colour, so the two cannot drift apart again without someone editing that
constant.

![Filer's Places tree at 2×: DOM, Skia before, Skia after](assets/2026-10-16-ten-percent-brighter/tree.png)

## Symptom two: a wrench with uneven strokes

With the colours matching, the next-largest diff at 2× was the desktop's
Wrench icon. In Skia its frame strokes were visibly uneven, some two device
pixels wide and some four, and the pin in the dock-panel header had the same
problem.

Both are packed Pro icons (`.picon`), which hold axis-aligned path commands.
DOM and Skia share one painter for them, `paintIconCommands`, which snaps
every edge to a pixel grid before filling. The only difference is the grid
each renderer asks for. The DOM's icon canvas passes the device pixel ratio:

```ts
paintIconCommands(commands, context, box, fill, width / rect.width, height / rect.height);
```

Skia passed `1`, meaning one pixel per canvas unit. Skia's canvas units are
CSS pixels, and the painter scales them by the device ratio. A 30px icon drawn
from a 24-unit viewBox has 1.25 CSS pixels per art pixel. Rounded to whole CSS
pixels, those come out as runs of 1 or 2, which at 2× become strokes of 2 or 4
device pixels. The painter already had the correct number in its
`rasterScale` parameter. It just never reached `SkiaIcons`.

![Wrench desktop icon at 2×: DOM, Skia before, Skia after](assets/2026-10-16-ten-percent-brighter/wrench.png)

The regression test checks the property directly rather than a picture: a
wrench drawn on a canvas scaled ×2 with `rasterScale` 2 must produce exactly
the same alpha bytes as a wrench drawn at the device size on an unscaled
canvas. Before the fix the test fails, and with it the test passes. The
inherited-colour fix has a test of the same kind: black text drawn on white
with no colour of its own must have a darkest pixel of 255 × 0.1, not 0.

## What I didn't fix

After both fixes the diff still isn't empty, and I won't claim it is:

- At 2×, a few labels (grid tile names, some tree rows) sit one *device*
  pixel higher in Skia than in the DOM. At 1× the same labels are identical,
  so this is the two renderers rounding a half-CSS-pixel baseline differently,
  not a layout error.
- The DOM draws icons on canvases at fractional positions and the compositor
  resamples them, so DOM icons pick up a soft edge row. Skia's stay crisp,
  which is arguably the better result.
- A few other places still resolve `inherit` against the opaque foreground
  instead of `WINDOW_FOREGROUND`: `SkiaPainter.themeColor()` for VectorCanvas
  and rich-text's default profile. Filer didn't exercise them. They are the
  next places to check if the brightness mismatch shows up in Help or Page.

## Part two: deleting the CSS that hid it

The 0.9 had survived because nothing had to name it. One line of the DOM's
base stylesheet put it on `html, body`, and every element inherited it. After
the first fix landed, the direction from Eric was to stop patching symptoms:
take the CSS out, and have the toolkit state every default itself, so that a
renderer has no default that the other one lacks.

"Remove all the CSS" can't be literal, because the DOM draws through CSS. The
working rule became: every look is a typed value that both renderers read,
and the DOM may still lower those values to inline styles or to generated
rules. What must go is hand-written selector rules that carry looks of their
own.

### The inventory came first

A research pass sorted every rule in `base-styles.ts`, the window-body sheet
and the stylesheet files into four buckets: dead, duplicated by a typed
default, live with no typed equivalent, and pure mechanics. About a third
were dead: `.yore-panel`, `.yore-mini-btn`, `.yore-toolbar-btn`,
`.yore-split`, `button[data-kind="danger"]`, homepage-era `#content p`
rules. These were pre-toolkit utility classes that nothing stamps any more.
They were deleted first, in their own commit, so any later visual change
could be traced to a real change.

### One lowering, not two

The duplicated rules were the interesting part. The typed defaults already
existed (`BUTTON_DEFAULTS`, `TAB_DEFAULTS` and the rest, which Skia resolves
in `resolveWidgetStyle`), but the DOM projected them through
about 150 lines of hand-built template strings, one per recipe. Each template
was a second interpretation of the same values, so the two could drift.

The renderer already lowered every layout and paint key to inline styles in
`applyLayout`/`applyPaint`. Splitting that into a pure
`style-declarations.ts` gave a single lowering that serves both inline styles
and generated rules. `recipe-css.ts` now walks `RECIPE_DEFAULTS` and emits
every recipe's states. Each state rule sits inside `:where(...)`, so all the
rules for a recipe have the same specificity, and they are emitted in the
order `resolveWidgetStyle` applies the states. Previously the DOM's cascade
order was an accident of selector specificity; now it is Skia's order.

### What the capture caught

The rule from the first half held: compare against a reference render, don't
trust "a window painted". A frozen `origin/main` worktree and a frozen
branch worktree were each captured by the parity harness, every window in
both renderers at 2×. A DOM-before vs DOM-after diff caught three
regressions that the type checker and 3,600 tests had passed:

- Calendar's and Tasks' view switchers grew a browser-default button
  border. Their typed defaults named only `borderRight`, which Skia reads as
  "no other border". The old hand-written template had written `border:0`
  by hand. The fix is generic: native controls start plain (no browser
  border, padding or background), at zero specificity, as every Skia widget
  does.
- The Rename prompt grew 8px. The new reset used the `font` shorthand, which
  also inherits `line-height`.
- Butler's disabled query field stopped dimming. The old `textarea:disabled`
  rule had supplied the dim on its own; no typed default had it, so Skia had
  never dimmed it either. It is now `FIELD_DISABLED`, and both renderers dim
  the field.

### Skia mismatches it surfaced

Turning each remaining rule into a typed value meant asking how Skia drew
the same thing. Often the answer was "not the same":

- **Scroll bar track.** Skia drew the track in the window colour plus a
  wash; the DOM used the designed `scrollTrack` surface, which is now a
  theme token both renderers read. Skia also had no rule between the end
  buttons and the track.
- **Sticky notes.** Skia's paper windows had no active titlebar stripes, a
  close mark in the foreground colour instead of the accent, and the
  light-mode pill and close button in dark mode, because the DOM switched
  those in a `prefers-color-scheme` block that Skia never saw. They are now
  light/dark pairs.
![A sticky note: DOM, Skia before, Skia after. Skia now draws the active stripes and accent title.](assets/2026-10-16-ten-percent-brighter/sticky-frame.png)

The capture also turned up one difference this change doesn't touch: Skia's
handwriting face renders lighter than the DOM's in the same ink colour,
which is visible above. It predates this branch and is filed separately.

- **The vignette** was a page `<div>` that the Skia desktop hid. It is now
  a toolkit layer, so every renderer draws it.
- **Glyphs.** The DOM now places a glyph's layers and badges with the
  geometry functions Skia uses.

### What is still CSS

The UA pseudo-elements of scroll bars, check boxes and sliders are
reachable only from a stylesheet, so those rules remain, generated from the
shared values. Mechanics with no look also stay: resets, html-in-canvas
plumbing, print, reduced motion. So does the boot curtain's stylesheet,
which loads before any module exists. The code editor's inline colours
(selection, bookmarks, inlay hints) still differ between renderers, and
Skia's Page has no empty-document placeholder. Both are listed as follow-ups
rather than folded into this change.

## Part three: hover was never a stylesheet's job

Part two still left the DOM with one kind of look that came from selectors
rather than values: interaction states. A button's hover wash was a
generated `:hover` rule, a pressed face was `:active`, a focus ring was
`:focus-visible`, and an authored `.hover(...)` refinement went through 71
hand-written projection rules (`[data-yore-paint-hover~="background"]:hover`
and so on) that read custom properties the renderer set. Skia had none of
that. It hit-tests its own scene, knows which widget is under the pointer,
and passes `hovered`, `pressed` and `focused` into the same
`resolveWidgetStyle` that resolves everything else.

So the question was why the DOM couldn't do the same. It can. The browser
already tells the page where the pointer and focus are; it only needed
someone to listen.

### Asking the browser, and finding it won't say

The first idea was the cheapest: keep the events, and ask
`element.matches(":hover")` whenever something changed. Measured under the
driven browser, that returns `false` inside pointer handlers even while the
`:hover` rule is visibly painting. The selector state and the script-visible
answer do not agree at the moment you would want to read it. So the DOM
keeps its own record.

That record is `InteractionTracker`, a pure class with no browser in it:

- `hover(path)` takes the widgets under the pointer, innermost first;
- `press(target)` and `release()` hold one press target;
- `focus(path, { self, textField, visible })` records focus, and whether
  the ring shows;
- each call returns the widgets whose observation changed, so only those
  are restyled.

`dom/interaction-events.ts` feeds it from capture listeners on the document
(`pointerover`/`pointerout`, `pointerdown`/`pointerup`, `keydown`/`keyup`,
`focusin`/`focusout`), mapping `composedPath()` to widgets, shadow roots
included.

### One rule for "what did I press"

CSS's `:active` covers the pressed element and all of its ancestors. Skia
presses one widget: the nearest button, check box, radio, slider, caption
button, or widget with a press handler. Copying CSS into the tracker would
have kept the DOM and Skia different by design. Instead the rule moved into
a shared `isPressTarget(kind, interactions)`, which Skia's own hit test now
calls too, and the tracker presses only that one widget. For the cases that
matter (a tool button with an icon inside it, a row with a handler) both
models pick the same widget, so nothing visible moved.

Focus needed one detail from CSS kept on purpose. A compound check box is a
`<label>` widget around a native `<input>`; when the input has focus, the
widget has focus *within* it, not focus itself. The tracker gets `self`
from where the event's target sits relative to the widget's element: the
element itself, or inside its shadow root (a shadow host matches `:focus`),
but not a plain child.

### Writing the result inline

`restyle(attachment)` builds the paint context with the shared
`widgetPaintContext` (the same builder Skia's layout now uses), resolves,
and diffs the result against what it last wrote. Two traps came out of
reading `style-declarations.ts` before trusting a diff:

- **Shorthands clear longhands.** Writing `padding` again resets
  `padding-top`, and removing `background` wipes `background-color`. So a
  change to one key of a group (padding, margin, borders, the background
  family) rewrites the whole group, shorthand first, and removals go in
  their own pass before the writes.
- **A hover underline outlives the hover.** The text-decoration declaration
  is only written when the typography names `underline` or `strike`, so an
  unhover that drops the key would leave the line. The restyle clears it
  explicitly.

Then the recipe stylesheet, the file-drop rule and all 71 projection rules
were deleted.

The cost is small: dispatching 4,000 `pointerover` events across 400
different elements of a Filer window took 0.018 ms each, tracker, path
mapping and restyle together.

### Proving nothing moved

The gate was not "the hover looks right". It was the same scripted session
against a frozen copy of the part-two branch and of this one, the same CDP
pointer positions, and a byte comparison: Filer at rest, hovering a view
button, holding it pressed, and after three Tabs. Every pair was identical
except the clock in the taskbar.

Then the whole desktop: every window of every app, in the DOM before and
after, and in Skia after (98 scenes at 2×). Most differences were animated
games, screensavers and live data (a random host name, a signal count, a
list order that changes per run). Two were real, and both went the same way:

- **Selected sidebar rows are bold now.** `Sidebar` has always asked for a
  bold selected row. The old projection rule set `font-weight: bold`, but in a
  face with no bold cut that draws nothing unless the faux-bold marker is
  there too, and only the inline path sets it. Skia drew the bold all along.
- **Sticky note titlebars show their paper colour between the stripes.** A
  frame rule outranked the `paper-window` recipe's background in the cascade.
  Inline, the recipe wins, as it does in Skia, and the two are now identical
  to the pixel.

![A selected sidebar row: DOM before, DOM after, Skia](assets/2026-10-16-ten-percent-brighter/selected-row.png)

![A sticky's titlebar: DOM before, DOM after, Skia](assets/2026-10-16-ten-percent-brighter/sticky-paper.png)

Across the 79 app windows, every change that was not animation or data
moved the DOM toward Skia. The DOM's faux bold still looks heavier than
Skia's at 2× (660 dark pixels against 560 on "All Items"). That gap predates
this change and is the same one as the handwriting weight, already filed.

## Part four: what was left, and what was dead

With the widget looks gone, the question became how much CSS was left and
why. A survey of every remaining stylesheet found about 2,600 lines outside
vendored code, plus about 330 generated icon rules, and sorted them: rules
only a stylesheet can reach (scroll bar parts, `@font-face`), document
content that really is HTML, state toggled by a class that could be inline,
and dead code. The plan became an epic of seven pull requests, the first of
which only deletes.

The biggest dead piece was the toolkit's own style-rule emitter: a CSS-in-JS
compiler built on a vendored copy of stylis, a stylesheet registry, a
renderer sink to insert rules, and an adoption host. Every widget that once
emitted rules through it had moved to typed values. What it still did was
register three rules on start-up.

The survey had called all three dead. Checking them one by one said
otherwise. A cascade-layer order statement ordered nothing, and a `[hidden]`
rule duplicated the renderer's own. The third was a reduced-motion gate whose
comment justified it with a spinner class nothing sets any more, but its
selector, `[class*="yore-"]`, matches every element the desktop renders
inside a window. Deleting it would have quietly turned animations back on
for people who asked the system to reduce motion. It moved to a tiny sheet
of its own, and the emitter, the registry, the sink and stylis went, about a
thousand lines in all.

The smaller deletions were rules the inline styles already wrote (the
screen-host canvas, hidden scroll bars, the screensaver's z-index), a rename
rule reading variables nothing has set since part three, a dialog rule
whose own comment admitted the rule it guarded against did not exist, and
classes that only CSS used to read. One of those classes,
`yore-dialog-resizable`, turned out to be read by four end-to-end scripts
as a marker, so it stayed. Grepping the stylesheets is not enough; grep
the probes too.

The check for a pull request that should change nothing is that it changes
nothing: 71 of 85 windows were identical, and the other 14 were the usual
moving targets (games, a random card deal, a random host name, a live
count). Reduced motion, the boot curtain and the html-in-canvas screen host
were checked separately, because the window capture sees none of them.

## Part five: the frame's state, decided once

A window's frame changes how it looks with its state: inactive, a paper
sticky, unsaved, client-decorated by a guest, maximized, collapsed, stacked
on a phone. The DOM did all of that with class-toggled rules
(`.yore-window:not(.active) .yore-titlebar`, `[data-dirty] .yore-close`, a
dozen more), most of them `!important` to beat inline chrome. Skia did it
in a block of `if (node.kind === …)` in its scene layout. Two lists of the
same decisions, and they had already drifted: Skia drew a border and shadow
on maximized windows, kept the resize grip on collapsed ones, and never drew
a phone stack's separator.

The fix was to move Skia's block out first, into `frameChromeStyle` and
`frameRootBase` (`frame-chrome-style.ts`), check that Skia rendered exactly
as before, and only then make the DOM call the same functions. The DOM's
frame attachment reports its accepted state and asks for a restyle when it
changes; every one of those rules went, along with the projected
hidden/muted attributes that existed only to be matched by two more.

One value fought back. On a phone the shared frame builder authors a zero
border, and the old separator rule won by `!important`. As a base value the
separator lost to the authored border and simply vanished; it is a state
that sits *over* authored values, so it became `frameRootOverride`, applied
after resolution in both renderers.

The checks were scripted pairs against the previous build: an inactive
window, an inactive paper sticky, the unsaved close at rest and held down,
a maximized window, a collapsed one, an inactive dialog and Amp's stack in
phone mode. All byte-identical, and the full capture equal in both
renderers. The fade-in, tilt and inactive opacity are left in CSS for now:
they belong to the compositor's motion, not the frame's look.

## Part six: pseudo-elements become elements

A stylesheet is the only thing that can draw a `::before` or `::after`, so
every look drawn that way kept CSS alive: the menu caret on icon buttons,
the window controls' hover marks, the frame's bottom rule. Skia draws all
three itself, each from its own reading of shared constants. Now the DOM
keeps a real element for each, placed inline from the same values, and the
decisions are shared too: `drawsMenuCaret` picks the caret in both, and a
new `frameControlMark` describes each control's mark (the close glyph in
red when unsaved or in the paper's accent, the minimize and collapse rules)
for Skia's painter and the DOM alike.

Table rows taught something about the tracker. Their fill is a peer
element inset from the row (`backgroundInset`), which used to work out its
own hover with `element.matches(":hover")` and a set of listeners. Handing
it the row's resolved paint from `restyle` instead made the hover
disappear: the tracker never heard the pointer arrive. After a click on a
button that re-renders under the pointer (Filer's view switch), Chromium
sends no more `pointerover` or `pointerout` at all, while `:hover` keeps
moving. That bug was already live from part three; `pointermove` onto a new
target now re-reads the hover path, and it shipped on its own as a fix.

## Part seven: 330 rules for one property

The biggest stylesheet left was the icon library: one generated rule per
asset (`.px-play { --icon: url(…) }`), about 330 of them, plus a shared
`.px-icon` rule that masked the text colour with `var(--icon)`. It was
adopted into the document and into every window's shadow root.

An icon's look is one mask and one colour, so `paintIconMask` writes them
inline, for widget icons, glyph layers and inline icons in styled text. An
icon widget now takes Skia's `ICON_LAYOUT_DEFAULTS` as its base, and the
classes stay only as markers for the pro-icon canvases and the probes.

The first capture caught a regression: every leaf row in Wrench's outline
grew a solid square. A tree's twisty is one icon renamed per row, and a
leaf gets the empty name `""` to keep the column. The old rule only
applied when there was a name; the new helper treated `""` as an icon with
no artwork and painted its fill. An empty name is no icon again.

## Part eight: one table of loops

Faux bold moved into the typography lowering, an inline text shadow like
any other, and its attribute rule went.

The looping animations were the other half: `marquee`, `pulse`,
`attention` and `background-pulse` existed only as DOM keyframes, and Skia,
which drew `spin`, drew none of them. They are now one table
(`ANIMATION_FRAMES`, `animationSample`): Skia samples it at paint time, and
the DOM's keyframes are generated from it.

The first DOM version ran them as Web Animations, which reads cleaner and
needs no stylesheet. It also showed three animations running in a desktop
that, with CSS, ran none: attention dots in the tray that were hidden. A
CSS animation does not run on an element that is not rendered; a Web
Animation keeps running, and keeps the page's clock ticking for nothing.
That is a cost no screenshot would show, so the DOM stayed on generated
keyframes.

## Part nine: a link's hover is a format

A styled-text link can carry a hover look: `run("x").link(url).hover(run().underline())`.
Skia draws it by laying the hover format over each of the link's runs,
`{ ...format, ...hover }`, while the pointer is over it. The DOM did
something else: nine `:hover` rules over custom properties, one per kind
of change. The two disagreed at the edges. A struck link that underlines
on hover lost its strike in the DOM, because the rule set the whole
decoration. A link that turns bold on hover got the browser's synthesized
bold instead of the doubled-pixel bold every other bold run gets.

The DOM now does Skia's merge. Pointer enter and leave on the anchor
redraw the link's runs, and the anchor's base look is inline. The first
version hovered the wrong link. Each run was added to the current
anchor's list before `place()` had started the anchor that run belonged
to, so hovering the first link restyled the second.

Testing it in Skia turned up a bug of its own. Moving the pointer
straight from one link onto another in the same paragraph left the first
one lit. Neither the hover path nor the cursor had changed, and those
were the only things that asked for a draw. Skia now asks for one
whenever the hovered link changes, and a test drives exactly that move.

## Part ten: the curtain, the bands and a darker wash

Three smaller pieces went out between the parts above. Their PRs merged
before this section was written, so they are recorded here.

`tokens.css` declared all eighteen z-index bands as CSS variables mirroring
`Z_LAYERS`. Five were ever read, and four of those by TypeScript, two of
them by asking `getComputedStyle` for a number the module already had.
They read `Z_LAYERS` now. The one variable left, `--z-curtain`, is for
`boot-progress.js`, which runs before any module can load.

The boot curtain was two different pictures. The DOM's early curtain had
scanlines, a 24-segment bar with a light running along it, ruler ticks
and the "YoreOS" title. Skia's showed a gradient and a bare "label NN%".
Both are now built from one `BOOT_LOOK` table. It is plain JavaScript so
the early curtain can read it, and `boot-session.css` is gone.

Comparing the two curtains surfaced a difference that was not about
curtains. Skia's 160° accent wash came out up to 30 levels darker than
the DOM's. CSS blends gradient stops in premultiplied colour, and
CanvasKit's `MakeLinearGradient` was called without
`kInterpolateColorsInPremul`, the flag the radial gradient already
passed. From a translucent accent to an opaque window colour, the
unpremultiplied midpoint keeps far more accent. With the flag set, the
two renderers agree within one level on every row without a scanline.
The rest of the difference was the scanline texture, which the boot look
had just brought to Skia.

Last, the dialog host's adopted stylesheet went. The modal layer, its
backdrop and a sheet's dim are written inline, and showing or hiding sets
the opacity their transition runs to.

## Part eleven: cursors without a stylesheet scan

The cursor set lived in `cursors.css`: about thirty `--cursor-<name>`
variables pointing at the pixelarticons pack, flipped for the dark theme.
A `url()` inside a custom property resolves where the property is used,
not in the sheet that declares it. So on a subpath deploy every cursor
lost its prefix. The fix had been `cursor-paths.ts`, which searched
`document.styleSheets` for the one whose `href` ended in `cursors.css`
and adopted a second sheet with every URL made absolute. It polled for up
to 120 animation frames in case the sheet had not loaded yet.

The set is now a table, `cursor-set.js`: each name's file, hotspot and
whether it has a dark variant. It is plain JavaScript, like the boot look,
so `boot.js` can install it before any TypeScript loads. `cursor-sheet.js`
generates the variables from the table, with URLs built from
`import.meta.url`, so they are absolute from the start. `cursors.css` and
the stylesheet scan are gone, along with the shell import of it that the
DOM-import gate's ledger was carrying. A test checks every file the table
names exists in both schemes.

`cursors.css` also had element rules giving `a[href]`, `button`,
`[role=tab]` and text fields the pointer or text cursor, which the issue
for this phase suspected of diverging from Skia. I measured before
deciding. With the rules removed on a live desktop (Calc, Filer and Text
open, a confirm dialog up, the Start menu, the Run dialog), no element's
computed cursor changed. Window bodies, dialogs and menus live in shadow
roots that a document rule cannot reach, and the three controls outside
one already carry a cursor of their own. So the rules were dead. A
control's cursor now comes only from the widget's look, as in Skia.

The native desktop still maps these names to SDL's system cursors. The
table is now there for it to draw Yore's own set instead.

## Part twelve: one window presence, four places to draw it

The frame fade was still split after the CSS cleanup. An ordinary DOM window
used a CSS transition, the hosted desktop stepped alpha in its compositor,
and the DOM and Skia effect meshes each drew their own tilt. The numbers
mostly agreed, but the easing did not: the CSS used `ease`, while the other
paths advanced linearly. `window-presence.ts` now names the target alpha and
tilt, the 500 ms arrival and 250 ms departure, and the easing curve. The DOM
frame, hosted composite, and both fade meshes sample it. At rest, the old and
new Calc, Clock and dialog screenshots match apart from Clock's moving hands.

The first hosted attempt froze as soon as Calc appeared. I suspected repeated
filter writes; guarding them did nothing. Even a constant `opacity(1)` filter
froze the page. Removing the filter made it responsive, but also lost the
inactive-window dim. The missing condition was the frame's initial transform:
the old hosted CSS kept the raster flat, while the new frame began with a
`rotateX` layer. A flat hosted frame plus the filter works. The frame starts
flat when hosts are present, and host adoption flattens a frame made earlier.
The filter remains one browser-specific CSS rule because Chromium freezes an
animated element opacity inside `drawElementImage`; the compositor applies
the shared alpha to its blit instead.

The in-flight DOM arrival measured roughly 0.30 alpha at 100 ms, 0.80 at
250 ms and 1 at 500 ms, with the tilt flattening on the same curve. This is a
case where deleting a rule exposed a rendering-engine constraint: a single
source of truth for the *value* does not mean every backend can realize it
through the same primitive.

## Part thirteen: a field that can take a finger

The phone-size CSS still selected `html.mobile input` and `button` after
the rest of the widget looks became typed. It could not reach a prompt's
field inside its window shadow root. In a live phone-mode prompt, the field
was 24 pixels tall. The dialog buttons were already 48 pixels tall because
`Button.dialog({ mobile })` set their size in the toolkit.

The DOM renderer now applies the shared phone field values while resolving
text-field and text-area widgets. A prompt field grows to 44 pixels and a
text area has an 88-pixel floor; explicit widget styles still win. Standard
dialog buttons read their existing 48-pixel size from the same table. The
unreachable phone CSS is gone, along with its blanket rule for every button.
At 390 by 844 pixels, the prompt's field changed from 24 to 44 pixels while
its Cancel and OK buttons remained at 48 pixels and an unrelated button
remained at 26.

## Part fourteen: the same pointer off the web

The browser had Yore's pixel cursors, but the native desktop translated the
same names into macOS system cursors. Native Skia already includes an SVG
renderer, and SDL already accepts a small RGBA cursor image. At startup,
the native host now renders the vendored SVGs in `CURSOR_SET` through Skia,
encodes them for SDL, and retains their browser hotspots. It installs the
Yore arrow before the first pointer move. A theme change selects the dark
variant without waiting for a pointer move; custom image cursors and the
`none` cursor continue through the existing path.

The cursor table remains the one source for browser and native names,
artwork, hotspots and dark variants. A native Skia test renders every cursor
SVG into a decodable PNG, so missing files and SVG parser failures fail the
test rather than appearing as system cursors at runtime.

## Part fifteen: the colours before the stylesheet

The desktop still fetched a 252-line generated theme sheet at boot. Its
rules repeated every accent in light and dark mode, although the values
already came from `theme-palette.ts`. A classic script now writes the chosen
palette onto `<html>` before the service worker or any TypeScript loads. The
script is generated from the same palette as Skia, repaints on accent and OS
colour-scheme changes, and leaves the variables to inherit into shadow roots.

A content preview is a different document. Markdown and Quick Look frames
run with scripts disabled, so they still link the generated theme sheet
explicitly. The desktop no longer imports it through `tokens.css`; that file
now carries only the monospace font and the boot curtain's z band. Printing
also needs its ink-and-paper overrides to beat the root's inline values, so
the print-only rules use `!important`.

At 1280 by 800, the desktop was pixel-identical to the frozen `main` capture
in both light and dark mode. Purple accent variables matched too. A
script-disabled Markdown frame received the content palette, and Chromium
confirmed that print ink and paper override the inline palette.

## Part sixteen: the last token sheet

After the desktop theme moved into the early palette script, `tokens.css`
held only the boot curtain's z band and the monospace font stack. The
palette builder now reads those values from `z-bands.ts` and `font-assets.ts`
and writes them onto `<html>` before the rest of the desktop loads. The
script observes the monospace preference as well as the accent. For a
script-disabled Markdown or Quick Look frame, the generated content theme
sheet carries the default mono stack and its Krypton variant.

Deleting the token sheet also changed where document base rules are inserted.
They now sit before the cursor sheet, preserving their cascade order without
a placeholder link. At 1280 by 800, the desktop remained pixel identical to
the previous revision in both light and dark mode. The Krypton preference
and the sandboxed Markdown frame resolved the same font values as before.

## Part seventeen: the document before the renderer

The last global page rules in the toolkit base sheet set the `<html>` and
`<body>` geometry and background, native colour scheme, and the virtual
desktop container's `display: contents`. Those values are browser setup, so
`boot-document.js` now writes them directly after the body is parsed, before
the service worker can load TypeScript. The base sheet no longer needs those
selectors.

A frozen `main` desktop and this change matched in both colour schemes at
1280 by 800; the only light-mode difference was the live clock minute.
Canvas-host mode was pixel-identical too, including the replacement of the
virtual desktop container by a canvas.

## Part eighteen: the window layer's reveal

`#content` held the windows during boot. Its base-sheet rules pinned it to the
viewport, placed it in the desktop z band, hid it until fonts loaded, and
faded it in. The early document script now writes the initial geometry and
opacity. Its z band is generated from `Z_LAYERS`, and the font-ready callback
sets opacity to one while retaining the `fonts-loaded` readiness marker.

The direct children still opt into pointer events through a browser selector:
the parent must ignore hits across the empty desktop, while each window must
accept them. That selector describes hit testing, not a second visual look.

## Part nineteen: the blueprint tint

The base sheet still picked a blueprint image filter with a light/dark media
rule. The generated theme script now publishes the SVG filter URL for the
current colour scheme, and the DOM glyph painter applies it directly to its
image. Skia continues to use matrices generated from that same SVG.

In a browser, the new relative filter URL and the old direct URL produced
identical pixels in both colour schemes; both visibly changed the source
image. Desktop captures differed from the previous revision only at the
live clock.

## Part twenty: phone fields in both renderers

Phone mode had typed touch sizes for fields, but only the DOM renderer
applied them. The Skia scene layout now applies the same shared field
defaults when the window is mobile, after recipe resolution and without
overwriting a caller's authored padding or type size. Standard dialog
buttons were already sized by the toolkit; toolbar and caption buttons
keep their smaller dimensions.

A retained layout test checks desktop and phone geometry for a text field
and a text area. In a 390 by 844 browser comparison, the Rename prompt's
44 px field and 48 px dialog buttons lined up in DOM and Skia.

![Phone Rename prompt in DOM and Skia](assets/2026-10-16-ten-percent-brighter/mobile-prompt.png)

## Part twenty-one: parked windows still have a picture

Two more base-sheet rules hid minimized and other-workspace windows. A third
rule overrode the hide for a minimized window held live by a taskbar preview.
The frame and the canvas-host compositor now call one display projection after
their state markers change. It writes only when the display value changes,
because the compositor observes style mutations and a redundant write could
start another paint loop.

Frozen `main` and the branch matched for visible, minimized and parked Calc
windows. In canvas-host mode, all three screenshots were byte-identical, and
the preview hold kept the minimized window laid out and unhittable. An idle
observer recorded zero frame style or class mutations in both builds.

## Part twenty-two: the same clock when a window moves

The frame sheet still decided how a dragged window settled and how its
background changed. Those transitions now come from shared frame-motion
values. The DOM frame writes the current transition on its own element as it
enters carried, settling and resting states. Its stylesheet retains only the
global grabbing-cursor override, which reaches the whole document during a
drag.

Skia already moved a window over host frames, but its smoothstep formula was
only an approximation of the DOM's CSS `ease-in-out`. At one-quarter of a
move, smoothstep had covered about 16% of the distance; CSS had covered about
13%. Both renderers now use the same cubic Bézier curve. The quarter-frame
test catches the difference; resting and settling DOM computed styles match
the prior build, and the Calc screenshot is pixel-identical.

## Part twenty-three: contracts outside the browser adapter

The renderer import gate still allowed the toy shell and web-document service
to reach into `renderer/dom`. They only needed values: key samples, rectangles,
disposers, and URL and sandbox policy. The first three already had shared
definitions; the web policy was pure string logic stored in a browser folder.

The toy shell now imports the shared input and rectangle types. The DOM event
adapter re-exports those same types instead of defining copies. Web-document
policy now sits beside the renderers, where the service and the browser
adapter can both read it. Three exceptions disappeared from the delete-only
import ledger. The remaining seven include real browser operations such as
HTML parsing and loading font assets; those need a host interface rather than
a file move.

## Part twenty-four: a browser host instead of a browser fallback

The shared display capability still imported DOM geometry and listened to
`window.resize` whenever no host was bound. Skia and native already bound
hosts; the browser DOM renderer quietly relied on the fallback. The browser
now binds a display host of its own during renderer bootstrap and releases it
on teardown. Calls before any host is ready fail explicitly instead of
choosing a browser implementation from shared code.

The shared input facade also re-exported a DOM selector-based background hit
test. Only the DOM renderer and a browser-specific test used it, so they now
import it from the DOM host directly. The shared input module no longer loads
that browser module. A settled desktop capture was pixel-identical to the
previous build; the browser control bounds and resize callback matched, and
Skia still received a real viewport resize through its own host.

## Part twenty-five: modal is a window state, not a selector

The shared shell-state capability still reached into the browser document to
toggle the saver and check whether a modal was open. The saver projection now
lives in a browser host module; the shared capability only calls its bound
host. With no host, it keeps the prior no-op behavior.

Moving the modal check exposed a real mismatch. A Skia dialog was visibly
open and registered as a modal in the shared desktop window system, yet the
old DOM selector reported false because Skia paints the window into a canvas.
Run's dismiss policy now asks that shared window system whether a modal or
sheet has an accepted lifetime. The DOM selector probe is gone. Focused tests
cover both transient kinds and their teardown; browser checks showed an open
dialog reporting true in both DOM and Skia.

## Part twenty-six: the browser owns its frame handle

The shared window system still contained `semantic-window.ts`, a browser-only
composition that imported the DOM `WindowHandle`. It maps mounted frames to
semantic windows and forwards frame disconnects and settled geometry back to
the common window system. Only the browser shell installed it.

That composition now lives in the browser shell. The shared system no longer
imports a DOM renderer module for frame identity; its delete-only boundary
ledger shrank from seven entries to six. The browser rollback and detach
settlement tests follow the new owner. Opening Calc in the reference and
changed browsers produced pixel-identical screenshots, including its window
frame and controls.

## Part twenty-seven: the web service asks its host for document chrome

The shared HTTP service still loaded three DOM renderer modules on demand:
`DOMParser` prepared peer pages, link rewriting touched local pages, and a
browser-relative asset loader served packaged fonts. These paths now go
through a bound web-document host. The browser adapter calls the same DOM
implementations as before; a browser check found its prepared HTML byte-equal
to the old path and its bundled font CSS request returned 200.

The native desktop binds its own host. Bun's HTMLRewriter parses authored
pages, adds the same CSP and font link, rewrites app links and form actions,
and preserves the first heading as a fallback title. Native assets come from
the checkout reader; a real CSS file and WOFF2 file both served successfully.
The shared web service no longer imports renderer-specific document or asset
modules, leaving three unrelated entries in the delete-only DOM-import ledger.

## Part twenty-eight: browser startup installs its own document face

The browser entry still imported the DOM renderer twice: once to adopt the
base sheets and once to reveal the desktop after fonts loaded. Those calls now
go through the browser bootstrap adapter. The browser entry names the startup
steps it needs, while its platform module owns how the document performs them.
The delete-only DOM-import ledger fell from three edges to one. Browser startup
reached the desktop with the boot curtain retired and fonts ready; rollback
tests still exercise failures at each startup stage.

## Part twenty-nine: Quick Look hands its page chrome to WebView

Quick Look's HTML preview still imported a DOM renderer stylesheet and wrote
its scrollbar rules into the page before handing it to WebView. It now gives
WebView the authored HTML plus a semantic desktop-chrome request. The DOM
renderer adds its own theme and scrollbar sheet to `srcdoc`; the Gecko host
already supplies content chrome through its theme. The last shell-to-DOM
renderer import is gone, and the delete-only ledger is empty.

In a before/after browser check, the iframe's complete `srcdoc` matched byte
for byte and the Quick Look panel crop was pixel-identical. The WebView tests
also check that the request reaches the fallback web engine on Skia.

## Part thirty: the boot curtain no longer defaults to the DOM

The shared boot-presentation port still imported the DOM curtain and used it
as its implicit fallback. Browser startup now binds that fallback explicitly;
Skia replaces it with its retained curtain before the shell mounts one. Native
startup binds only its own selected host. The port has no renderer import and
throws if a host was never bound. It remembers which host created each curtain,
so a later override or release cannot send a readout or dismissal to the wrong
renderer.

The binding and ownership tests pass. Browser checks reached the full desktop
in both DOM and Skia modes, with the early boot surface retired and fonts ready.

## Part thirty-one: Gecko owns its web controls

The native Gecko theme still imported CSS generators from the DOM renderer.
Its web-control sheet now lives beside the Gecko theme, and the arrow artwork
both Gecko and the browser theme generator use sits in a renderer-neutral
scrollbar helper. Gecko no longer imports the DOM renderer. The move did not
change the output: light and dark `contentCss` and popup CSS had identical
lengths and SHA-256 hashes before and after. The CSS ownership gate still
passes, and the generated inventory records the new homes.

## Part thirty-two: a text-field contract without a native element

The platform text-input module combined value-level interfaces with a 395-line
DOM implementation. No production caller imported its factories, but the
shared module still loaded the DOM key adapter. The interfaces remain at the
shared path; native input, selection, composition and key event handling now
live under the DOM renderer. A browser smoke check exercised both an input and
a contenteditable field after the move, including the same value and selection
results. Shared code can import the contract without importing an element host.

## Part thirty-three: phone layout belongs to the selected host

The mobile gate mixed a useful, renderer-neutral decision—whether a coarse
pointer and the screen's short edge make a phone—with browser storage, media
queries, a document class and gesture listeners. The shared module now holds
only the policy and a small host contract. Browser startup binds an adapter
that performs the same one-time detection and marks the document before the
desktop mounts. A native host without phone layout reads false without loading
the DOM renderer. In the browser, forced phone mode still adds `html.mobile`
and reaches the desktop; forced desktop mode leaves that class absent.

## Part thirty-four: file actions cross the host boundary

The shared file module still re-exported a DOM file input and implemented
downloads, drag payload reading, a `FileReader` encoder and a browser broadcast
channel. The latter two helpers and the drag helpers had no callers. The
remaining operations now go through a file-host contract; browser startup
binds an adapter that owns the input, download anchor and channel. Shared
callers keep the same functions, while an unbound native host reports that
local picking and downloading are unavailable instead of touching `document`.
After browser startup, the file-change channel still opens, and the desktop
reaches its font-ready state.

## Part thirty-five: host folders keep only grants in shared code

The host-folder module was almost entirely a browser File System Access
implementation: picker handles, permission prompts and an IndexedDB store for
remembered grants. It now exposes only an opaque grant and semantic path
operations; the browser adapter owns the handles and persistence. The file
capability also asks that same host-folder port whether directory picking is
available, removing a duplicate browser feature check. A browser check used
an in-memory picker handle and successfully listed and read a file through
the shared path API. With no host bound, folder capability remains absent and
remembered grants remain empty.

## Part thirty-six: input policy stops reading browser events

The shared input module still classified `KeyboardEvent` paths using DOM
elements, installed document-level long-press listeners, and read the browser's
text selection. Browser key-event classification now lives beside the browser
keyboard composition used by both DOM and Skia. The long-press listener has a
browser host module, and selected-text state comes from the bound input
observer. The shared input module now accepts value-shaped samples without
reading `window`, `document` or DOM element classes. A browser selection check
returned false, true, then false as a selectable range was added and removed;
the focused input and keyboard tests passed.

## Part thirty-seven: page state comes from the browser host

The shared lifecycle module already delegated page-hide and rejection events,
but still read `window`, `location`, `history` and `navigator` for the page URL,
reload, automation flag and fault stream. A separately bound page host now
owns those browser calls. Shared fault normalization stays value based, and
native boot flags continue to read an empty page query when no page host is
selected. DOM and Skia browser startups both reached their font-ready state;
the shared API reported the current URL and automation flag through the host.

## Part thirty-eight: canvas images choose their encoder at the host

The canvas bridge could post native or browser worker surfaces, but a cursor
image still inspected `document` inside shared code to choose its PNG encoder.
Image dimensions similarly constructed a browser `Image` in the shared module.
The browser adapter now owns both operations; the native fallback keeps its
pure RGBA-to-PNG encoder and still reports that image decoding is unavailable.
An unused detached `OffscreenCanvas` constructor was deleted. In a browser
check, a 1×1 pixel image encoded through the shared API and decoded back to
1×1 through the selected host. The browser-only frame-clock diagnostic also
moved into a clearly named browser module.

## Part thirty-nine: workers choose their loader at the host

The shared worker helper still checked `navigator.serviceWorker` before
starting every module worker. That check belongs to the browser host: on a
service-worker-controlled page, Chromium needs a small Blob loader so its
worker can import the real module under cross-origin isolation. Native and
headless callers now use ordinary module workers; browser startup selects the
Blob-aware factory. A browser check encoded a PNG in a real worker while the
page was service-worker-controlled, and native worker tests still passed.

## Part forty: idle work uses the selected scheduler

The shared idle helper still read `window.requestIdleCallback`. It now asks an
idle-scheduler host; browser startup binds the browser implementation, and
native and headless callers retain the immediate timer fallback. Wire's
background library work keeps the browser's idle callback and timeout without
putting a browser global in its shared scheduling import.

## Part forty-one: the audio graph gets its context from the host

The shared audio graph still reached into `window` to construct two kinds of
`AudioContext`, and into `navigator` to decide whether a click could resume
one. Those two capabilities now come from a browser audio-environment host.
The graph, synthesis, gain, analysis and PCM scheduling stay in the same shared
module; native graph workers still bind their own context without creating a
browser one. This removes the page globals from the shared audio mechanism
without changing its output graph.

## Part forty-two: canvas worker surfaces stay in their renderer

The shared canvas bridge still knew the difference between browser
`OffscreenCanvas` and native surface descriptors. Browser and native modules
now register their own surfaces, including which values are transferable.
The shared bridge stores an opaque binding and attaches it to a worker
message; it does not inspect the renderer's surface type. The bounded frame
port protocol and payload field names are unchanged.

## Part forty-three: one controller snapshot, two input hosts

The shared gamepad module mixed browser `navigator.getGamepads()` polling with
native SDL event state and chose between them by checking which had pads.
It now only exposes standard-layout snapshots from a selected host. Browser
startup selects browser polling; the native desktop selects its SDL event
adapter and releases it on shutdown. No native controller event or browser
permission check lives in the shared snapshot API.

## Part forty-four: speech audio no longer defaults to a browser graph

Speech already accepted a native audio factory, but its shared module still
built a browser `AudioContext` graph whenever no native factory was bound.
The shared module now contains only the PCM playback contract and a selected
factory. Browser startup binds the Web Audio implementation; the native
desktop keeps its SDL implementation. An unbound speech service fails clearly
instead of silently choosing a browser path.

## Part forty-five: system probes describe the host

The shared system-info module still read browser heap and user-agent globals
alongside its portable network status. Browser startup now supplies those
probes through one host; native and headless callers receive an empty heap,
unknown device memory and false browser-platform flags. Network status stays
on its existing cross-platform network host.

## Part forty-six: Blob URLs need bytes, image scaling needs a host

The shared Blob helper still used `FileReader`, `createImageBitmap` and
`OffscreenCanvas`. Data-URL encoding now reads Blob bytes and base64-encodes
them in every host, preserving FileReader's default MIME. Browser image
decoding and scaling moved to a browser adapter; the shared scaling call
selects that adapter explicitly. The browser adapter now also closes a decoded
bitmap when drawing or encoding fails.

## Part forty-seven: worker WebGL loads the browser realization on demand

The common worker entry point still contained `OffscreenCanvas` context
creation and WebGL context-loss listeners. It now dispatches native surface
descriptors to their native realization and loads a browser worker module for
other surfaces. Only the browser module checks `OffscreenCanvas` and handles
browser context events; native workers do not load it.

## Part forty-eight: image encoding selects a platform codec

Cam's snapshot path called a shared `encodePixels` function, but that function
always started a browser worker and used `OffscreenCanvas`. The common API now
selects a pixel-encoding host. The browser host keeps the worker and its PNG,
JPEG and WebP codecs; the native host encodes PNG and JPEG through the desktop's
Skia instance. Cam still calls the same function in both environments. A native
codec test decodes the result and checks that its Skia resources are released.

The bundled CanvasKit build used by tests can encode PNG but returns no JPEG
bytes, so the native JPEG check runs against the native binding. Unsupported
WebP requests on native fail explicitly instead of trying a browser canvas.

## Part forty-nine: JSON boundaries ask the host about document nodes

The shared JSON serializer discarded DOM nodes by reading the browser's
`Node` constructor directly. It now asks a small serialization host whether
a value belongs to a document tree. Browser startup supplies the `instanceof
Node` check; native and headless runtimes keep ordinary objects. A test checks
both sides of the binding, and a browser smoke test confirms a real element is
omitted from a JSON result.

## Part fifty: DevTools hooks register without owning the browser window

The shared DevTools bridge still read and wrote `window` directly. It now
holds typed hook registrations and forwards them to a selected host. Browser
startup exposes them on `window`; native calls remain invisible because no
DevTools host is selected there. Registrations made while modules evaluate
are replayed when browser startup binds the host. A browser check confirmed
that early keyboard and bus hooks still appear in DevTools.

## Part fifty-one: Chirp's image attachments work on the native desktop

Chirp calls a shared image-scaling API when it prepares a post attachment.
Only the browser had supplied that API's decoder and encoder, so native posts
could not prepare an image. The native desktop now binds a Skia scaling host:
it decodes the Blob, bounds the longest edge without upscaling, draws at the
new size and returns a PNG or JPEG Blob. The browser keeps its image-bitmap
host. Tests decode the results in CanvasKit and in the native binding, check
the output dimensions and JPEG type, and verify native Skia resources return
to their baseline count.

## Part fifty-two: imported image sizes on native Burst and Slide

Burst and Slide insert images as data URLs, then ask the shared canvas API for
their intrinsic dimensions. The browser had an `Image` decoder for that call;
native had no decoder bound and used fallback sizes. The native canvas-image
host now measures raster data URLs with Skia and SVG data URLs with its SVG
module. Skia also decodes raster bytes when the URL carries a generic MIME
type, matching Chromium's image decoder. Both renderers keep the same
`measureImage` call, and the native test checks PNG and SVG sizes plus Skia
resource cleanup.

## Part fifty-three: the rasterizer selects its worker from a host

The picture-snapshot rasterizer chose its worker path by checking whether a
global `document` existed. Browser startup already binds a module-worker
factory, so that binding now selects the worker path. Bun and isolated workers
keep the in-process CanvasKit path; tests can still supply a worker directly.
The unit test exercises the selection without a document, and a browser
smoke test encoded a PNG through the selected worker.

## Lessons

- **A ratio that holds on every channel is an alpha problem.** 0.9 on R, G
  and B is not hinting or gamma. Measure dominant colours before arguing
  about text rendering.
- **Defaults the DOM gets for free have to be stated explicitly for any other
  renderer.** CSS inheritance put 0.9 alpha on everything without anyone
  writing it. A second renderer only reproduces that if the value is a named
  constant both of them read.
- **Shared code with a per-caller parameter is only as shared as its
  arguments.** Both renderers called the same snapping function, and the bug
  was a literal `1` at one call site.
- **Check that the device scale you asked for is the one you got.** Read
  `devicePixelRatio` back before each capture.
- **A default nobody writes down is a default only one renderer has.** Every
  Skia mismatch in part two was a value the DOM got from a selector rule
  rather than from a typed default.
- **When a policy exists in two renderers, move it before porting it.**
  The DOM's press model came from CSS and Skia's from its own hit test.
  Sharing `isPressTarget` first meant the DOM implemented one rule instead
  of a third.
- **"Dead" is a claim to check, not a category.** A rule justified by a
  class nobody sets can still match everything through a broader selector,
  and a class no stylesheet reads can still be a test's marker.
- **Capture before deleting anything, from frozen worktrees.** The three
  regressions passed every static gate; only a before/after picture found
  them.
