// apps/atlas/play.ts
// Play Years (the window's command, plan ruling 6): the map steps through the
// installed, current, routable editions of the shown map's detail in year
// order, each edition's route landing before the next. It is a VIEW, not an
// edit: nothing is written to the trip, nothing is installed, and when Play
// stops — by itself, by its command, or because the user did something — the
// map goes back to the year it started from. Pure and headless (fake timers
// and a fake `go` under `bun test`); view.ts wires it to the map, the
// directions and the stop triggers.

import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import { ALL_EDITIONS, type AtlasRegion, type EditionDetail } from "./catalog.ts";
import type { DiscStatus } from "./layers.ts";
import type { PublishedLookup } from "./map-choice.ts";
import { HISTORY_YEARS } from "./map-picker.ts";

/** How long Play holds each year once its route is on the map (ms). */
export const PLAY_BEAT_MS = 1500;

/** The Directions panel's note while Play shows `year`: in place of the
 *  trip's edition note, which describes the trip's map, not this one. */
export function playNote(year: number, historyOnly = false): string {
  return historyOnly
    ? `Showing ${String(year)} history — the trip keeps its own year.`
    : `Driving the ${String(year)} map — the trip keeps its own year.`;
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
export function playableYears(
  current: Playable,
  detail: EditionDetail,
  region?: AtlasRegion,
): number[] {
  return ALL_EDITIONS.filter(
    (e) => e.region === region && e.routable && e.detail === detail && current(e.id),
  )
    .map((e) => e.year)
    .sort((a, b) => a - b);
}

/**
 * The years Play steps through: the playable editions of `detail`, ascending.
 * From one of them (not the last) it starts after it — the map already shows
 * that year — else at the first.
 */
export function playYears(
  current: Playable,
  detail: EditionDetail,
  from: number,
  region?: AtlasRegion,
): number[] {
  const years = playableYears(current, detail, region);
  const at = years.indexOf(from);
  return at >= 0 && at < years.length - 1 ? years.slice(at + 1) : years;
}

/**
 * Pre-1980 US decades for History-only playback: steps forward past `from`,
 * wrapping to the full `HISTORY_YEARS` sweep when already at or past 1970.
 */
export function historyPlayYears(
  historyInstalled: boolean,
  from: number,
  region?: AtlasRegion,
): number[] {
  if (!historyInstalled || region !== undefined) return [];
  const after = HISTORY_YEARS.filter((y) => y > from);
  return after.length > 0 ? after : [...HISTORY_YEARS];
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
export type StopReason = "button" | "edit" | "choice" | "readOnly" | "quit";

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

/** What Play Years needs to know to say whether it can start. */
export interface PlayGate {
  /** The trip may be edited (a read-only trip keeps its map). */
  readonly editable: boolean;
  /** The map is a year's (Play steps years, not Built-in or Detailed). */
  readonly byYear: boolean;
  /** Directions have been asked for. */
  readonly started: boolean;
  /** The directions request's kind ("ready", "blocked", …). */
  readonly request: string;
  /** How many editions of the shown detail could play. */
  readonly playable: number;
  /** Pre-1980 US map with no road edition: Play steps through History overlays instead of routes. */
  readonly preRoad?: boolean;
  /** History overlay is installed and provides years to step through in pre-road mode. */
  readonly historyPlay?: boolean;
}

/** Why Play Years cannot start now, or null when it can. */
export function playBlockedReason(g: PlayGate): string | null {
  if (!g.editable) return "This trip is read-only";
  if (!g.byYear) return "Choose a year's map first";
  if (g.preRoad) return g.historyPlay ? null : "Install History in Layers first";
  if (!g.started) return "Get directions first";
  if (g.request === "blocked") return "Some stops aren't on this map";
  if (g.request !== "ready") return "Get directions first";
  if (g.playable < 2) return "Install a second edition first";
  return null;
}
