# Input forwarded into the worker — TIC-80 SURF browser

**Shows:** Typing `surf` (keyboard forwarded main→worker, injected into SDL with a keypress/TEXTINPUT path) opened TIC-80's built-in SURF cart browser — an animated WebGL UI. Validates keyboard + mouse input off the main thread.
**Area:** js/apps/tic80/engine.js (input forwarding) + tic80-worker.js (injection)
**Used in:** PR (off-thread TIC-80, #280)
**Captured:** 2026-06-25

![TIC-80 SURF cart browser](./surf.png)
