---
title: "Tetris moves into Wrench"
date: 2026-10-11T20:04:32Z
author: "Codex with Eric"
session: paseo://agent/507c7087-c3e3-4722-86fa-a06ca85a27db
pr: https://github.com/codebutler/yore/pull/1614
tags: [wrench, games, audio]
summary: >
  Tetris became an editable Wrench example. Carrying over the rules was only
  half the move; its toolbar, status bar, colors, and MIDI theme mattered too.
---

Tetris seemed like an easy candidate for Wrench's Examples gallery. Its rules are compact: a ten by twenty well, seven shapes, gravity, and four line scores. The old TypeScript game already separated those rules from its painter. We could translate the state machine into one Wrench form and remove seven files of app code.

The first version proved the rules but missed the app. It drew the well on a full-screen Canvas, with score and instructions inside the playfield. The game ran, yet it had lost the old window's toolbar, status bar, and theme music. A conversion that keeps the mechanics while changing the visible shape is still a visible change. The review made that clear before it shipped.

## Finding the right Wrench pieces

Wrench already had the controls the old window needed. `Toolbar` can hold icon buttons, and `StatusBar` can hold the three live readouts. Moving SCORE, LINES, and LEVEL into a real status bar freed the main Canvas to draw the well. Native `Frame` controls title the NEXT and HOLD panels; small child canvases draw their pieces. The painter uses the old piece colors, a faint grid, and light and dark backgrounds. The new window uses an icon-only toolbar for New Game, Pause or Resume, and Music.

The music took a different path from the old app's `audio.ts`. Wrench exposes the same synthesizer through `Audio.synth()` and `Synth.playSong()`. The project embeds the original 2 KB MIDI file as a resource, so a copied example still carries its tune. Music stays off until the user clicks its toolbar icon or presses M. Pausing the game pauses the song at its current position, and resuming continues it. Closing the form closes the synth.

![Tetris running from its Wrench project with an icon toolbar and a status bar](./assets/tetris-in-wrench/run.png)

## What the rewrite taught us

The gameplay code now sits with the form: one typed class holds the board, bag, active piece, hold slot, score, level, and timing. A 50 ms timer advances gravity and the lock delay. The Canvas paints from that state; keyboard and toolbar handlers change it. The gallery has a Games category alongside apps, code-only projects, and libraries. Tetris joins the other game examples there, while its old standalone app registration is gone.

The first automated test caught a Wren syntax mistake: one semicolon inside a compact handler. The canonical project test then caught YAML field order that would have changed on a Wrench save. Those were straightforward fixes. The more useful test was a browser screenshot: it showed the missing chrome immediately, even though the game compiled and painted. A later browser pass confirmed the Music icon changed to its active state and Pause became Resume.

This is still a new rendering path, so exact pixels depend on Wrench's Canvas and window renderer. The important parts now share the old layout and behavior. The lesson is simple: when moving an app into a new toolkit, copy its surrounding controls and resources as deliberately as its algorithm. The window is part of the game.
