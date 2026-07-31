---
title: "Eight toy games, one typed seam"
date: 2026-07-16T17:54:51Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01948UGainVBVFgrF5fg5kin
tags: [typescript, shell-migration, toy-shell, drivers]
summary: >
  Converting Snake, Chomp, Invaders, Arkanoid, Asteroids, Mines, Walls, and
  Tetris's app.js entries to typed .ts drivers — and why a single
  toy-shell-types.ts module was more useful than eight copies of the same
  interface.
---

Eight files, ~980 lines, one shape repeated eight times. That's the setup for
PR-B6a in pc's #554 DOM-residue program: convert every toy game's `app.js`
(Snake, Chomp, Invaders, Arkanoid, Asteroids, Mines, Walls, Tetris) to a
DOM-typed `.ts` driver. Boring on paper. The interesting part was resisting
the urge to write the boring part eight times.

## The shape that repeats

Each toy game ships as an `app.js` that mounts a `cb-window`, builds a toolbar/
statusbar via `js/lib/toy-shell.js`'s `buildToyShell()`, wires a `createGame()`
call from the game's own `game.js`, and bridges game state back onto the
statusbar. `show`/`hide`/`isVisible`/`onQuit` — the standard windowed-app
surface. Read one, you've read all eight; they only differ in what state
fields the statusbar shows (SCORE vs SCORE/LIVES/LEVEL vs mine count + timer)
and which toolbar buttons exist (Pause, DIR toggle, Music).

The catch: none of this is a toolkit app. These games predate the sdk/gui
toolkit and build `cb-window` bodies with raw `document.createElement` calls,
which means they land in the "driver" bucket — `tsconfig.drivers.json`'s
real-DOM-lib, zero-`any` unit — rather than the DOM-free toolkit gate. And the
two things every one of them imports, `js/lib/toy-shell.js` and each game's
own `./game.js`, are both untyped `.js`. Calling into an untyped module from a
strict `.ts` file is completely normal in this codebase (`js/gui-app.ts` does
it for the same `mountWindow`), but it does mean TypeScript's inference for
`createGame(host, opts)` — a destructured-parameter function with no JSDoc —
resolves to something too loose to build on directly.

## Type the seam once, not eight times

The obvious failure mode here is copy-pasting a `Host` interface and a
`GameHandle` interface into all eight `app.ts` files, tweaking each by hand as
you go and letting them drift. Instead there's now a single
`js/lib/toy-shell-types.ts` — no runtime code, same posture as the
`emscripten-types.ts` module from the SDL/emscripten driver conversions —
declaring:

- `ToyHost`, mirroring the "Host shape" contract already documented at the top
  of `toy-shell.js` (canvas, ctx, getWidth/getHeight, obstacle queries, key/
  pointer registration, teardown).
- `ToyShellModule`, the typed surface of `buildToyShell`/`makeWallpaperHost`/
  `makeWindowedHost`.
- `ToyGameState`, a union of every field any game's `onState` callback ever
  publishes (score, lives, level, phase, direction, coveragePct — Chomp and
  Walls and Mines all care about different subsets, and that's fine — each
  `applyState` only reads the fields it needs).
- `ToyGameHandle` / `CreateGameFn`, the `destroy/restart/togglePause?` shape
  every game's `createGame()` returns.

Each `app.ts` imports the *untyped* module once (`import * as ToyShellRaw from
"../../lib/toy-shell.js"`) and casts it once at the top
(`const ToyShell = ToyShellRaw as unknown as ToyShellModule`). Same move for
`createGame`. Everything downstream — `host.getWidth()`, `game.togglePause?.()`
— is now real, checked TypeScript, and if `toy-shell.js`'s actual host shape
ever changes, all eight games get a compile error instead of a silent runtime
break.

The one thing that didn't fit the shared module: Tetris's `audio.js`
(FluidSynth + MIDI preload client). It's genuinely Tetris-specific, so it got
a four-method local interface (`preload/stop/toggle/isOn`) right there in
`tetris/app.ts` rather than polluting the shared seam with a one-off.

## The `mountWindow` return type gamble

The other seam every driver crosses is `mountWindow()` from `app-mount.js` —
also untyped, also async, and its actual return type is genuinely hard to
predict by reading the source (it threads through a dynamically-imported
`WindowSurface` class from a real `.ts` file, so TypeScript's cross-file
inference *might* resolve something concrete, or might collapse to `any`
depending on how many branches the function has). Rather than trying to prove
which one it is, every driver just does:

```ts
win = (await mountWindow({ ... })) as unknown as HTMLElement;
```

`as unknown as X` compiles regardless of what the source type turns out to be
— if it's `any`, the cast is a no-op; if it's some other structural type, the
`unknown` hop sidesteps an assignability argument neither of us needs to have.
`HTMLElement` already carries all the cb-window expandos (`setKeyHandler`,
`$root`, `classList`) via the global augmentation in `js/types/globals.d.ts`,
so nothing downstream needs another cast.

## What actually broke (nothing, but almost)

Zero surprises in the typecheck — all four gates (`lint`, `format:check`,
`typecheck`, `test`) passed on the first real run once the shared types module
existed. The closest thing to a snag was making sure `applyState`'s optional
chaining survived the port: the classic JS called `game?.togglePause()`
directly, but `togglePause` is now typed *optional* on `ToyGameHandle` (Mines
and Invaders don't have one), so every call site became `game?.togglePause?.()`
— a one-character diff per call site, easy to miss, caught immediately by
`strict: true`.

Playwright confirmed all eight games boot, paint a non-blank canvas, and
close cleanly with zero console errors. Three got a closer look — clicking
Snake's Pause button, pressing Space to flip Walls' ball direction, and
pressing P to pause Tetris — each verified against real toolbar-button text
changes, not just "didn't crash."

![Snake paused via the toolbar Pause button, HUD showing SCORE and the Resume label](./assets/toy-games-drivers/snake-paused.png)

![Walls mid-game after toggling ball direction with the DIR button](./assets/toy-games-drivers/walls-playing.png)

![Tetris paused via the P key, side panel and PAUSED overlay visible](./assets/toy-games-drivers/tetris-paused.png)

## Lessons

- **When eight files share a shape, the port isn't "convert eight files" —
  it's "extract the shape, then convert eight call sites."** The
  `toy-shell-types.ts` module is the actual deliverable; the eight `app.ts`
  files are thin consumers of it. If a ninth toy game ever ships, it inherits
  the types for free.
- **`as unknown as X` at an untyped-JS seam isn't a cop-out — it's the honest
  move when the source type is genuinely unknowable without running tsc and
  reading tea leaves.** Predicting it wrong costs a build failure; casting
  through `unknown` costs nothing and reads the same either way.
- **A game-specific untyped dependency (Tetris's `audio.js`) doesn't belong in
  the shared types module.** The bar for "shared" is "more than one caller,"
  not "feels type-worthy."
- **Optional method fields on a shared interface (`togglePause?`) surface real
  behavioral differences between games at compile time** — Mines and Invaders
  never had a pause button, and now the type system says so instead of a
  runtime `undefined is not a function`.
