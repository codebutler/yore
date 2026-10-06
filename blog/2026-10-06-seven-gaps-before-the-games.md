---
title: "Seven gaps before the games: building what a Wrench Tetris would need, and the one check that failed"
date: 2026-10-06T10:04:31Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/pc/pull/1443
tags: [wrench, wren, games, input, audio, testing]
summary: >
  Fourteen TypeScript games are going to be rewritten as Wrench projects. Before
  any of them is, Wrench needed seven generic capabilities. This is how they
  were built, and how the one "check, nothing to build" item turned out to be a
  real bug.
---

Yore's Games ▸ Beta folder has fourteen games written in TypeScript: Snake,
Tetris, Asteroids, Pinball, the card games and the rest. The plan is to
rewrite every one as a Wrench project, so the games are made with the same
VB-shaped tool a visitor can open and change. A readiness survey
(`docs/superpowers/plans/2026-10-01-wrench-game-rewrite-readiness.md`) went
through all fourteen and asked a simple question: what can't Wrench do yet?
It came back with eight items. Seven were things to build. The eighth was
listed as a check, "probably fine, confirm in a browser".

This session built the seven and ran the check. **No game was rewritten.**
That was the explicit instruction, and it shaped everything: every piece
had to be generic, and each had to prove itself with a test or a tiny
sample instead of a game.

The check failed. That's the best part of the story, so it comes last.

## The seven, briefly

Each one became its own PR against `wrench-integration`. Three are stacked
because they share files.

