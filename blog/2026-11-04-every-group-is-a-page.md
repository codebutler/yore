---
title: "Every group is a page"
date: 2026-11-04T04:04:38Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [gui, command-palette, menus, icons, design]
summary: >
  A round of polish on the Command Palette that every window title opens.
  The first pass put Edit and Window behind submenus but left the other
  groups under headers, which made the structure inconsistent. The fix was
  a single rule: every command group is a page. Along the way the Mac
  shortcut symbols became pixel key-cap glyphs, because the UI font never
  had them.
---

Click any window's title in Yore and you get the Command Palette: a
searchable list of everything that window can do. It replaced menubars
outright, so its empty view is the closest thing a Yore window has to a
File menu. That makes what it shows before you type matter a great deal.
Eric came in with six complaints, all about that view.

![The palette on Text before: Undo and Redo indented past every other row, the document's eleven commands first, and Text's own Word Wrap and Speak pushed below the fold](./assets/command-palette-pages/before.png)

The screenshot holds most of them. Text's own commands (Word Wrap, Speak,
Voice, YoreLink) start at the bottom edge, below Undo, Redo and the eleven
commands every document window shares. Undo and Redo have icons, so their
labels start 20px further right than the rest. The shortcut hints are tiny,
and set in a different-looking font. Outside the shot, a document window's
title pill carried a blank strip on its right edge that plain windows
didn't have. Switching between lists also snapped the palette's height
instead of animating it.

## The blank slot

That one had a reason. When every title gained the palette arrow (#2108),
document windows kept the slot their old ▼ title menu had used:
`visibility: hidden` when idle, visible on hover. Plain windows did it
another way: the arrow was taken out of layout, and on hover a negative
right margin let the pill grow without moving the text. The two paths had
simply never been reconciled. Removing the `reserveSpace` flag put
documents on the plain path, and the title now sits centred at rest:

![Title pills, top to bottom: before at rest with the blank slot, after at rest, after on hover, before with the palette open, after with it open](./assets/command-palette-pages/titles.png)

## A rule that only covered two groups

The structural asks were these: Edit and Window commands always behind a
submenu, and the app's own actions always first. The first version did
exactly that. The root became the app's title list, then the document
commands, then `Edit ▸`, `Window ▸` and `All Commands ▸`. It tested green
and the screenshots looked right.

Then the review: the menu was inconsistent about what lives under a
category header and what lives behind a sub page. It was. All Commands
still listed the app's groups as flat rows under headers like **FILE** and
**VIEW**, while Edit and Window, sitting next to them, were pages. The
document's commands were flat at the root and under a header in All
Commands. A window with no title list opened on headers and pages mixed.
I had followed the instruction literally ("Edit and Window in submenus")
instead of asking what the instruction implied: that a group should look
the same wherever it appears.

The answer was one rule, chosen with Eric over a pair of mocked-up
previews. **Every command group is a page.** The root shows the app's own
picks flat, then one row per group: the app's groups in the order they
first appear, then File, Edit and Window. There are no section headers and
no All Commands, because every command can now be reached through its
group. Pages would repeat the root, so a group whose commands are all
already in the title list gets no row. Text has no Speech page, since Speak
and Voice are already at the top.

![The palette on Text after: Word Wrap, Speak, Voice and YoreLink first, then View, File, Edit and Window pages](./assets/command-palette-pages/root.png)

On the model side, `curatedList` shrank to "picks, then pages". Two
smaller rules came along with it. A title list that names an `edit.*` or
`window.*` command no longer pulls it out of its page; Wren forms with a
Store do exactly that today, and the palette now quietly files those
commands under Edit. An app command whose group happens to share a system
page's name joins that page, after the system commands, so an app's Find…
lands in Edit.

## Back is not a command

The second note arrived mid-change: the Back row read like an action. It
was a row labelled "Back" with a chevron, styled like every other row.
Now it's the page's title bar, `‹ FILE`, in the dim small-caps style of a
section caption, with a rule under it on every page. It still goes back
when clicked, but it reads as a breadcrumb.

![The File page: a dim ‹ FILE bar with a rule under it, then the document commands](./assets/command-palette-pages/file-page.png)

The height animation sits on a clip box around the list, not on the list
itself. The list already has an `enter()` slide, and a widget has one
motion state, so a height transition on the list would replace the slide.
CSS can't transition from `height: auto`, so a push does it in steps. It
measures the box, swaps the list, measures again, pins the old height for
one frame, then eases to the new one over the slide's own 140ms. When the
transition ends the box returns to `auto`, so typing a query narrows the
list at once. Measured in Chromium, 353px down to 200px in nine frames.

## The font that wasn't there

"The shortcut font looks really bad" turned out to be about the glyphs,
not the face. The UI font is VT323, which has no ⌘, ⌥, ⇧ or ⌃. A Mac hint
such as `⇧⌘Z` was therefore VT323's Z next to two characters borrowed from
the vector Noto Sans Symbols 2, all set at 12px, a size VT323 doesn't sit
cleanly on. A canvas probe confirmed it: none of the bundled pixel faces
(VT323, Spleen, Departure Mono) has all four modifiers.

The fix stays in character: draw them. Thirteen key-cap glyphs went into
`img/icons/yore/key-*.svg`, for ⌘ ⌥ ⇧ ⌃, the arrows, ↩ ⇥ ⌫ ⌦ and ⎋.
`shortcutContent()` turns a hint string into styled-text runs, glyphs as
inline icons and the rest as text, and the row draws them at its own
size. The first drawing was one pixel wide and came out visibly lighter
than VT323's strokes. It also sat centred in its 1em box, which spaced
`⇧ ⌘ Z` like a ransom note. The second pass doubles every pixel one to
the right, the way the desktop already fakes bold in faces that have no
bold cut, and widens the glyphs to fill the box.

![Shortcut hints before (fallback ⌘ beside a pixel Z) and after (pixel key-cap glyphs at VT323's weight)](./assets/command-palette-pages/key-glyphs-before.png) ![The Edit page's hints after: ⌘Z, ⇧⌘Z, ⌘X, ⌘C, ⌘V and ⌘A as pixel glyphs](./assets/command-palette-pages/key-glyphs.png)

The context menus had the same tiny fallback ⌘ and the same indentation
bug, so both fixes went to the menu engine too. A menu level that mixes
rows with and without icons keeps a 16px slot in every row:

![A context menu before and after: the iconless row's label now lines up with Cut and Copy](./assets/command-palette-pages/menu-before-after.png)

## What I'd tell the next person

- **When a request names two members of a family, ask what rule it
  implies for the rest.** "Edit and Window in submenus" meant "groups are
  pages". Satisfying the letter of it left a structure that was
  inconsistent in a new way.
- **A rule that removes a list (All Commands) beats one that adds a
  row.** The final palette has fewer concepts than the original: no
  headers, no catch-all, just picks and pages.
- **"This font looks bad" can mean "this font is missing".** Measure
  which face actually draws each character before you reach for a
  different size or font.
- **Put motion on a wrapper when the widget already moves.** One widget,
  one motion state: adding a second animation means adding a box.
