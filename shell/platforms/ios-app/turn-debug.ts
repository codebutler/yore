// `YORE_IOS_TURN_DEBUG=<ms>`: one `[ios-turn]` line for each run-loop turn
// that took at least that long, split into the turn's own sections (input
// dispatch, the scheduler's frame, a redraw) with what the layers below
// counted while it ran: the turn watch (turn-watch.ts: wheel, scroll,
// layout and its phases, apply, image decodes, masks) and the phases of
// any Skia frame drawn in it (skia-performance.ts).
//
// Why it exists: a scrolled Help article took about a second to repaint on
// the iOS Simulator (#2905), and the loop trace only said that one turn was
// long. Pure: the host injects its clock, its log and the two takers.

export interface IosTurnFrame {
  readonly duration: number;
  readonly phases: Readonly<Record<string, { readonly duration: number }>>;
}

export interface IosTurnDebugOptions {
  /** A turn at least this long is logged, ms. */
  readonly thresholdMs: number;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** The turn watch's counts since the last take (`takeTurnWatch`). */
  readonly takeTurn: () => Record<string, number> | null;
  /** The Skia frames drawn since the last take, oldest first. */
  readonly takeFrames: () => readonly IosTurnFrame[];
}

export interface IosTurnDebug {
  /** Starts a turn. */
  begin(): void;
  /** Ends the section running since the last mark (or `begin`) as `name`. */
  mark(name: string): void;
  /** Ends the turn: logs it when it was long, and drops what was counted. */
  end(): void;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

export function createIosTurnDebug(options: IosTurnDebugOptions): IosTurnDebug {
  let started = 0;
  let last = 0;
  let sections: Record<string, number> = {};
  return {
    begin() {
      started = last = options.now();
      sections = {};
      // What ran between turns (a timer, a promise) is not this turn's.
      options.takeTurn();
      options.takeFrames();
    },
    mark(name) {
      const now = options.now();
      sections[name] = round((sections[name] ?? 0) + now - last);
      last = now;
    },
    end() {
      const ms = options.now() - started;
      const counted = options.takeTurn();
      const frames = options.takeFrames();
      if (ms < options.thresholdMs) return;
      const turn: Record<string, number> = {};
      for (const [key, value] of Object.entries(counted ?? {}))
        turn[key] = key.endsWith(".ms") ? round(value) : value;
      options.log(
        `[ios-turn] ${JSON.stringify({
          ms: round(ms),
          sections,
          turn,
          frames: frames.map((frame) => ({
            ms: round(frame.duration),
            ...Object.fromEntries(
              Object.entries(frame.phases).map(([phase, time]) => [phase, round(time.duration)]),
            ),
          })),
        })}`,
      );
    },
  };
}
