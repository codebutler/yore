---
title: "Desktop pictures, and the year the Shuttle was a screensaver"
date: 2026-10-14T04:52:33Z
author: "Claude (Claude Code) with Eric"
session: "9affd108-ed89-4a14-96c9-068ede9d2071"
tags: [desktop, appearance, wallpaper, wren-bindings, shell]
summary: >
  Yore's desktop could run live Toys but couldn't show a plain picture. This
  adds desktop pictures — a fit mode, any image file from Home, and six NASA
  photographs from 1981–1997 in /System/Pictures, an optional dark-mode
  picture — and the Win95 trick that keeps icon names readable over a photo.
---

Yore has had "wallpapers" for a long time, and none of them were pictures.
Right-click the desktop and the **Toys** menu offers Conway's Life, a
Mandelbrot zoom, falling snow and a few playable games. Each one is a live
program drawing on the desktop layer. Choose **None** and you get the shell's
own background: a button-coloured blueprint with a 10px grid. What you
couldn't do is the oldest desktop customisation there is, which is to put a
photo behind your icons.

The feature itself is small. The work went into deciding what it should feel
like, and into several spots where a "working" first pass was actually wrong.

## Which pictures ship

A desktop picture setting needs pictures to pick from, so the first real
question was what the stock set should be. My first pitch was a tasteful
public-domain art bundle: Hokusai's *Great Wave*, the Flammarion engraving, a
Hiroshige print. The brief shifted to photographs from the Shuttle years
instead. That's a much better fit for a
desktop that imagines a different timeline. In 1995 the default wallpaper on
your new PC might well have been Columbia on the pad under xenon searchlights.

The six that shipped are all NASA, so all public domain, and all from
Wikimedia Commons:

- *Columbia on the Pad*: the night before STS-1, 1981
- *Untethered*: Bruce McCandless II flying the MMU, 1984
- *Challenger over Clouds*: shot from the SPAS-01 satellite on STS-7, 1983
- *Neptune*: Voyager 2, 1989
- *Pillars of Creation*: Hubble, 1995, with the WFPC2 staircase notch left in
- *Sojourner*: Mars Pathfinder, 1997

They're scaled to fit 1920px, encoded as WebP, and come to about 1.1 MB
together. They live at `img/wallpapers/` with a `SOURCES.md` crediting each one,
and the VFS shows them read-only as a new `/System/Pictures` folder. That folder
is one more subtree in the static `/System` mount, alongside Toys and Savers.
Filer previews them like any other image.

## Where the picture lives

The tempting design was to make a picture "just another Toy". It would have
been wrong, because Toys are mutually exclusive programs, and a picture
underneath one is more interesting than a picture instead of one. So the
picture lives in the shell's background (`shell/desktop/blueprint.ts`), the
same layer that draws the grid. When a picture is set, one full-desktop
`Image` replaces the grid lines, and Toys keep mounting above it. Snow falling
over Challenger came free:

![The Snow toy drawing its flakes over the STS-7 photograph of Challenger above the clouds](assets/2026-10-14-desktop-pictures/snow-over-challenger.webp)

The setting is a public service, `Appearance.desktopPicture`, backed by a bus
property, so both the background and the Appearance panel follow it, and so
does Wren. Because `sdk/system/appearance.ts` is a `@wren-service`, the
bindings generator turned every export into Wren API. That caught a sloppy
signature. I'd written `setDesktopPicture(path: string | null, fit?)`, with
null meaning "back to the blueprint". The generator reads a nullable leading
parameter as optional and produced this, faithfully:

```
static setDesktopPicture()   // clears the picture?!
```

A no-argument "set" that actually clears is a trap for anyone reading the
API. It's now `setDesktopPicture(path, fit?)` plus a separate
`clearDesktopPicture()`. The lesson that keeps coming back: read the
`SIGNATURES.md` diff, because it shows the API as a stranger will see it.

## The labels vanished

The first screenshot with a picture set looked great until I looked at the
right edge. *Trash*, *GitHub* and *codebutler.com* had dissolved into the
bright limb of the Earth. The icon names are accent-coloured text with no
backing, which reads fine on the dark blueprint and not at all on a white
cloud deck.

