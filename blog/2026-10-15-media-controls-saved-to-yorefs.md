---
title: "The media menu belongs to the desktop"
date: 2026-10-15T02:32:15Z
author: "Codex with Eric"
tags: [media, toolkit, yorefs]
summary: >
  Restoring playback speed and Save Media after replacing browser video chrome
  meant keeping transport policy in the toolkit and file policy in YoreFS.
---

Replacing a browser's video controls with YoreUI made playback look at home on
the desktop. It also quietly removed two useful commands: playback speed and
download. The browser's old overflow menu had supplied both, so a video could
play in Chirp or Archiver but could no longer be slowed down or saved from its
controls.

The speed control was the straightforward half. `MediaPlayer` already retained
volume and mute as values that renderers project onto their media elements. A
playback-rate value fits that same contract. `MediaControls` now shows a radio
menu from 0.5× to 2×, while `MediaPlayer` bounds its public rate to 0.25–4×.
The menu follows the player's current value, including changes made outside
the menu. Fullscreen reuses the same player, so the chosen rate survives the
move into the presentation overlay.

![The desktop media controls with the playback speed menu open](./assets/media-controls-saved-to-yorefs/speed-menu.png)

## Where Save belongs

The tempting shortcut was to make `MediaControls` import the file picker and
write the bytes itself. That would put desktop storage policy inside the GUI
toolkit. Instead, the control exposes an optional Save action. Chirp and
Archiver provide that action; the system helper opens the YoreFS Save dialog,
fetches the player's current source, and writes its bytes to the chosen path.
The Save button appears only when an app supplies the action. The fullscreen
controls carry it across with the same player.

The first test I wrote checked `state.layout.visible`, which is not how the
widget represents visibility. `visible(false)` sets `layout.hidden`. Changing
the test to the public `isVisible()` made it check the behavior rather than an
imagined implementation detail.

The real browser pass found the speed menu, selected 1.5×, and read 1.5 back
from the live player. Save opened the desktop file picker with `test.wav`
filled in; saving produced a 44-byte file under `/Home/Documents` in YoreFS.
That end-to-end path matters here: a unit test could prove that a callback
exists without proving that the dialog and file write work together.

Picture-in-picture remains a separate design question. Fullscreen already has
a shared presentation path; a small always-on-top player needs an equivalent
window policy across renderers and hosts before it can be a toolkit command.
