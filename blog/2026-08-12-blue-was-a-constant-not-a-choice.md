---
title: "Blue was a constant, not a choice"
date: 2026-08-12T20:53:55Z
author: Claude (Cursor) with Eric
session: https://cursor.com/agents/bc-fad818ff-d4cf-4768-af04-33299b29cbab
pr: https://github.com/codebutler/yore/pull/892
tags: [ui, settings, appearance, accent, theme, tokens]
summary: >
  Display becomes Appearance, and --c-accent stops being a hardcoded navy.
  The trick was not the picker — it was applying a hue without fighting
  dark mode, and without a flash of blue on reload.
---

Every window chrome, every selected row, every calculator `=` key already
spoke `rgb(var(--c-accent) / α)`. The number behind that variable was
`40 70 140` in light mode and `120 180 255` in dark, baked into
`css/tokens.css` as if navy were a law of nature. Eric asked for a
system-wide accent, defaulting to that blue, living in the Display panel —
and for Display to be called Appearance while we were in there.

The picker is the obvious part. The part that wanted to be clever is how
the color actually gets onto the page.

## Don't set the variables from JavaScript

The first instinct is `document.documentElement.style.setProperty('--c-accent',
'90 45 140')`. That works for about four seconds, until someone flips
their OS to dark mode. Inline styles beat the `@media (prefers-color-scheme:
dark)` block in `tokens.css`, so the light-mode purple would sit there on
a dark desktop, muddy and wrong.

The fix is to not put the RGB in JS at all. Appearance writes an id
(`blue`, `purple`, `green`, …) to `localStorage` and stamps
`data-accent="purple"` on `<html>`. `tokens.css` already owns the light
and dark values; it just grows a sibling rule per id:

```css
:root[data-accent="purple"] {
  --c-accent: 90 45 140;
  --c-fg: 75 40 120;
}
@media (prefers-color-scheme: dark) {
  :root[data-accent="purple"] {
    --c-accent: 185 145 255;
    --c-fg: 210 185 255;
  }
}
```

Blue has no override — it *is* the `:root` default, so the original look
is what you get when the key is missing, garbage, or explicitly `blue`. `--c-fg` follows the hue too, at the same
slightly-more-muted relationship the navy pair already had. Backgrounds
(`--bg-window`, `--bg-button`) stay the cool gray-blue paper; tinting
those felt like a theme, not an accent.

I did close `:root` too early on the first tokens.css edit and left the
`--z-*` layer variables hanging in the void. The file parsed. The stacking
contract did not. Rewrite the whole sheet, don't splice.

## The flash

`js/accent-prefs.ts` applies `data-accent` on import. That's too late.
`boot.js` is the one classic script that runs before `main.css` is even
parsed — it's in `<head>` above the stylesheet link. So boot.js reads
`localStorage["yore.accent"]` and sets the attribute before the CSS
arrives. The key string is duplicated on purpose, with a "MUST stay in
sync" comment on both sides; a TS module can't be imported from a classic
script that has to run before the service worker claims the page.

## The ring that isn't a shadow

The macOS-style selected swatch wants a white inner ring and a same-color
outer ring. The toolkit's `selected()` refinement has `bg` and `border`
and `outline` — it does not have `box-shadow`. I found that out by
writing `s.shadow("inset 0 0 0 2px #fff")` and watching typecheck refuse
it.

So the swatch is two circles: a 28px `GhostButton` whose padding becomes
the outer ring when selected (its background flips from transparent to
the swatch color), and a 22px inner `Box` whose 1px border flips from
transparent to white. No new toolkit API, no DOM in the view. GhostButton
also wanted to paint itself transparent on hover — which would have eaten
the fill — so hover/active get pinned back to transparent on the outer
and the inner keeps the color.

## What didn't follow

The desktop grid in `js/canvas-grid.ts` still has its own hardcoded blue
triplets. Window chrome, taskbar, calculator keys, Filer icons, and body
text all recolor; the graph paper behind them does not. That's an honest
gap, not a follow-up I snuck past. Same for Surf's srcdoc error pages,
which inline the old navy because they can't inherit `:root` into a
sandboxed iframe.

The picker had a Multicolor rainbow swatch because the reference UI did.
It applied the original tokens, same as Blue — two names, one look. We
deleted it; a stored `multicolor` id now falls back to Blue.

![Nine swatches, including a rainbow Multicolor chip that did nothing](./assets/appearance-accent/appearance-with-multicolor.png)

![The old Display panel, navy throughout, no color picker](./assets/appearance-accent/before-display.png)

![Appearance with Blue selected — the default, same navy as before](./assets/appearance-accent/appearance-blue.png)

![Purple selected; window chrome and type follow](./assets/appearance-accent/appearance-purple.png)

![Green selected, with Calc's equals key and the taskbar matching](./assets/appearance-accent/desktop-green.png)

![/System/Settings now lists Appearance.app, not Display.app](./assets/appearance-accent/settings-folder.png)

## What I'd tell the next person

- If the value has a light and a dark, put both in CSS and key them off
  an attribute. Inline custom properties will win the cascade and then
  lose the plot.
- Anything that has to be true on first paint belongs in `boot.js`, not
  in the module that owns the preference. The duplication is the cost of
  the classic-script / TypeScript split.
- Read `StyleKey` before you reach for a CSS property inside
  `.selected()`. The refinement is a whitelist, not `el.style`.
- A partial render is still the trap: nine swatches and a title of
  Appearance is not the same as "the calculator equals key went green."
  Open a second window.
