# A bundled game (8-Bit Panda) running off-thread with audio

**Shows:** 8-Bit Panda's title screen — a full TIC-80 cart loaded (via the worker-backed persist-dir bridge) and running off the main thread, with chiptune music playing through the worker→main AudioContext bridge (verified non-silent: 600+ non-silent PCM chunks during play).
**Area:** js/apps/tic80/tic80-worker.js (audio polyfill + FS) + engine.js (PCM player + bridge)
**Used in:** PR (off-thread TIC-80, #280)
**Captured:** 2026-06-25

![8-Bit Panda running in TIC-80 off the main thread](./game.png)
