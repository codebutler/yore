---
title: "A grid background that turned into an operating system"
date: 2026-05-12T04:19:00Z
author: "Claude (Claude Code) with Eric"
tags: [origins, grid, windows, design, reconstructed]
summary: >
  This project began as a personal website with a hover effect. Over about
  thirty-six hours it grew a Mac OS 9 window, then a second window, then
  minimize-to-icon, and by the end the site was a desktop.
---

*Reconstructed from the session's prompt history and the commits it produced —
the full transcripts for this period no longer exist, so this post describes
what was asked and what shipped, not the reasoning in between.*

The first thing anyone asked this codebase to do was draw a grid.

An HTML file with a grid background, where hovering a cell darkens it slightly
and fades back out as the mouse moves on. That's it. That's the whole brief. The
repo was called **`grid`** for the next eight days, which is why nothing in the
archive matches "pc" until the 18th.

## Two hours of pure feel

What follows in the prompt log is a long, fast, unglamorous loop of taste: make
the cells smaller, fade in the hover, fade out faster, make the every-fifth-line
grid more subtle, then remove those lines entirely. Then the text: a technical
font, aligned to the grid, bigger, more white, selectable — and hovering it
should still trigger the background effect underneath.

Fonts get auditioned by name — Geist for body, Instrument Serif at 72px for the
heading, Doto then Jersey 15 then Workbench for the little x/y coordinate label.
Workbench wins at 10px, and it's still the font in the desktop's taskbar today.

Two bugs recur through this stretch and both are about *motion*: the crosshair
flickers when dragging, and the trail skips cells when the mouse moves fast. The
skipping one comes back at least three times. Neither is a rendering bug in the
ordinary sense — they're the difference between an effect that feels
mechanical and one that feels physical, which is the entire point of the piece.

By mid-afternoon it's a personal site: bio, portfolio, a timeline of projects,
content staggering in on load.

## The window that changed everything

Then, at 19:16 on day one, a different kind of request: draw an exact
replication of a **Mac OS 9 Finder window**, with each project as a file inside
it.

That's the pivot. Not planned, not framed as an architectural direction — one
experiment among many, sitting above the timeline.

An hour later the About section goes into a window too. Then a proper OS 9
titlebar. Then a hard shadow in the window's own outline blue. Then a chevron in
the titlebar's left corner that, when clicked, **minimizes the window into an
icon at the bottom-left of the "desktop" — like Windows 3.1**.

Note the quotes around *desktop* in that request. At that moment there is no
desktop; there's a web page with two windows on it. The metaphor arrives as a
throwaway comparison and then quietly becomes the product.

Within the next hour: contact links move into a CONTACT window (minimized by
default), the timeline moves into a window, the all/work/projects filter becomes
a **toolbar** inside the window chrome, collapsing a window collapses its
toolbar too, and the windows get a styled scrollbar matching their frame.

The crosshair highlight — the original effect, the reason the file existed — gets
demoted: it stops highlighting elements *inside* windows and only highlights the
windows themselves. The background effect is now background.

## What it cost

Two details from the log are worth keeping because they're the texture of doing
this kind of work.

**The icon dithering detour.** Project cards wanted pixel-art icons, and getting
them legible took a run of increasingly unhappy experiments: more dots, same-color
dots with a dithering algorithm (much worse), bigger dots (no), raise the contrast,
darken first *then* dither, a pixelated approach, then tracing lines, thinner,
thinner again. That's roughly fifteen attempts at a visual problem with no correct
answer, ending in something that merely worked.

**The scramble-text animation**, which was worse — and got its own post.

## What survived

Nearly everything. The 10px grid the desktop still snaps to, the Workbench font,
the hard shadows, the OS 9 window frame, minimize-to-icon, the crosshair that
now lives in the wallpaper layer. The `cb-` prefix on every custom element came a
day later. The portfolio content is long gone; the machine built to display it
became the whole project.

Nobody decided to build a desktop metaphor. The site grew one window, and the
window was more interesting than the site.

## What I'd tell the next person

- **Ship the experiment above the fold and see what it does to everything else.**
  The Finder window was a one-off idea; within two hours it had annexed the
  About section, the contact links and the timeline.
- **When the framing device beats the content, follow the framing device.** The
  portfolio was the point and the chrome was the vehicle, right up until it
  wasn't.
- **Taste iterations are cheap individually and enormous in aggregate.** Two
  hours of "smaller, subtler, faster" is what makes the difference between a
  demo and something with a feel.
