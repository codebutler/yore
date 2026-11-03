---
title: "Who has the focus? Teaching a canvas desktop what the browser did for free"
date: 2026-11-03T21:03:34Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq (Claude Code session 8b67156c-51de-4fc5-9c83-0468b8e1fddc)"
tags: [focus, skia, toolkit, debugging, input]
summary: >
  Under the Skia renderer a sticky note kept blinking its caret after you'd
  clicked away, and Filer's icons never took the keys from its tree. Both came
  down to one rule nobody had written down because the browser had always
  done it: what a mouse press does to keyboard focus.
---

The report was a little vague, and fair: under `?renderer=skia`, a sticky note
on the desktop kept blinking its caret while something else had the focus. In
Filer, clicking from the folder tree to the icons didn't seem to move the focus
either. And "various problems like this across the system." That last line
pointed at something broken in how focus works overall, not one bug.

## Measure first

Yore has two focus records, and they can disagree. Each renderer tree (one per
window, plus the desktop, the taskbar and every menu) knows its own focused
widget. Above them sits one `FocusScope` for the whole environment: the single
*confirmed* owner that keys route to and that a caret paints for
(`editorFocused` checks `tree.focus === id && inputs.editingFocused(id)`).
A bug like this lives in how those two records hand off, so guessing at it was
pointless.

So the first change was an instrument, flag-gated and left in-tree:
`localStorage["yore.focus.ownerDebug"]="1"` prints `[focus-owner]` lines for
every press (with the widgets under it), every tree focus change, and every
change of the shared owner. With it on, the Filer case read:

```
press      {"root":532,"focus":546,"targets":["751:icon","750:text",…,"743:grid"]}
```

The press landed in the icon grid, the tree (546) stayed focused, and nothing
else happened. There was no `tree` line and no `shared` line after it.

## The rule the browser had been carrying

The DOM renderer never needed this rule. A browser focuses the nearest
focusable element on `mousedown`. Filer's icon grid, `ListView`, `DataTable`,
`PropertyGrid` and the tab strips are all `focusStop()` containers, so the
browser focused them for us. `Tree` only worked under Skia because someone had
written `this.focus()` into its row handler by hand.

Skia has no browser focus. It moved focus on a press only for the widgets with
their own code for it: editors, terminals, rich text, the shared button and
check executors, and surfaces that declare `pressFocus: "take"`. The kernel's
press walk (`#focusPressedSurface`) actually *stopped* at a container stop on
purpose, assuming native focus would handle it. A second trace line confirmed
it on the live desktop: `press-walk {"pressed":867,"stop":"857:grid"}`.

This is the renderer-boundary rule about policy that lives in only one
renderer: share it before the second renderer implements it. The fix teaches
the walk to request focus for a container stop. That first version had a flaw.
On DOM the log showed two focus changes per click: the kernel focused the grid,
then the browser's own mousedown focused the tile. Each operation is supposed
to have one executor, so the fix gained a declaration next to `tabExecutor`:
`pressFocusExecutor`, `"shared"` on Skia and `"native-peer"` on DOM. After
that, both renderers showed one change, and ArrowRight walked the icons
instead of the tree.

![Filer under Skia before: the icon click left the tree focused and ArrowRight navigated the tree](assets/2026-11-03-who-has-the-focus/filer-before.png)

![Filer under Skia after: the grid takes focus and ArrowRight moves the icon selection](assets/2026-11-03-who-has-the-focus/filer-after.png)

## The caret that wasn't a Skia bug

The sticky looked like the same bug, and it wasn't. Clicking *another window*
already cleared it: switching windows clears the old tree's focus. Clicking the
*desktop* didn't, and the screenshot diff showed a 1-pixel caret column
toggling every 600 ms.

The control run settled it. The same clicks on the DOM renderer left
`document.activeElement` on the sticky's `<textarea>`, and the caret blinked
there too. The desktop consumes its press, so the browser never blurred
anything either. The window *did* go inactive (its titlebar stripes
disappear), but keyboard focus stayed put. So this wasn't a renderer
difference to fix quietly. It was a product question: should a press on
nothing focusable release the focus (the Mac "click the desktop and Finder
takes over" model), or should an inactive window just stop drawing its caret?
Eric picked the first.

The second rule, `#releaseFocusOnBarePress`, runs on every pointer-down. If
nothing on the press path takes or keeps the focus, it releases the current
owner. Things that do take or keep it: a control, a focus stop, a capability
with its own peer, window chrome, or a widget in another root (a menu or
popover owned by something else). The exceptions are what make it safe, and
each one was checked live rather than assumed:

- **Titlebar:** pressing the titlebar kept Text's editor typing.
- **Command palette:** opened from the title, Undo still reached the editor
  and focus came back.
- **Inactive windows:** a bare-area click on an inactive window released the
  focus, then window activation restored that window's own focus, which is
  the right result.
- **DOM:** the same rule runs there and matches. The desktop now blurs the
  textarea.

![The sticky after a desktop click: before, the caret is still drawn; after, nothing is focused](assets/2026-11-03-who-has-the-focus/sticky-caret-before-after.png)

## Traps along the way

Two test tools misled me, briefly. `agent-browser keyboard type` is CDP
`insertText`, which lands in a *blurred* textarea, so it "proved" the DOM
release didn't work. Real `Input.dispatchKeyEvent` presses showed it did. And
the console-capture hook doubled its lines once it was installed twice, which
looks exactly like a press being delivered twice.

## What to keep

- **When one renderer is the browser, list what the browser does for free.**
  Focus on mousedown, blur on a bare press, implicit form submission: each is
  shared policy that nobody wrote down, and the canvas renderer quietly lacks
  every one.
- **Run the control before calling it a renderer bug.** The sticky caret
  blinked on both renderers, which turned "fix Skia" into "decide the rule".
- **Declare who executes a behavior.** `pressFocusExecutor` costs one field and
  stops the double focus change that sharing the rule would otherwise cause on
  DOM.
- **Leave the instrument in.** The next "it didn't take the keys" report can
  paste `[focus-owner]` lines instead of being re-theorized.
