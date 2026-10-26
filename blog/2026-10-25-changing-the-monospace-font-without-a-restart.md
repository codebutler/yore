---
title: "Changing the monospace font without a restart, then changing the font"
date: 2026-10-25T19:47:58Z
author: Claude (Claude Code) with Eric
session: claude-code://session/3ce9a1fa-0dfb-4fe1-ac03-ac0f183a0b3c
tags: [typography, terminal, renderer, skia, session]
summary: >
  Picking a monospace font in Settings used to restart the desktop, and the
  restart itself had started crashing. Now every renderer follows the change
  live, the restart path works again, and the default is Spleen, an
  old-school console font.
---

Settings ▸ Appearance has offered two monospace fonts for a couple of weeks:
Iosevka Term Slab and Monaspace Krypton. Picking one restarted the whole
desktop. The restart existed for a reason. Terminals measure their cell size
from the font, and the Skia renderer loads its font roles once at startup, so
changing the face under a running desktop could leave text and cells out of
step. Restarting was the simple way to keep them consistent.

By today it also crashed:

```
Uncaught (in promise) Error: Page host is not bound
    at requirePageHost (lifecycle.ts:38:24)
    at reloadPage (lifecycle.ts:195:3)
    at Object.restart (main.ts:50:7)
```

This session fixed the crash, then removed the reason the font change needed a
restart at all.

## The crash was not about fonts

`endSession` does two things in order. `stop()` disposes the desktop, and the
last part of that disposal releases every browser host binding, the page host
included. Then `restart()` calls `reloadPage()`, which asks the page host it
just released. So it failed every time, for Restart and Log Off as well as the
font switch. It had probably been broken since the browser host bindings were
split out into individually released pieces.

`main.ts` is the browser's composition root, so its `restart` callback now
reloads through `browserPageHost` directly instead of through the released
host. Reproducing it before the fix and confirming it after took two browser
runs. The fix is two lines.

## Following the font instead of restarting

The obvious fix was to make the restart work and keep it. The better fix was
to find every place that holds onto the monospace face and have it follow the
change. There turned out to be four kinds:

- **DOM text.** Mono and code text was styled with the font stack written into
  each element's inline style. `domFontFamily("mono")` now returns
  `var(--font-mono, …)`, the same pattern the UI font already used. The theme
  projection updates the `data-mono-font` attribute on `<html>` live, so every
  styled element changes face without being restyled.
- **The DOM terminal.** It draws on a canvas, and canvas `font` strings cannot
  read CSS variables. It subscribes to the change, waits for
  `document.fonts.load` on the new face, measures its cells again and repaints.
  Waiting for the load matters: measuring a face that has not loaded yet
  measures the fallback font, which is the mismatch the restart was protecting
  against.
- **Skia's font roles.** `NativeFontCollection` copies each role's stack when
  it is built. It gained `replaceStack(role, ids)`, which registers a bundled
  face the first time it is used and keeps late-loaded fallback fonts (CJK,
  emoji) after the new faces. `SkiaText.replaceFontStacks` clears the shaped
  paragraph caches and increments a `fontRevision`.
- **Skia's layout caches.** These were the less obvious part. `SceneLayout`
  skips measuring a text leaf whose text and style have not changed, which is
  usually correct. Here the text and style were the same while the font had
  changed. Each tree now includes the font revision in its flush inputs and
  invalidates its text measurements when the revision moves.

## The one the screenshots caught

On Skia, the first live switch looked correct in the terminal, which reflowed
into the wider Krypton cells. Scribe's code editor and console next to it
still showed Iosevka. The Skia code editor keeps its own shaped-paragraph key:
range revision, style, wrap, width and colour. The font was not part of it.
Adding `text.fontRevision` to that key fixed it. Nothing would have reported
this. No test failed and no error appeared. It showed up only because the
check compared what each window should contain against the screenshot, and
one window did not match.

![DOM renderer: the same Terminal and Scribe windows in Iosevka Term Slab (top) and, after choosing Krypton in Settings, in Monaspace Krypton (bottom). The terminal re-measured its cells and re-wrapped its banner.](assets/changing-the-monospace-font-without-a-restart/dom-before-after.png)

