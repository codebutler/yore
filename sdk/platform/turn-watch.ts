// The turn watch: what one run-loop turn did, as counts and inclusive times.
//
//   localStorage["yore.turn.watch"] = "1"     // then reload (a browser host)
//   yoreTurnWatch.dump()                      // totals since the last reset
//   YORE_NATIVE_FRAME_PROFILE=1               // a native host: each pump's
//                                             // sample carries its `turn`
//
// Why it exists: a trackpad fling froze a standalone app for 100–300 ms a
// turn, and the frame profile said only "events". The watch splits that: how
// many wheel events a turn took and how far they asked to go, how far the
// scroller moved, how many tiles a windowed grid built, kept and disposed,
// and the time in each layer on the way down (the wheel's dispatch, the
// scroll handler, tile content, the renderer taking the kernel's patches,
// image and mask requests). Layout has its own watch (skia-flush-debug.ts)
// and the frame profile its phases; this one is the layers between them.
//
// Times are inclusive and nest: `wheel` holds `scroll`, which holds `tiles`
// and `tiles.make`; `apply` (the renderer taking patches) runs inside
// whichever of them flushed. Nothing here reads a host: a host that wants a
// turn's numbers takes them with `takeTurnWatch()` at the turn's end.

import { debugFlag } from "./perf-debug.ts";

const FLAG = "yore.turn.watch";

type Counts = Record<string, number>;

let forced = false;
let turn: Counts | null = null;
let totals: Counts | null = null;
let installed = false;

/** Turn the watch on for a host that drains it (a native frame profile). */
export function enableTurnWatch(): void {
  forced = true;
}

function install(): void {
  if (installed) return;
  installed = true;
  (globalThis as { yoreTurnWatch?: unknown }).yoreTurnWatch = {
    /** Totals since the last reset, times in ms. */
    dump: () => ({ ...totals }),
    reset: () => {
      totals = null;
    },
  };
}

function watching(): boolean {
  if (!forced && !debugFlag(FLAG)) return false;
  install();
  return true;
}

/** Whether the watch is on: guards work done only to feed it. */
export function turnWatching(): boolean {
  return watching();
}

/** Adds `amount` to the turn's count `name`. */
export function noteTurn(name: string, amount = 1): void {
  if (!watching()) return;
  turn ??= {};
  turn[name] = (turn[name] ?? 0) + amount;
  totals ??= {};
  totals[name] = (totals[name] ?? 0) + amount;
}

/** Runs `run`, adding its wall time (ms) to `<name>.ms` and one to `name`. */
export function timeTurn<T>(name: string, run: () => T): T {
  if (!watching()) return run();
  const started = performance.now();
  try {
    return run();
  } finally {
    noteTurn(name);
    noteTurn(`${name}.ms`, performance.now() - started);
  }
}

/** The counts since the last take (one turn's, for a host that takes them
 *  every turn), or null when nothing was counted. */
export function takeTurnWatch(): Counts | null {
  const taken = turn;
  turn = null;
  return taken;
}
