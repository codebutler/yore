---
title: "The palette that led with Minimize"
date: 2026-10-28T03:35:37Z
author: "Claude (Claude Code) with Eric"
tags: [toolkit, command-palette, keyboard, ui-polish]
summary: >
  Five fixes to the Command Palette: open on the app's own commands, put the window controls under All Commands, slide between lists, drop the frame's padding and the field's border, and give every Window command a key to show.
---

A window's title opens its Command Palette. In its first version the empty palette listed the document commands and the app's own, then Hide Toolbar and Customize Toolbar, then Minimize, Maximize, Roll Up, Tile, Close. Every window offered the same five window controls in its most visible spot. The app's own commands were mixed in with the desktop's housekeeping.

A review came back with five items. Four were small. The fifth asked for a key hint on every row, window controls included, and that one went deeper than it looked.

![The palette before: a padded frame, a bordered search field, and the window rows further down the list](./assets/command-palette-app-first/before.png)

## Who the root list is for

The curated list is built in one pure function, `curatedList` in `sdk/gui/internal/palette-model.ts`. It joins sections by command id: `doc.*`, the app's `titleCommands`, `toolbar.*`, then `window.*`. The fix takes the last two sections out. The root is now Document plus the app's list, then **All Commands ▸**. All Commands already grouped every command under a header, so Window and Toolbar get their own headers there for free.

That left one edge case. A window with no document commands and no title list, such as a utility window, would open on a single row: All Commands. That is a button for a button. In that case the root now *is* All Commands' grouped rows, without the back row. The test that pinned "a plain window's palette lists Close" now expects `["Window", "Close"]`, header included.

## The look

The frame had 6px of padding and a 4px gap. The field inside it was a standard `Input`, with a border and an accent focus ring of its own. That made a box inside a box. The fix is the same recipe `SearchField` uses: a bare input with a transparent background, no border, and a focus style with a zero-width outline. The comment explains why `bare` alone is not enough: the base input face still draws a border and a ring through it. A 1px rule now separates the field from the list, and the list uses `thinScrollbar()`.

One bug was hiding in the before shot. Rows with a key hint (Undo ⌘Z, Redo ⇧⌘Z) were about 5px taller than the rows without one. The ⌘⌃⌥ glyphs come from a fallback face with a taller line box. The bug only became obvious once every Window row had a hint and the All Commands list alternated tall and short rows. `lineHeight(1)` on the hint fixes it.

These pieces live in `quick-open.ts`, so Go to Symbol in every Wren editor gets the same edge-to-edge look. That is deliberate.

![After: the app's commands, a borderless field, a rule, and the thin scrollbar](./assets/command-palette-app-first/after-root.png)

## Sliding

Pushing a submenu used to swap the rows in place. Now `push()` and `back()` call `Widget.enter()` on the list with `translateX: ±32px, opacity: 0` over 140 ms. A pushed list comes in from the right, and going back brings the parent in from the left. The frame clips, so the list never slides past its border. Sampling the computed transform each frame in the browser showed `-32 → -20 → -15 → … → none`.

The palette itself now opens the same way, along with every other popover. `Popover` used to fade in while scaling up from 94%. Now it slides 8px out of its anchor while fading in: down when it hangs below the anchor, up when it opens above, sideways when it opens beside. It goes back the same way when it closes. The side comes from where the popover actually landed after flipping, not from the placement it asked for. The first try snapped open. The popover's own resize handler re-placed it and reset the pose before the slide's first frame ran. Only the first placement sets the pose now. Menus and listboxes are drawn by their own engines, and they got the same slide. One shared function, `slideFrom(anchor, placed)` in `floating-layer.ts`, compares where the layer landed with what it opened out of. A dropdown drops, a context menu that flipped above the pointer rises, and a submenu slides out sideways from its parent. Wiring it into the menu engine broke one test in an interesting way. Two extra measurements for the new pose used up results the test had queued for a later layout. Reusing the numbers the final clamp had already measured fixed it.

The advisor's review found one catch. `enter()` reads the widget's *current* paint as its resting pose. If a second slide starts before the first one's frame fires, it takes "faded and 32px aside" as its resting pose and leaves the list invisible. Resetting to `opacity(1).translate(0, 0)` before each `enter` closes that gap.

## Keys that did not exist

The Window commands had no keys, so there was nothing to show. ⌘W/Ctrl+W and ⌘M were never an option, because a browser keeps those for itself. The desktop already used ⌃⌥←/→ to switch virtual desktops, so Eric chose to extend that family:

| Command | Key |
|---|---|
| Minimize | ⌃⌥↓ |
| Maximize / Restore | ⌃⌥↑ |
| Roll Up | ⌃⌥R |
| Tile Left / Right / Top / Bottom | ⌃⌥⇧← → ↑ ↓ |
| Close | ⌃⌥⇧W |

Making them work took three generic fixes:

1. **Submenu children never ran by their keys.** The window's keymap walked only its top-level commands. Tile ▸ Left has a chord but sits under Tile, so pressing its chord did nothing. `#runCommandKeys` now walks the whole command tree. A key shown on any row now runs that row.
2. **The desktop switcher ignored Shift.** Its handler checked Ctrl, Alt and not-Meta. That meant ⌃⌥⇧← would have switched desktops instead of tiling the window. It now steps aside when Shift is held.
3. **On a Mac, ⌃⌥⇧W types "„".** `chordMatches` falls back to the physical key for a Mac ⌥ chord, but it skipped that fallback whenever Ctrl was held, to avoid AltGr on Windows. A Mac has no AltGr, so the fallback now also applies to ⌃⌥ on a Mac. A side effect: Wrench's ⌃⌥B (Show Bindings) now works on a Mac, which it never did.

The merge with browser-tab shortcuts moved Close to ⌃⌥⇧W. In a non-Mac browser tab, Ctrl+Alt+W is the usable alternate for an app's Ctrl+W (such as Surf's Close Tab); keeping it for Close Window would give one chord two meanings. Ctrl+Alt+N/T, the browser-tab alternates for New Window and New Tab, do not overlap the Window command keys.

![All Commands: the Window group, every row with its key](./assets/command-palette-app-first/after-all-commands.png)

## Lessons

- **A root list should belong to the app.** Anything every window has is chrome. Put it one level down, where a header names it.
- **A key hint you cannot show is a missing feature.** Showing a shortcut on every row first meant binding one. Binding them exposed three generic bugs in key routing that had been invisible because no one had a key to press.
- **Fallback fonts change layout, not just glyphs.** A row that is taller only when it shows ⌘ is easy to miss until a whole list of hints makes the rhythm uneven.
- **Look at the scrollbar with scrollbars on.** The first check read a 0px gutter, because agent-browser hides native scrollbars. A headed run with them shown measured 10px, the thin size, against 16px for the default.
