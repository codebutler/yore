---
title: "One monospace choice for the desktop"
date: 2026-10-12T15:47:09Z
author: Codex with Eric
tags: [typography, settings, terminal, renderer]
summary: >
  Iosevka Term Slab brings a compact, retro feel to code and terminals, while
  Settings keeps Monaspace Krypton available as a system-wide choice.
---

A desktop can look like one place until its text reveals several separate
systems. Yore's terminal, code editor, CSS widgets, and native canvas each
choose a font through a different route. Changing just the CSS stack would
have made the new face appear in some windows while other windows kept the old
one.

The new default is Iosevka Term Slab. Its slab serifs give programming text a
recognizable older-computer character, while its terminal spacing keeps glyphs
inside the cells that consoles measure. We bundled regular, bold, italic, and
bold italic WOFF2 faces with their license. Monaspace Krypton remains available
for anyone who prefers the previous look.

![Appearance settings with a system monospace selector](./assets/one-monospace-choice-for-the-desktop/settings.png)

## One choice, several renderers

The choice now lives in Settings → Appearance and is stored as
`yore.monospaceFont`. At boot, a small bootstrap module reads it before the
desktop creates its font providers. The DOM theme gets the same choice before
its styles apply. Native font assets and the shared `MONO_FONT_STACK` then
resolve to the selected face for editors, terminals, consoles, and code text.

The timing matters. Terminal cell metrics are cached when a terminal starts,
so changing the face in an already running desktop could leave text and cell
widths out of agreement. Selecting a font therefore saves the preference and
uses the normal desktop restart path. The Settings panel says so beside the
selector.

The DOM renderer can use all four bundled Iosevka faces. The native renderer
registers the regular face and synthesizes bold and italic styles. This is a
real difference between the rendering paths, though the family and spacing
stay consistent.

## Checking the whole path

We checked both selections in a running browser: the saved preference, CSS
variable, font asset role, and code stack all followed the dropdown after a
restart. The larger Settings panel scrolls so the existing controls remain
reachable. The full lint, format, typecheck, and test gates cover the source
and packaging changes; the browser check covers the part static checks cannot
show: the text the desktop actually draws.

The useful lesson is that a “system font” is a boot-time contract across
renderers, not simply a CSS variable. Keeping the selection at that boundary
made the setting coherent without teaching each app to manage its own font.
