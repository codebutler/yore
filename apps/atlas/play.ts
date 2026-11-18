// apps/atlas/play.ts
// Play on the Layers timeline (plan ruling 6): the cursor steps through the
// installed, current, routable editions of the shown map's detail in year
// order, each edition's route landing before the next. It is a VIEW, not an
// edit: nothing is written to the trip, nothing is installed, and when Play
// stops — by itself, by its button, or because the user did something — the
// map goes back to the year it started from. Pure and headless (fake timers
// and a fake `go` under `bun test`); view.ts wires it to the map, the
// directions and the stop triggers.

import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import { EDITIONS, type EditionDetail } from "./catalog.ts";
import type { DiscStatus } from "./layers.ts";
import type { PublishedLookup } from "./map-choice.ts";

/** How long Play holds each year once its route is on the map (ms). */
export const PLAY_BEAT_MS = 1500;

/** The Directions panel's note while Play shows `year`: in place of the
 *  trip's edition note, which describes the trip's map, not this one. */
export function playNote(year: number): string {
  return `Driving the ${String(year)} map — the trip keeps its own year.`;
}

/** Whether an edition can take part in Play: installed and current, routable
 *  (and its disc carries the routing data). The view supplies it. */
export type Playable = (id: string) => boolean;

/** The view's Playable over the disc statuses (disc-status.ts): installed
 *  and current, published, and not a disc built before routing. An
 *  unpublished row has nothing to install, so it never plays; a disc for it
 *  that is already on this desktop (state "current") counts as published
 *  (layers.ts `discPublished`) and plays. */
export function discPlayable(discs: {
  status(id: string): DiscStatus | null;
  readonly published: PublishedLookup;
}): Playable {
  return (id) =>
    discs.status(id)?.state === "current" &&
    discs.published(id) &&
    discs.status(id)?.directions !== false;
}

/** The years of the playable editions of `detail`, ascending. */
export function playableYears(current: Playable, detail: EditionDetail): number[] {
  return EDITIONS.filter((e) => e.routable && e.detail === detail && current(e.id))
    .map((e) => e.year)
    .sort((a, b) => a - b);
}

/**
 * The years Play steps through: the playable editions of `detail`, ascending.
 * From one of them (not the last) it starts after it — the map already shows
 * that year — else at the first.
 */
export function playYears(current: Playable, detail: EditionDetail, from: number): number[] {
  const years = playableYears(current, detail);
  const at = years.indexOf(from);
  return at >= 0 && at < years.length - 1 ? years.slice(at + 1) : years;
}

/** How a Play run ended. */
export type PlayEnd = "finished" | "stopped";

export interface Player {
  /** Stops at once: the step in flight is aborted, and no later step runs. */
  stop(): void;
  readonly playing: ReadSignal<boolean>;
  /** Settles once, when the last step's beat ends or on `stop()`. */
  readonly done: Promise<PlayEnd>;
}

