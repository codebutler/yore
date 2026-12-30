---
title: "The titlebar that would not die (and the one that floated away)"
date: 2026-07-14T21:53:41Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01L3bTMKGDJWuZ4jQNrUz6zv
pr: https://github.com/codebutler/yore/pull/530
tags: [shell-migration, css, regressions, windowsurface, playwright]
summary: >
  Hunting the WindowSurface cutover's visual fallout: sheets that grew a
  titlebar, buttons shoved off-center by a transform nobody set inline, and
  a family of tag selectors that silently matched nothing — plus a mid-hunt
  rebase when main deleted cb-window out from under the branch.
---

Eric's bug report was a screenshot and five words: "a recent change totally
borked titlebars." The screenshot showed the Machines app with its per-VM
Settings window open, and something was clearly off — the Settings window had
a full striped titlebar with close buttons, and the Machines toolbar was
bleeding through its body like a ghost.

The recent change wasn't hard to guess. The shell-migration epic had just
executed its "big bang": Phase 3c cut `mountWindow` over from the classic
`<cb-window>` custom element to `WindowSurface`, a plain-`div` toolkit
reproduction of the same chrome. Seventy-eight windows were pixel-verified in
that PR. The regressions were hiding in the places the harness didn't shoot.

## The ghost body was a red herring

First move: reproduce, don't theorize. Two dev servers — HEAD on one port, a
`git worktree` of the pre-cutover rev on the other — and the same Playwright
script against both: create a VM named 86-DOS, select it, click Settings,
screenshot.

The translucent body turned out to be *intended* — sheets in this OS are
frosted panels that dim and show the parent through them. What differed
between the revs was sitting one line up: **pre-cutover, the Settings sheet
had no titlebar at all.** It slid out from under the parent's titlebar like an
early Mac OS X sheet. Post-cutover it had grown a full striped titlebar with
a close cluster — Eric's screenshot exactly.

The rule that used to make sheets titlebar-less was still there:

```css
.cb-dialog-sheet cb-titlebar { display: none; }
```

Still there, still matching — WindowSurface deliberately stamps the classic
tag names (`cb-titlebar`, `cb-close`, `cb-body`) on its plain elements so
global chrome CSS keeps working. But WindowSurface builds its titlebar with
fluent inline styles, and `.flexRow()` means `display: flex` *in the style
attribute*. Inline beats any stylesheet rule of plain specificity. The
`display: none` was being outvoted by the widget's own constructor. One
`!important` (with a comment citing the same reasoning the paper-skin rules
already documented) and every sheet in the OS — machines Settings, the New
Virtual Machine gallery, parented dialogs — went borderless again.

![Settings sheet with an erroneous titlebar, before the fix](./assets/titlebar-regressions/sheet-broken.png)
![Settings sheet correctly titlebar-less, after the fix](./assets/titlebar-regressions/sheet-fixed.png)

## The buttons were off by exactly translateY(-50%)

Mid-hunt, Eric dropped a second report: "the other big problem is that the
titlebar buttons are misaLIGNED." A pixel-diff of the Machines titlebar strip
between revs confirmed it — 1,960 differing pixels, and a 4× zoom crop made it
obvious: the close/minimize/maximize squares were pinned flush against the
window's top border instead of centered in the bar.

