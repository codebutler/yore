# Slide — persistent script state across clicks

**Shows:** Play mode after clicking a script button three times — the `Slide.answer` dialog reads "You have clicked 3 times", proving the `G` map persists across clicks in one play session (previously each click ran in a fresh VM and the counter could never pass 1).
**Area:** js/apps/slide/ (script.js session lifecycle, play.js/present.js wiring)
**Used in:** PR #165 · commit 1538971a
**Captured:** 2026-06-11

![Slide play mode with alert dialog showing "You have clicked 3 times"](./slide-persistent-counter.png)
