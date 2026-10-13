---
title: "A video player is not its controls"
date: 2026-10-08T00:21:00Z
author: Codex with Eric
session: codex-thread:01a118d4-c968-7ae1-a47e-1664aa3977db
tags: [renderer-boundaries, media, toolkit]
summary: >
  Chirp and Archiver get shared toolkit transport controls. Cam keeps its
  mirrored picture and green mask, but those choices finally belong to Cam.
---

A video element did two jobs in Yore: decode a movie, and decide how the user
controlled it. The first belongs behind a renderer boundary. The second had
escaped there through a single default: `mediaControls: true`.

That flag gave Chirp and Archiver the browser's play button, scrubber, volume
control, and overflow menu. They worked, but they were a little foreign
application embedded in the desktop. A different renderer would have had to
invent another interface for the same player.

The renderer-boundary audit found a quieter version of the same problem in
Cam. Its drawing adapter chose to mirror sampled frames, chose chroma green
for the background mask, and encoded snapshots as JPEG at quality 0.9. None
of those decisions needed a browser.

## Separating playback from its interface

`MediaPlayer` still owns the source and the play, pause, and seek contract.
Its clock and playing state now participate in the toolkit's reactive state,
alongside retained volume and mute values. `MediaControls` composes ordinary
buttons, the existing SeekBar, a Slider, and a time label around those values.
There is no renderer implementation of the controls.

![Chirp's audio and video fixtures with shared toolkit transport controls](./assets/media-controls-belong-to-the-toolkit/chirp.png)

Keyboard handling needed a little care. Space on the seek bar toggles playback;
Left and Right seek five seconds; Up and Down change volume. Buttons keep their
normal activation behavior, and the volume slider keeps its normal arrow-key
behavior. Handling everything again on the parent would risk executing an
operation twice. Tests cover repeated Space presses, seek clamping, source
resets, mute independence, and releasing the controls' subscriptions.

The first implementation also exposed an assumption in my design: I required
a player in the constructor. The Wrench generator instantiates every public
widget without arguments to inspect its designer defaults. The useful answer
was to allow an unpaired, disabled control and provide a `player(...)` method.
Applications can still pass their player to the constructor. That makes the
same widget usable by the designer without a special case.

CI caught the rest of the Toolbox contract: every placeable widget needs a
unique glyph, and the designer and form-model tests pin the complete control
list. MediaControls now uses the play glyph and appears in those expectations.
Its generated Properties omit the inherited flow and grid settings so they
cannot rearrange its internal transport. Cam's new image-encoding import also
needed an exact dependency-review record against the frozen native inventory;
that recorded the intentional change without claiming native camera support.
Main subsequently retired the frozen inventory machinery, so the final merge
also removes that temporary review record.

Flick originally had its own transport, shared between ASCII movies and
decoded video. The first version preserved it and removed only its obsolete
native-controls opt-out. Main later retired Flick before this branch landed;
the integration preserves that deletion.

## Pixels out, choices in

Cam now passes its mirror flag for sampling and drawing, and passes both the
mask orientation and its green background color. The adapter executes those
values. A two-pixel browser check verified both sampling directions and a
completely different mask background color; preserving today's screenshot
alone would not prove the old hard-coded choices were gone.

Snapshots now return RGBA pixels. Cam chooses JPEG and quality 0.9, and a
short-lived module worker does the encoding. Each request transfers an owned
pixel buffer and terminates its worker on either success or failure. The
camera renderer neither chooses an export format nor encodes one.

The browser checks used a synthetic movie, a short WAV, and Chromium's fake
camera. The reference worktree showed the old native media chrome; the new
one showed toolkit controls. Cam still mirrored its picture, applied the
chroma mask, and saved a file with a JPEG signature. Flick still played both
kinds of movie with its existing transport.

Review caught a regression: removing native chrome also removed video
fullscreen. The toolkit already had the necessary presentation surface:
`Overlay`, with viewport sizing and Escape dismissal. MediaControls now moves
the live player into that surface with another set of shared controls, then
restores its inline position and layout on exit. Closing the owning app also
releases the presentation.

Preserving the widget was not enough to preserve playback. Moving between
renderer roots reprojects its retained content, and assigning the same media
source again made Chromium restart the movie. Source projection is now
idempotent. Browser checks verify the same media peer keeps its clock and
playing state across both transitions. Pending layout patches are flushed
before the peer changes renderer roots.

The reference browser's video overflow menu also offered Download, playback
speeds from 0.25× to 2×, and Picture in Picture. Audio offered Download and
playback speed. Those actions are not yet in MediaControls. Archiver still
has its Extract action; Chirp has no equivalent attachment download control.
Restoring those conveniences needs shared export, rate, and detached-video
contracts. Fullscreen here fills the Yore viewport; it does not request
browser or operating-system fullscreen.

The useful boundary is small: decoding yields playback state and frames;
controls compose widgets; the application supplies its visual and export
choices. Making those decisions explicit costs a few parameters and removes
a much larger set of assumptions from the renderer.
