# Amp

A music player with a library, playlists, and a built-in visualizer.

## Playing music

- Open a music file from Filer or the desktop, or use the **eject** button
  to load a track.
- The transport row controls playback:

| Button | Action                       |
| ------ | ---------------------------- |
| Play   | Start playback               |
| Pause  | Pause the current track      |
| Stop   | Stop and rewind to the start |
| Prev   | Jump to the previous track   |
| Next   | Jump to the next track       |
| Eject  | Load a different file        |

- Drag the **progress bar** to seek within the current track.
- The **volume** slider sets the level; the speaker button mutes.

- On Yore for Linux, the play, pause and track keys of your keyboard or
  headset control Amp too, whichever window is in front.
- A list of web addresses (`.m3u`, `.m3u8`, `.pls`) plays what is at them. A
  file with another name that turns out to be such a list is not played.

## Shuffle and repeat

- **Shuffle** plays the playlist in random order.
- **Repeat** loops the playlist when it reaches the end.

## Panels

Three toggle buttons show or hide extra panels:

- **VZ** — the visualizer, an animated display driven by the audio.
  Right-click it to pick a visualizer (Wave, Circle, Bars or MilkDrop) and
  see the current one's options.
- **PL** — the playlist, an ordered list of the loaded tracks. Click a row
  to play that track.
- **SQ** — the sequencer view.

## MilkDrop

Click the visualizer to step through its modes: wave, circle, bars and
**MilkDrop**. MilkDrop is the visualizer Winamp made famous: thousands of
presets, each a small program that paints the music. The first time you
switch to it, Amp loads the engine and its presets, which takes a moment.

- It moves to a new preset by itself about every 15 seconds, blending from
  one to the next, in shuffled order.
- When a preset changes, its name shows briefly over the picture.
- It keeps moving while the music is paused or stopped.
- Shuffle, Lock and the last preset you saw are remembered for next time.
- If another Amp window has the keys, the first click on the picture gives
  them to Viz and leaves MilkDrop showing. A later click changes visualizer mode.
- Double-click the picture to show it full screen. Double-click again, or
  press Escape, to put it back in the panel.

Keys, while the Viz window is active (click its picture or titlebar):

| Key         | Action                                   |
| ----------- | ---------------------------------------- |
| Space       | Next preset, blending into it            |
| H           | Next preset, cutting straight to it      |
| Backspace   | Back to the preset you saw before        |
| R           | Shuffle on or off (off plays them in order) |
| Scroll Lock | Lock the current preset (no auto-advance) |
| L           | Choose Preset…                           |

Right-click the picture to switch visualizer, or for the same commands:
**Next Preset**, **Previous Preset**, **Hard Cut**, **Shuffle Presets**,
**Lock Preset** and **Choose Preset…**, which lists every preset by name.
Type to narrow the list, then pick one to load it. Right-click the
now-playing title to pick the MIDI synth.

If your computer has no WebGL2, the panel says MilkDrop is unavailable
instead of drawing.

MilkDrop here is [projectM](https://github.com/projectM-visualizer/projectm),
the open-source reimplementation of MilkDrop, licensed under the LGPL 2.1.
The presets are projectM's "Cream of the Crop" pack, curated by Jason Fletcher
(ISOSCELES).