export interface PlayerOptions {
  beatMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Runs `steps` one at a time, starting now: `go(year, signal)` resolves once
 * that year's route has landed or failed (a rejection counts as landed), then
 * Play holds the year `beatMs` before the next. `stop()` aborts the step in
 * flight (its signal) and ends the run.
 */
export function createPlayer(
  steps: readonly number[],
  go: (year: number, signal: AbortSignal) => Promise<void>,
  opts: PlayerOptions = {},
): Player {
  const beatMs = opts.beatMs ?? PLAY_BEAT_MS;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    opts.clearTimer ??
    ((h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    });
  const playing = signal(true);
  let running = true;
  const abort = new AbortController();
  let timer: unknown = null;
  let resolveDone: (end: PlayEnd) => void = () => {};
  const done = new Promise<PlayEnd>((resolve) => {
    resolveDone = resolve;
  });
  const end = (how: PlayEnd): void => {
    if (!running) return;
    running = false;
    playing.set(false);
    resolveDone(how);
  };

  const beat = (): Promise<void> =>
    new Promise((resolve) => {
      if (abort.signal.aborted) {
        resolve();
        return;
      }
      const onAbort = (): void => {
        if (timer !== null) clearTimer(timer);
        timer = null;
        resolve();
      };
      abort.signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimer(() => {
        timer = null;
        abort.signal.removeEventListener("abort", onAbort);
        resolve();
      }, beatMs);
    });

  // A function, not a narrowed field: stop() may run during any await.
  const stopped = (): boolean => abort.signal.aborted;
  void (async () => {
    for (const year of steps) {
      if (stopped()) return;
      try {
        await go(year, abort.signal);
      } catch {
        // A failed step is a step: its year has been seen.
      }
      if (stopped()) return;
      await beat();
    }
    end("finished");
  })();

  return {
    stop() {
      if (!running) return;
      abort.abort();
      end("stopped");
    },
    playing,
    done,
  };
}

/** Why Play was asked to stop: the user's own map change (or a quit) already
 *  puts up what should show, so those skip the restore. */
export type StopReason = "button" | "cursor" | "edit" | "choice" | "readOnly" | "quit";

export interface PlaybackDeps {
  /** The years to step through now (`playYears` for the shown detail, from
   *  the trip's year). */
  steps(): number[];
  /** Shows `year` (never installing, never writing) and resolves once its
   *  route has landed or failed, or when `signal` aborts. */
  go(year: number, signal: AbortSignal): Promise<void>;
  /** Puts the trip's own year back on the map. */
  restore(): void;
  player?: PlayerOptions;
  /** `[atlas-timeline]` tracing. */
  log?(...a: unknown[]): void;
}

export interface Playback {
  readonly playing: ReadSignal<boolean>;
  /** The year Play shows, or null when it is not playing: the cursor follows
   *  it while it plays, and its own year again afterwards. */
  readonly year: ReadSignal<number | null>;
  /** Starts Play (a no-op while it plays, or with nothing to step through). */
  start(): void;
  /** Stops Play; the map goes back to its start year unless `reason` is the
   *  user's own map change or a quit. A no-op when not playing. */
  stop(reason: StopReason): void;
}

export function createPlayback(deps: PlaybackDeps): Playback {
  const log = (...a: unknown[]): void => {
    deps.log?.(...a);
  };
  const playing = signal(false);
  const year = signal<number | null>(null);
  let player: Player | null = null;
  let restoreOnEnd = true;

  return {
    playing,
    year,
    start() {
      if (player) return;
      const steps = deps.steps();
      if (steps.length === 0) return;
      log("play", steps.join(" "));
      restoreOnEnd = true;
      const p = createPlayer(
        steps,
        async (y, signal) => {
          year.set(y);
          log("play step", y);
          await deps.go(y, signal);
        },
        deps.player,
      );
      player = p;
      playing.set(true);
      void p.done.then((how) => {
        if (player !== p) return;
        player = null;
        year.set(null);
        playing.set(false);
        log("play", how, restoreOnEnd ? "restore" : "no restore");
        if (restoreOnEnd) deps.restore();
      });
    },
    stop(reason) {
      if (!player) return;
      log("play stop", reason);
      restoreOnEnd = reason !== "choice" && reason !== "quit";
      // Stop now, synchronously: the cursor follows the user's input at once.
      const p = player;
      player = null;
      year.set(null);
      playing.set(false);
      p.stop();
      if (restoreOnEnd) deps.restore();
    },
  };
}

/** How long a swallowed key gesture may pause before its next input counts
 *  as a new gesture (a hold whose settle never comes must not eat the next). */
export const GESTURE_GAP_MS = 1000;

/** What moved the timeline's slider (the toolkit's `SliderCause`). */
export type CursorCause = "pointer" | "key" | "program";

export interface CursorGuard {
  /** The thumb moved: true when the cursor should follow. */
  input(year: number, cause: CursorCause): boolean;
  /** The thumb settled: true when the cursor should settle (commit). */
  settle(year: number, cause: CursorCause): boolean;
  /** Clears the gap timer (the panel is gone). */
  dispose(): void;
}

/**
 * Sits between the timeline's slider and the cursor while Play may run
 * (controller ruling, Task 8 fix round 1). Any user move stops Play, and the
 * map goes back to the trip's year. A POINTER gesture (a drag, a track
 * click) then goes on as the user's own: it ends at the absolute year they
 * released on, which settles through the normal path (one "Year" edit when
 * it differs). A KEY gesture is consumed whole — an arrow from Play's
 * transient year is ambiguous — so its moves and settle reach neither the
 * cursor nor the trip, and `reset` puts the thumb back on the cursor's year.
 */
export function createCursorGuard(
  play: Pick<Playback, "playing" | "stop">,
  reset: () => void,
  opts: Pick<PlayerOptions, "setTimer" | "clearTimer"> = {},
): CursorGuard {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    opts.clearTimer ??
    ((h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    });
  let swallowing = false;
  let timer: unknown = null;
  const clear = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const arm = (): void => {
    clear();
    timer = setTimer(() => {
      timer = null;
      swallowing = false;
    }, GESTURE_GAP_MS);
  };
  const end = (): void => {
    clear();
    swallowing = false;
    reset();
  };
  /** True when this report is consumed (it belongs to a key that stopped Play). */
  const consumed = (cause: CursorCause, settled: boolean): boolean => {
    if (swallowing) {
      if (cause !== "key") {
        // Another gesture (a pointer): the key's is over.
        clear();
        swallowing = false;
      } else {
        if (settled) end();
        else arm();
        return true;
      }
    }
    if (cause === "program" || !play.playing.get()) return false;
    play.stop("cursor");
    if (cause === "pointer") return false;
    if (settled) end();
    else {
      swallowing = true;
      arm();
    }
    return true;
  };
  return {
    input: (_year, cause) => !consumed(cause, false),
    settle: (_year, cause) => !consumed(cause, true),
    dispose: () => {
      clear();
      swallowing = false;
    },
  };
}
