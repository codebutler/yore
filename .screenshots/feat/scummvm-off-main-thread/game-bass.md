# A full game (Beneath a Steel Sky) running off-thread with audio

**Shows:** The Revolution Software intro of Beneath a Steel Sky — a full ScummVM game running in the worker. Audio works too: SDL's audio init is satisfied by an AudioContext polyfill in the worker that ships PCM to a real AudioContext on the main thread (verified non-silent: 1500+ non-silent PCM chunks during the intro).
**Area:** js/apps/scummvm/scummvm-worker.js (audio polyfill) + engine.js (PCM player)
**Used in:** PR (off-thread ScummVM, #280)
**Captured:** 2026-06-25

![Beneath a Steel Sky intro rendering off the main thread](./game-bass.png)
