---
title: "A terminal scrollbar that belongs to the desktop"
date: 2026-10-05T14:46:45Z
author: "Codex with Eric"
session: ""
tags: [terminal, ghostty, ui, scrolling]
summary: >
  The default terminal now uses the shared UI scrollbar instead of painting
  its own canvas overlay. Native scrolling drives Ghostty's virtual history,
  while its input handling and image rendering remain intact.
---

Ghostty's scrollbar lived inside the terminal canvas. Our wrapper repainted it
flush against the right edge, calculated its thumb size, tested pointer hits,
and tracked drags. The desktop already had a scrollbar style with arrows,
themed tracks, and hover states, but none of that applied to painted pixels.

The useful change was to give the terminal a real scroll area. Its canvas still
renders a virtual viewport; the browser now supplies the scrollbar around it.

![Terminal showing numbered scrollback lines and the shared desktop scrollbar, including arrow buttons and a themed thumb](./assets/terminal-shared-scrollbars/terminal.png)

## Two coordinate systems, one viewport

The shared UI scrollbar is a native browser scrollbar styled by the renderer's
common stylesheet. Reproducing its appearance on the canvas would have left us
maintaining another implementation of its input behavior.

Instead, a native scroll container holds a sticky terminal surface followed by
an empty extent representing history. The surface stays visible as the browser
scrolls. Moving the native thumb selects the matching Ghostty viewport; terminal
output and programmatic navigation update the native scroll position in return.

Those positions use opposite origins. Native `scrollTop` starts at the oldest
line, while Ghostty's viewport offset counts backward from the live bottom.
The adapter translates between them using the current history length and
displayed row height. It also recognizes delayed browser events caused by its
own scroll updates, preventing them from feeding stale positions back into the
engine.

A stable gutter reserves space for the scrollbar before fitting the terminal
grid. This also removes the old canvas scrollbar's ability to paint over the
last column. The bridge needs only a generic `scrollbar: false` option, which
disables its built-in painting and pointer handling. The shared theme and the
native scroll container stay in the application platform layer.

## Checks that changed the implementation

The hidden-tab test found a real bug. Fitting a terminal while its host had zero
width and height reduced its grid to a tiny fallback size. Bringing it back
could lose the previous viewport. Fitting now waits until the host is visible.

The browser driver supplied two misleading signals. It hides native scrollbars
by default, so the first geometry check saw no gutter even though the shared
stylesheet reported a 16-pixel width. Launching it with
`--hide-scrollbars false` made the visual comparison meaningful. Its low-level
wheel command also emitted coordinates `(0, 0)` despite a prior pointer move.
Recording the actual event coordinates separated that driver limitation from
terminal behavior. Thumb dragging was verified with real pointer input; the
browser regression fixture targets wheel events at the terminal itself.

The fixture covers history creation and erasure, both scrolling directions,
alternate screens, resize, hidden tabs, and moving an existing terminal between
hosts. It checks that native scrollbar clicks never become application mouse
reports, while wheel reporting still works when a program requests it. A Kitty
image spanning the last column verifies that disabling the old bar also removes
its overpainting.

The result deletes the wrapper's custom painting and drag machinery. The
important boundary is small: the terminal owns history and rendering, the host
owns its scroll area, and the shared UI stylesheet owns the chrome. Future
scrollbar theme changes now reach the default terminal through the same path as
the rest of the desktop.