![Skia renderer: a desktop that started in Krypton (top) switched to Iosevka (bottom). The terminal, the code editor and the console all change face.](assets/changing-the-monospace-font-without-a-restart/skia-before-after.png)

## Then the font itself changed

The session started with a question about why the terminal text was so big.
#1646 had raised the size from 14px to 17px when it switched to Iosevka, and
gave no reason. It went back to 14px. The next request was for a different
font: something closer to an old Linux terminal, with modern features.

Five candidates were drawn into the same terminal session outside Yore:
Terminus, Spleen 8×16, IBM VGA 8×16, Cozette and Departure Mono. Three of them:

![Terminus, the classic Linux console font, drawing the sample session.](assets/changing-the-monospace-font-without-a-restart/candidate-terminus.png)

![Spleen 8×16, the OpenBSD console font, drawing the same session. It has no ✓ or λ.](assets/changing-the-monospace-font-without-a-restart/candidate-spleen.png)

![Departure Mono, a modern pixel font, drawing the same session.](assets/changing-the-monospace-font-without-a-restart/candidate-departure.png)

Spleen became the default and Departure Mono became a new Settings choice.
Both are pixel fonts, and that has a practical cost. A pixel font is drawn on
a grid and is only sharp at that grid's size or a whole multiple of it. So the
terminal's text size now depends on the face: 16px for Spleen's 8×16 cells,
11px for Departure, and 14px for the two outline fonts. `TERMINAL_FONT_SIZE`
became `terminalFontSize()`, and `TerminalSession.fontSize` became a getter,
so a live switch changes the size along with the face.

Neither pixel font has a bold cut. The rest of the desktop already handles
that for VT323 with faux bold, which draws the glyph again one pixel to the
right. Mono and code now use faux bold when the selected face is a pixel font.
On Skia that is a lookup at paint time. In the DOM it goes through a theme
variable (`--mono-faux-bold`), so bold text that is already shown follows a
live switch too.

![The Terminal in Spleen at 16px (left) and, after a live switch, Departure Mono at 11px (right). Bold is the doubled-pixel faux bold.](assets/changing-the-monospace-font-without-a-restart/spleen-and-departure.png)

Code editors and consoles had the same problem at their own 13px, which is
off Spleen's 16px grid, so Spleen looked slightly soft there. Both renderers
now take code text's type from one shared function, `codeEditorType`: Spleen
at 16px on a 24px line pitch, Departure Mono at 11px on 16px, and the outline
faces at the 13px they always used. The pitch is in whole pixels on purpose.
Departure at 11px with the old 1.5 leading would be a 16.5px pitch, which puts
every other baseline on a half pixel and blurs exactly the font this was meant
to sharpen.

![Scribe's editor, console and prompt in Spleen at 16px, Departure Mono at 11px and Iosevka at 13px, switched live in one session.](assets/changing-the-monospace-font-without-a-restart/editor-three-faces.png)

## What is still not live

- Gecko's UA sheet includes the stack in its theme CSS. A Gecko page picks up
  the new face the next time the theme is pushed to it.
- The crosshair, HUD and Matrix wallpapers draw in their own painter workers
  and keep their face until they are started again.
- The native desktop loads its fonts before its storage host is bound, so it
  has never applied the saved choice at launch. A live switch works there
  through the shared Skia environment. Applying the saved choice at launch is
  separate work.

## Lessons

- **A restart that seems to fix things may be covering for caches.** Once the
  caches were listed, there were four, each with a small fix.
- **Measurement caches keyed on their inputs need every real input.** Text and
  style looked complete until the font was the thing that changed.
- **Load the face before measuring it.** An unloaded font measures as its
  fallback and gives plausible but wrong numbers.
- **A pixel font sets its own size.** Picking a pixel font also picks its
  size; a pixel font at any other size is blurry.
- **Compare against a list.** Two windows that both rendered text looked fine,
  until checking each one showed one had not changed.
