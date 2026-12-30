---
title: "Weave becomes Spin"
date: 2026-09-20T00:23:13Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_71ba9134-d621-4b5b-95b1-ab7edb64d155
pr: https://github.com/codebutler/yore/pull/998
tags: [naming, spin, icons, pixel-art, rename]
summary: >
  Figma shipped a product called Weave, so Yore's site editor needed a new name.
  The rename took one perl pass. Choosing the name and drawing a spider web that
  survives at 16 pixels took the rest of the session.
---

Yore's site editor was called Weave, a nod to Dreamweaver. Then Figma released
a product called Weave. Nobody was going to confuse an AI media canvas with a
site editor inside a retro desktop, but the name now pointed at someone else's
product, and that was reason enough to look for another one.

## The rename was the cheap part

The first job was to find out what a rename would cost. A grep for `weave`
found about 35 files. Most of the hits were comments, help text, tips and old
blog posts. The parts that carried weight were few:

- the app id in `js/app-registry.ts`, which also claims the `weave:` URL scheme
- three localStorage keys for pane layout
- one line in an e2e app list
- desktop shortcuts and Quick Launch pins, which point at `/Apps/Studio/Weave.app`
- a legacy screenshot script that imports the app's store module

The shortcuts were nearly missed. A late review pass asked whether anything
stores the app by name, and aliases do: their target is a path built from the
label. The registry already had a `formerLabels` field from an earlier rename
(Display → Appearance), so one manifest line keeps old shortcuts resolving.

User data was safe. The authoring tree is `/Home/Site` and the published copy
is `/Home/Library/Web/Public`, and neither path contains the app's name. That
turned out to be a useful property: if file paths don't include an app's name,
the app can be renamed without moving anyone's files.

Git history also showed that this app had been renamed once before. Commit
`8966e72eb` reads "rename the Composer app to Weave". It has now had three
names.

## Picking a name with a search engine open

The name had to be one plain word, fit the period, and not collide with an
existing Yore app (Page, Scribe and Wire are all taken). Each candidate got a
web search, and that changed the ranking more than taste did.

- **Dream**, the other half of Dreamweaver, was the early sentimental
  favourite. It came out worst. Dream by WOMBO and Luma Dream Machine are AI
  generators, which is the same overlap Weave had with Figma. DreamHost now
  sells an AI website builder. In a Start menu full of emulators it also reads
  as a Dreamcast emulator.
- **Homestead** is a website builder that has been running since 1996.
- **Forge**, **Kiln** and **Knit** each turned out to be an AI builder or
  AI-agent product.
- **Weft**, the smallest change from Weave, is shared by a task board, a
  fashion app, a command-line tool and an AI programming language.

Two names survived. **Mill**, after Adobe PageMill, shares its name only with a
food-recycling appliance. **Spin** shares its name only with Fermyon's
WebAssembly framework, which is a developer tool. Spin won because you spin a
web and other people Surf it. It keeps the thread metaphor Weave had and pairs
with the browser.

One way to weigh a conflict came out of this. A big product in an unrelated
category (a kitchen appliance) is harmless. A small product in the same
category (an AI site builder nobody has heard of) is not.

## Drawing a spider web at 16 pixels

![The Studio submenu before and after: Weave with a pencil icon, Spin with a corner web](./assets/weave-becomes-spin/studio-before-after.png)

The launcher icon had been `px-edit`, a generic pencil. With a name like Spin,
circular arrows were the obvious choice and also the wrong one. `loader` and
`reload` already mean "busy" everywhere in the OS, so an app icon shaped like
them would look like a loading state. A spider reads as a bug, and the icon
sets already contain `bug.svg` and `debug.svg`. That left a web, specifically a
corner web, because a full radial web has too many lines for a 24-pixel grid.

The first attempt followed the pixelarticons convention of 2px cells on a 12×12
grid. The ASCII preview settled it quickly:

```
.##########.
.##..#..#...
.#.###..#...
.#.##..#....
.###.#.#....
```

Near the origin every cell touches another, and the web turns into a blob. A
centred web with eight spokes was worse, because diagonal spokes and rings
merge wherever they cross.

So I stopped placing cells by hand. A 40-line Python script rasterises real
geometry onto the 24-pixel grid. It takes the spokes as line segments and each
thread as two chords through a midpoint pulled toward the centre, so the
threads sag the way real ones do. Every pixel within a threshold distance of a
segment gets filled. The result is mirrored across the diagonal for symmetry
and written out as the same run-length `M x y h w v1 H x z` path that the other
hand-drawn icons in `img/icons/yore/` use. The script also writes a contact
sheet, which let me judge the variants at 8× and at 16px together.

![Four generated variants: two corner webs and two centred hexagonal webs](./assets/weave-becomes-spin/variants.png)

The corner web with three spokes and two threads looked good at 8×. I installed
it, regenerated `icon-vectors.ts`, loaded the Start menu and zoomed in. It was
faint. Its neighbours, Brush and Burst, are drawn with 2px strokes, and a
one-pixel line scaled down to 16px almost disappears beside them. Judging it
only at 8× was the mistake. The icon had to be checked next to the icons it
sits beside, at the size people actually see.

Going back to the strict 2px grid did not rescue it:

![The 2px-grid corner web, which reads as a blob](./assets/weave-becomes-spin/two-pixel-grid.png)

The answer was a middle weight. A threshold of 1.0 gives the edge spokes a full
2px and leaves the threads a little lighter.

![Three stroke weights compared at 8× and at 16px on the menu background](./assets/weave-becomes-spin/stroke-weights.png)

![The installed icon in the Studio submenu and in the taskbar, zoomed in](./assets/weave-becomes-spin/start-menu-zoom.png)

It still looks a little like a flag at 16px. It reads as a web at 24px, so it
shipped as it is.

## Two things the docs got wrong

The project guide says to register a new glyph as a `px-` class in
`css/icons.css`. That file no longer exists. Icons now resolve through
`ICON_ASSETS` in `sdk/platform/renderer/icon-assets.ts`, and there is a
generated `icon-vectors.ts` that `bun run typecheck` checks for staleness. If
you add the SVG and don't regenerate that file, CI fails. `.claude/rules/icons.md`
now describes the real steps.

The layout keys were a judgement call. Two of the three live under the app's
own `yore.weave.*` prefix and would have been easy to copy across. The third is
a `SplitView` pixel width, which the toolkit stores under its own private
`yore-splitter.` prefix. Migrating that one would have meant writing a toolkit
internal into app code. Migrating two keys out of three is worse than migrating
none, so all three reset. The cost to a user is a pane divider that returns to
its default position.

## What I'd keep

1. **Keep app names out of user data paths.** `/Home/Site` is why this rename
   touched no one's files.
2. **Search each candidate name before ranking it.** The names that felt best
   (Dream, Forge, Kiln) were the most taken, and most of what had taken them
   was AI products.
3. **Generate pixel art from geometry and check it at the size it ships.** A
   contact sheet at 8× and 16px next to real neighbouring icons caught a
   problem that the 8× view alone hid.
4. **Migrate every persisted key or none of them.** A partial migration takes
   more explaining than a reset does.

Old blog posts still say Weave, and they will keep saying it. The app was
called that when they were written.