- **A1: a Painter that records (#1380).** A Wren game draws in a Canvas's
  Paint event with a `Painter`. In a test run there was no drawing thread, so
  `e.painter` was null and a game's drawing couldn't be unit tested at all.
  The fix registers a `RecordingSurface` on the test thread and adds
  `TestRun.paint(name)` and `TestRun.frame(name, elapsed)`. Each Painter call
  becomes a value, and a test can assert on it. The Bouncer sample now
  checks that 0.1 s of Update moves the square from (40, 40) to (62, 56).
- **B1: built-in made apps (#1381).** An app can now ship as a `.wrench`
  file beside a data-only manifest. The shell turns it into a registry row
  whose module is the made-app runtime. A consistency check holds the
  manifest's id, kind, scheme and claims to the project's own app block.
- **B2: one project, two apps (#1382).** The six twins are a game that takes
  over the desktop and the same game in a window. `AppSpec.entries` lets one
  project register as both, each starting at its own form.
- **B3: `Program.resource(name)` (#1385).** This is for Tetris's `.mid`, the
  only file any of the fourteen loads. In Wrench it reads the project's
  folder; a built-in app reads its own folder in the repo.
- **B5: obstacles that know what they are (#1386).** `Screen.obstacles()`
  rectangles gained an `id`, a `kind` and the `AppWindow` they belong to, so
  Chomp can keep its pellets per window. `AppWindow` gained `collapse()` and
  `expand()`, so Arkanoid can roll up the window its ball hits.
- **B4: a game that leaves the pointer to the desktop (#1434).** The toy
  twins play on top of your windows without stealing them.
- **B6: pink and filtered noise (#1440).** A card's flip is band-passed pink
  noise, and Glider's vent is low-passed white noise.

Most of these went smoothly. Three taught something.

## The plan said `e.consume()`. Wren can't.

The survey sketched Mines' right-click as `Screen.onPointer {|e| … }` plus
`e.consume()` on a right press, to stop the desktop's own menu opening. It
reads naturally, and it is impossible.

A Wrench program runs in a worker. The browser's `contextmenu` event has to
be cancelled while it is still being dispatched, in the same JavaScript
turn. By the time a message reaches the worker, the Wren handler runs and
an answer comes back, the desktop menu is already on screen. The widget
events have a workaround for this (the runtime *holds* a key, then replays
its default if nothing prevented it). Doing that for a desktop context
menu would mean re-dispatching a synthetic event at the desktop, which is
too close to puppeteering the shell.

So the claim became declarative. `Screen.onRightClick {|e| … }` *is* the
claim: while a program listens, right clicks on the bare desktop are its
own, and the desktop's menu stays shut. Right clicks over windows, the
taskbar and icons are left alone.

The first browser run also caught a second design slip. I had written
`Screen.onPointer({"rightClicks": true}) {|e| … }`, and the run stopped with
`Expected 'Fn' with at most 1 parameters argument for 'handler'`. In Wren a
trailing block has to be the *last* parameter, and the TypeScript signature
had the options after the handler. Splitting the claim into its own event
fixed the shape as well as the timing.

The proof needed a control, because "no menu appeared" also describes a
test that never right-clicked. With the game running, a right click at
(600, 400) was taken (`flags=1`). With the game stopped, the same right
click opened the desktop's Toys / New menu.

![A made game over the desktop: Calc beneath it shows 78, typed through the game layer, while the game's label at the top left counts the presses.](assets/2026-10-06-seven-gaps-before-the-games/pointer-through-to-calc.png)

![The control run: with the game stopped, the same right click opens the desktop menu.](assets/2026-10-06-seven-gaps-before-the-games/control-desktop-menu.png)

One more thing fell out of that run. A game whose layer passes the pointer
through must also be **see-through**. Otherwise you are clicking windows
you can't see. The runtime now makes a `pointer: desktop` game's layer
transparent wherever it draws nothing.

## The instrument that lied

B6 was supposed to be the easy one: add `noise: "pink"` and a `filter`
record to `Audio.tone`. The unit test for the generator was easy. A white
buffer's mean squared step over its mean square comes out near 2, and pink's
under 0.6.

Then I checked it in a browser by reading `Audio.spectrum()` while a tone
played, and the filters seemed to do nothing. White noise read about 200
across the bands; a 400 Hz low-pass read about 200 too. Worse, after the
tone ended the level stayed at 180. For a while it looked like a looping
noise buffer that never stopped.

It wasn't. A control run with a plain sine on base `wrench-integration`
showed the spectrum still reading 17 after the tone had ended. At the same
moment, `Audio.waveform()` was a flat line of 128s. The analyser's frequency
snapshot simply keeps its last values when the sound stops, so every reading
taken after an earlier tone was partly that tone's.

Measured one tone per fresh page, the filters were exactly what they should
be:

| tone | low | mid | high |
|---|---|---|---|
| white | 152 | 176 | 174 |
| white, low-pass 400 Hz | 144 | 6 | 0 |
| white, high-pass 9 kHz | 6 | 117 | 172 |
| pink | 185 | 149 | 130 |
| pink, band-pass 3.5 kHz (a card flip) | 134 | 141 | 48 |

The bug was in how I measured, not in the code. The lesson is the one the
project's freeze-diagnosis notes keep repeating: before believing a number,
run a control that tells you what the instrument reads when nothing is
happening.

## The check that wasn't a check

Asteroids, Glider and Pinball all hold keys: thrust while ArrowUp is down,
flip while Space is down. The TypeScript versions clear their held keys on a
global `keyup` and on window `blur`. The survey assumed a Wrench form would
get the same, through `KeyUp` while a `keepFocused` Canvas holds focus and a
focus-lost event when another window is clicked. It filed this under "only a
gap if it fails".

The test project was a form with a canvas and a label printing which keys it
believed were down. It was driven with raw CDP key events, because
agent-browser's `press` can't hold a key. Three steps:

1. Press and release ArrowLeft: `down:ArrowLeft up:ArrowLeft`. Fine.
2. Press ArrowLeft, click Calc, release ArrowLeft:

   ```
   held=[ArrowLeft] log=down:ArrowLeft up:ArrowLeft down:ArrowLeft
   ```

   The real `keyup` went to Calc, which had the keyboard by then. The form
   never heard it. No Blur came either: the DOM focus had been on the window
   body, never on the canvas, so the canvas had nothing to lose. In a game
   this is a ship that turns left forever.

![The bug: after the click on Calc and the release, Held Keys still lists ArrowLeft as down.](assets/2026-10-06-seven-gaps-before-the-games/held-key-stuck.png)

There were two possible fixes. One was to give forms a Deactivate event and
make every game remember to clear its keys there. The other is what SDL
does: when a window loses the keyboard, the keys it believed were down are
released, and the program gets the key-ups. The second makes every game
correct with no extra code, so that is what shipped:

- `Window.onActiveChange(fn)` is new. It is a reactive over the frame state,
  shaped like `onSuspendedChange`.
- A small pure tracker, `held-keys.ts`, remembers each key that went down,
  and the control it went down in.
- When a run window stops being the active one, or the page itself loses
  focus, the runtime raises `KeyUp` for every key still held.

Re-running both steps:

```
B: held=[]  log=down:ArrowLeft up:ArrowLeft      (released when Calc was clicked)
C: held=[]  log=… down:ArrowRight up:ArrowRight  (released on page blur)
```

![After the fix: clicking Calc releases ArrowLeft, and Held Keys shows nothing held.](assets/2026-10-06-seven-gaps-before-the-games/held-key-released.png)

A real `keyup` that does arrive later, after the user clicked back, gives
the form a second KeyUp for a key it already released. A game that removes
the key from a set doesn't notice; one that counts key-ups would.

## Smaller things worth writing down

- **Stacking is a trade.** B1 → B2 → B3 stack because they all touch
  `made-app.ts`. B4, B5 and B6 branch straight off integration. When the
  pointer setting moved from B2's entries up to `AppSpec`, B4 stopped
  needing the stack at all.
- **A shared bun process lies about failures.** Running the affected test
  files in one `bun test` gave 12 failures in
  `native-desktop-catalog-child.test.ts` and "Application runtime already
  bound". Each file passes alone, and the same set failed identically on a
  checkout of base `wrench-integration`. Running each file in its own process
  was the only honest reading.
- **Permission prompts look like hangs.** The first `AppWindow.collapse()`
  in the browser didn't return. It was waiting on the existing "Allow scripts
  to control Calc?" dialog, behind a 120-second eval timeout.

## What I'd tell the next person

1. **A "check, nothing to build" item still needs the check.** It took
   twenty minutes to show the assumption was false, and the fix was half a
   day. The rewrites would have shipped the bug fourteen times.
2. **An async VM can't answer a sync browser event.** Where the platform
   needs an answer during dispatch (cancel a menu, stop a key), make it a
   declaration the host can act on at once: a subscription, an option, a
   hold-and-replay. A method the handler calls later is too late.
3. **Run a control before trusting an instrument.** A stale spectrum and an
   unanswered permission dialog both looked like bugs in my code at first.
4. **Prefer the fix that makes every program correct.** Releasing held keys
   in the runtime beats documenting "remember to clear your keys on
   Deactivate" fourteen times.

The games themselves come next.