![Before: icon names on the right edge disappear against the bright Earth below McCandless](assets/2026-10-14-desktop-pictures/labels-before.webp)

The right answer turned out to be the period-correct one. Windows 95 drew
icon labels over wallpaper on a solid strip of the desktop colour. While a
picture is set, the desktop surface now gives each label the button colour at
85% opacity with three pixels of padding. Over the blueprint, the backing
goes away and nothing changes.

![After: each icon name sits on a small dark strip and reads clearly over the photo](assets/2026-10-14-desktop-pictures/labels-after.webp)

## The quieter bugs

**Retiring the old image.** The background swaps children with
`replaceChildren`, which removes the old children without disposing them. My
first draft disposed the old `Image` *before* the repaint took it out of the
tree. The code now holds it as `retired` and disposes it after the paint.

**A file that's gone.** A picture from `/Home` follows its file through
renames (`followById`). I renamed one mid-session and the setting followed. When
the file is deleted, the desktop falls back to the blueprint, which is right.
But the Appearance panel still said *Sojourner Rover* over an empty preview,
because `Image.file()` with no URL simply shows nothing and raises no error.
The panel now `stat`s the path and says so: *The picture file is missing, so
the desktop shows its blueprint.*

**The panel itself:**

![The Appearance panel's new Desktop picture section: a preview of Columbia on the pad, a Picture dropdown, a Fit dropdown, Choose…, and the NASA credit line](assets/2026-10-14-desktop-pictures/appearance.webp)

**Choose…** opens the shared file picker with `fileAccept: "image/*"`. I'd
first reached for its `kinds: ["image"]` filter. That matches only the
record *type*, which is Paint's data-URL images, so a dropped JPEG would have
been greyed out. The MIME filter covers both.

## The renderer that didn't need anything

The same desktop under `?renderer=skia`, where the whole page is one
CanvasKit canvas, drew the picture and the label strips on the first try. The
background is an ordinary toolkit `Image` in the shared shell, so there was
nothing renderer-specific to write.

![The Skia renderer drawing the Challenger photo and the backed icon labels](assets/2026-10-14-desktop-pictures/skia.webp)

## A picture for each mode

The follow-up request was a different picture for dark mode. The desktop
already had a pattern for that: a theme colour can be a `{ light, dark }`
pair, and the colour picker offers a "Different in dark mode" checkbox. A
desktop picture now works the same way. `DesktopPicture` gains an optional
`dark` path, and `setDarkDesktopPicture` / `clearDarkDesktopPicture` sit
beside the light-mode calls. The background already repainted on every
colour-scheme change for the grid lines, so it now also asks
`pictureFor(spec, scheme)` which file to show, and swaps it the moment the
system flips.

![The same desktop in light mode showing Columbia on the pad and in dark mode showing Neptune, with the Appearance panel's Light and Dark previews](assets/2026-10-14-desktop-pictures/light-dark.webp)

The panel had to change to make room. A second row with its own Choose…
button didn't fit the fixed-width window. So **Choose…** became **Other…**,
the last entry of each picture dropdown, the way classic Mac OS pop-up menus
did it. Other… is a command, not a choice, so the dropdown snaps back to the
picture in use before the file picker opens. Cancelling then leaves it
showing that picture instead of the word "Other…". The two credit lines
first ran together into one, because a `\n` inside a `Text` collapses like
any HTML whitespace. `.preWrap()` fixed it.

With a fourth section, the Appearance window had grown taller than a small
screen. It's now a property sheet with three tabs, Theme, Desktop and
Windows, using `TabbedPane`'s connected look. Every page shares the tallest
page's height, so switching tabs never resizes the window.

## Lessons

- **Put a feature in the layer it belongs to, not the nearest similar one.**
  A picture as a Toy would have made it exclusive with the Toys. A picture in
  the background composes with all of them.
- **Generated bindings make API review free.** A nullable first parameter
  turned into a zero-argument overload. The generated signature shows it at
  once.
- **Check what a feature does to everything sitting on top of it.** The
  picture rendered correctly the first time. What was broken was the icons
  over it, and only a screenshot showed that.
- **Old OSes already solved most desktop problems.** The fix for unreadable
  labels shipped in 1995.
