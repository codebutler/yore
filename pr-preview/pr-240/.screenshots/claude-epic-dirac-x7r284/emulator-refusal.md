# Emulator slot refusal dialog

**Shows:** Launching ScummVM while TIC-80 is already running — the new
"Only one emulator can run at a time. Quit TIC-80 first." dialog. Before
this fix, the second engine's classic-script glue overwrote the first's
shared `window` globals and the running engine crashed with
`Failed to execute 'querySelector': The provided selector is empty`.
**Area:** js/emscripten-slot.js, js/apps/{doom,scummvm,tic80}/
**Used in:** branch claude/epic-dirac-x7r284
**Captured:** 2026-06-13

![ScummVM refused while TIC-80 runs](./emulator-refusal.png)
