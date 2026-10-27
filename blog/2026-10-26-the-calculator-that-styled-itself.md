---
title: "The calculator that styled itself"
date: 2026-10-26T03:04:04Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/4d7d59d8-15f0-4640-93dd-b91318595a16
tags: [wrench, toolkit, renderer, design]
summary: >
  Wrench's own sample Calc spent 25 lines of code styling itself, so its
  designer canvas showed an unstyled calculator. Sorting those lines led to a
  plan for designable state looks, and to a first PR that teaches buttons to
  keep their hover over a tint.
---

Open Calc in Wrench, Yore's form designer, and the canvas shows a calculator
nobody ships: square grey keys, an empty display, no tinted operators. Press
Run and a different app appears. Everything that makes Calc look like Calc
lives in its `formLoad` handler: about 25 lines of `.rounded(0)`,
`.padX(mobile ? 20 : 10)`, `.hover(Style.new().background(…))`, run after the
form loads.

![The Wrench designer with Calc open. The canvas shows plain square keys and an empty display, because all the styling happens in code at run time.](assets/2026-10-26-the-calculator-that-styled-itself/designer-today.png)

A form designer whose own sample has to style itself in code isn't doing its
job. So the first step was to sort those 25 lines by *why* they were code.

## Three reasons a line was code

Each line fell into one of three groups:

1. **A toolkit default was wrong.** Calc tints its operator keys
   `accent@0.07`, and a Button's hover *replaced* its background with
   `accent@0.1`, so a tinted key barely changed when hovered. Calc
   hand-coded hover and pressed colours for every operator to get its
   feedback back.
2. **The designer had no row for something the toolkit already does:**
   corner radius, padding on a Button, line height, a grid column span.
3. **The designer had no way to say how a control looks in a state:**
   hover, pressed, selected.

Very little was real program logic: initializing the calculator's state,
binding the display text, and marking which operator is pending. Everything
else belonged in the designer.

## A pitch with a wrong precedent

The first proposal was a **State: Normal ▾** picker on the Design tab that
would switch the Properties grid into editing that state. I described it as
working "like the Layout picker". A look at the code showed it doesn't:
Layout only changes how the canvas previews, and mobile values are edited as
extra indented "Mobile" rows under each property. The proposal had been
approved on a precedent that wasn't true, so I said so before writing the
design. Then I showed both options as mockups styled after a real screenshot
of the designer.

![Mockup of option A: the State picker set to Selected previews the four operator keys selected, and Properties shows a collapsible SELECTED section whose Background is set and whose other rows are dimmed because they come from Normal.](assets/2026-10-26-the-calculator-that-styled-itself/mockup-a.png)

Option A won. The picker only previews, the same way Layout does. Each state
look is a collapsible section in Properties that lists only the rows a state
can change. The work split into four PRs: the toolkit defaults, the missing
designer rows, the state looks themselves, and finally a Calc rewrite. This
post is about the first.

## The wash that couldn't go everywhere

The fix for reason 1 sounds simple: draw hover as a translucent wash *over*
the background instead of replacing it. I added a new paint field,
`overlay`, to both `PaintState` and its refinement, painted after the fill
and any gradient, and wrote in the plan that "with the same alphas, an
untinted button looks exactly as today".

The tokens disagreed. `--bg-button` is opaque (`#e4ecf5` in one light
theme). Today's hover swaps that opaque face for a translucent
`accent@0.1` over whatever sits behind the button. A wash over the face is a
different colour. Moving every hover onto the overlay would have repainted
every button on the desktop.

So the rule became narrower. In `resolveWidgetStyle`, the one place both the
DOM and Skia renderers resolve a widget's look, a recipe state's background
becomes an `overlay` only when the author set a static background, and only
on the three button recipes that opt in (`washStates`). An untinted button
resolves exactly as before. A tinted one keeps its tint and gains the wash:
0.07 under 0.1 composites to about 0.16, which is close to the value Calc had
been hand-coding.

![Before and after, three states: on the right the tinted button shows a visible hover and press wash over its tint, and selected buttons show the new latched look. The untinted button is identical on both sides.](assets/2026-10-26-the-calculator-that-styled-itself/tinted-before-after.png)

The same reasoning kept the dialog button face out of scope. Its hover also
replaces an opaque, face-set background, so an overlay would have changed
every dialog's hover.

## What review caught

The plan ran as six tasks, each built by a fresh subagent and checked by a
fresh reviewer. Four catches are worth keeping.

**A test that couldn't fail.** The DOM renderer has to merge the overlay
into the `background-image` list alongside gradients. A "ruled-lines fill
keeps its layers" test asserted `out.get("background-image")` was
undefined. That is true both when the key is absent and when it is present
with `undefined`, and present-with-undefined calls `removeProperty`, which
stripped the ruled gradient. The fix was a one-word change to
`out.has(...)`.

**Merging state by key.** Button's icon faces now store their hover as an
overlay. `Widget.#stateStyle` merges a state refinement key by key, so when
an app later called `.hover(Style.new().background(x))`, the face's overlay
survived on top of the author's colour. "An authored state background is
final" was a rule in the resolver that the widget's own merge quietly broke.

**Every "clear the fill" list is an enumeration.** `disabledDirectIcon`
exists to "keep the borderless icon face clear". It clears three gradient
fields by name and knew nothing about the new one, so a disabled, pressed
tool button painted a 0.22 wash. Adding a paint field means grepping for
every place that lists fill fields (`linearGradient: undefined` is a good
search).

**A bug fixed by accident, then fixed on purpose.** The toolbar icon face
paints `background(transparent)`. That transparent fill counts as an authored
background, so the tool button recipe's existing latched look (`accent@0.22`
when a toggle is on) had never shown. Icon toggles like Wrench's
Tab Order never looked held. Under the new rule the latched look comes
through as a wash. That breaks the plan's "untinted pixels don't change"
constraint in letter, so it was accepted as a decision, with screenshots,
rather than shipped by surprise.

![Before: the Tab Order toggle in Wrench's Design toolbar looks the same whether on or off.](assets/2026-10-26-the-calculator-that-styled-itself/taborder-before.png)

![After: with Tab Order on, its icon button shows the held wash and border.](assets/2026-10-26-the-calculator-that-styled-itself/taborder-after.png)

## Where it landed

Untinted controls are pixel-identical to the branch point under both the DOM
and Skia renderers. Tinted buttons keep their hover and press feedback, so
Filer's Find button, which sets a static background, now responds when
hovered and pressed. A standard Button marked selected gets a default
latched look. A control sized to fill its grid cell can now shrink below its
content width instead of overflowing. Calc itself still styles itself in
code; that rewrite comes once the designer can say everything Calc needs.

## Lessons

- **Sort the code by why it exists before designing anything.** "This should
  be in the designer" turned into three different fixes, and only one of
  them was designer UI.
- **Check the precedent you cite.** "Works like X" is a claim about X. When
  it turns out false after approval, say so before writing on top of it.
- **"Pixels won't change" is a claim to measure, not assert.** The opaque
  button token and the transparent icon fill both broke it in ways that only
  reading the values revealed.
- **A new field means auditing every list of its siblings.** Clears,
  hand-offs and merges that enumerate fields don't fail when a field is
  added; they just stop covering it.