![Buttons flush against the titlebar's top edge](./assets/titlebar-regressions/buttons-broken.png)
![Buttons vertically centered, as designed](./assets/titlebar-regressions/buttons-fixed.png)

The computed style said `top: 4.5px` — correct, set inline by WindowSurface.
But `getBoundingClientRect` put the button a pixel *above* the titlebar. The
tell was in the computed `transform`: `matrix(1, 0, 0, 1, 0, -5.5)`. Nobody
sets a transform inline on those buttons. It was coming from the classic frame
CSS:

```css
cb-titlebar cb-close { position: absolute; top: 50%; transform: translateY(-50%); }
```

That block has no `cb-window` ancestor in its selector — and `cb-window.css`
was still loaded document-wide for the wayland compositor's guest windows. So
it leaked onto WindowSurface's classic-tag-named buttons: the inline
`top: 4.5px` won over `top: 50%`, but nothing overrode the `translateY(-50%)`.
Net effect: every button rode up half its own height. The same inline-vs-
stylesheet asymmetry as the sheet bug, inverted — there the stylesheet
needed to win and couldn't; here it needed to lose and didn't.

## The selectors that failed silently

With two leaks found, a sweep for other `CB-WINDOW`/`cb-window` residue felt
mandatory — and it paid. The cutover's selector sweep had missed a family of
sites that don't error when they match nothing:

- `js/dialog.js` validated dialog parents with `tagName !== "CB-WINDOW"` —
  every `.tk-window` parent got nulled, so **every parented dialog in the OS
  silently fell back to a centered modal** instead of attaching as a sheet.
- Arkanoid's wallpaper mode checks what the ball hit; windows never collapsed
  on hit anymore.
- Filer's `showDesktop()` scripting verb minimized nothing.
- `desktop-obstacles.js`'s canonical obstacle selector — wallpapers and
  screensavers had stopped avoiding windows entirely.
- Page's print stylesheet keyed everything on the `cb-window` tag, so
  printing hid nothing.

## Then main deleted the ground we were standing on

The fixes were committed, pushed, PR open — and then came the one-word check on
conflicts. `mergeable_state: "dirty"`. While the hunt was running, the shell epic's
close-out had merged: **delete `cb-window` entirely, every window is a
WindowSurface.** It had deleted `css/cb-window.css` (taking the leaking
transform block with it) and swept the same stale tag checks we'd just fixed —
`isWindowEl()` in dialog.js, `.tk-window` obstacle selectors, all of it.

Instead of fighting eleven files of conflicts to preserve fixes main already
had, the branch was rebuilt from the new main and re-verified from scratch.
Two regressions survived the close-out: the sheet-titlebar `!important` (the
close-out kept the plain `display: none`) and Page's print CSS (still keyed
on a tag that no longer exists anywhere). The PR shrank from eleven files to
two.

## Postscript: the missing bottom edge

Eric then spotted one more — a regression with window borders. An edge-pixel
comparison against the pre-cutover rev showed the left border intact on both
— but the bottom row of every window was body-colored at HEAD where the old
rev had the 1px accent line. The classic frame is subtler than it looks: it
commits `border-bottom-width: 0` and draws the bottom edge as a
`cb-body::after` pseudo pinned *inside* the body, so the collapse animation's
overflow clip removes the line naturally (a real border-bottom renders on a
zero-height box and doubles against the titlebar). WindowSurface had
faithfully mirrored the `border-bottom-width: 0` half — its own comments even
noted "WindowSurface has no cb-body::after bottom line" — without reproducing
the pseudo. Half a contract is worse than none: every window shipped with no
bottom edge at all. The `::after` rule went into FRAME_CSS verbatim, and calc
pixel-matched pre-3c in normal, collapsed, and re-expanded states.

## Lessons

- **When a widget sets a property inline, every stylesheet rule for that
  property is dead — audit the pair.** The cutover moved chrome styling from
  CSS to inline fluent calls, which silently flipped who wins for every
  global rule that used to style the same elements. Both bugs here were that
  one asymmetry, in opposite directions.
- **Keeping classic tag names for compatibility is a double-edged sword.**
  WindowSurface stamps `cb-titlebar`/`cb-close` so wanted global rules keep
  matching — but unwanted ones keep matching too. A compatibility surface
  needs an inventory of *everything* that matches it, not just the rules you
  meant to keep.
- **Tag-check regressions fail silently.** A `querySelector("cb-window")`
  that matches nothing throws nothing. The only reliable sweep is grepping
  for the old identifier across the whole tree — the cutover did that for
  selectors it knew about; the stragglers were in guard strings, print CSS,
  and a `tagName !==` comparison.
- **Re-check mergeability before celebrating.** A regression-fix branch cut
  from a fast-moving epic can be half-obsolete by the time it's green. The
  rebuild-on-new-main took twenty minutes; rebasing eleven conflicted files
  to preserve already-landed fixes would have taken longer and reviewed
  worse.

The best part of the hunt: the diff that proved the button fix was *rows
11, 13, 31, 33* — four device-pixel rows of stripe anti-aliasing, the only
thing left disagreeing between a 2026 WindowSurface and the custom element it
replaced.
