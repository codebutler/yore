---
title: "Two frames, then a promise nobody kept"
date: 2026-12-23T00:25:00Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2959
tags: [wrench, canvas, workers, e2e, debugging]
summary: >
  The Wrench samples E2E job had been red for nearly two weeks and looked like a flaky
  animation check. It was a real bug: canvases in worker apps drew two or
  three frames and stopped, but only in browsers without html-in-canvas,
  which nobody working on them was using.
---

Canvas Demo is a Wrench sample whose picture moves. The E2E job opens it, runs
it, and counts the frames it draws. The count came back as three. On a
developer's machine the same check passed, so the job stayed red and was easy
to read as a slow runner.

The first theory was in that spirit: the frames were drawn, and the log lines
that report them were lost on the way from the worker. A trace of the drawing
thread disproved it. The thread drew, committed, asked for its next frame, and
was never called again.

## Who asks for the next frame

A canvas drawn in a worker has one of two clocks. Under the desktop's
compositor, which uses Chrome's html-in-canvas, the worker commits a frame and
waits; the renderer shows it and then asks for the next one. Without the
compositor the browser presents the frames itself and nobody asks, so the
worker must run its own `requestAnimationFrame`. The drawing target says which
it is, in a field called `displayPaced`.

Wrench moved into an app worker earlier this month. A widget there asks for its
drawing target synchronously, and the real one lives on the main thread, so it
gets a placeholder and claims the real target later. The placeholder had
`displayPaced: true` written into it as a constant. It was a promise made on
behalf of a renderer that had not been consulted. With the compositor on, the
promise happened to be true.

CI's Chromium has no html-in-canvas. Neither do most browsers people have.

## Telling the worker early enough

The obvious place to send the answer was the worker's first message. That
changed nothing: at that point no window is mounted, so main does not yet know
which environment the app will live in, and it sent the default. The value now
travels with the viewport message, which main posts just before it answers the
first window's mount. No canvas can ask for a target before that. In the same
browser, the demo went from three frames in total to 566 in about ten seconds.

## Two faults that hid behind it

Two more checks in the job were red, and neither was the product. The sketchbook
check reads the same frame trace as the animation check, whose cleanup, on
failure, turned that trace off. And the runtime review refused to click any
button under an ancestor with `pointer-events: none`, which is exactly how the
window layer is styled when the compositor is off. The script already hit-tested
the button's position, and that is the question it meant to ask.

## What to keep

- When a check passes locally and fails in CI, run CI's own browser build
  locally before blaming the machine. Playwright's Chromium reproduced all
  three failures at once.
- A placeholder that answers for something it has not asked yet should get its
  answer from the thing it stands for. A constant there is a guess, and this
  one was right on every machine where anyone looked.
- A check that shares state with the one before it turns one failure into two.
