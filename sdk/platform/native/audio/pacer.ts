// Pumps a native audio output on a timer while it has players, for a host
// whose run loop does not pump it every turn. The Bun desktop pumps from its
// 4 ms loop (scripts/native/desktop.ts); a standalone app's loop waits idle
// between input and frames (shell/platforms/macos-app/loop-pacing.ts), and
// an audio task renders only when pumped (tasks.ts keeps ~100 ms queued), so
// playback with no input or redraw would starve.
//
// A pump is a hand-off: SDL consumes on its own audio thread, the graph and
// decoder workers render, and the pump only asks them for the next block and
// queues what arrived. With no player the timer stops, so an idle app wakes
// for nothing.

/** The output's surface the pacer drives (createAudioOutput's). */
export interface PacedAudioOutput {
  pump(): void;
  whenBusy(callback: () => void): () => void;
  /** Its open players; 0 once every one has closed. */
  readonly resources: number;
  /** Bytes queued on all its streams. */
  readonly queuedBytes: number;
}

export interface AudioPacerOptions {
  /** How often it pumps while busy, ms. */
  readonly intervalMs?: number;
  readonly timers?: {
    setInterval(callback: () => void, ms: number): unknown;
    clearInterval(timer: unknown): void;
  };
  readonly now?: () => number;
  /** A pump that threw (the output is left running; the next pump tries again). */
  readonly onError?: (error: unknown) => void;
  /** Receives one `[audio-pace]` line a second while busy, and one when it
   *  goes idle: pumps, the longest gap between them (a main thread that
   *  stalled), and pumps that found nothing queued while players were open
   *  (a starving stream, or a clip's natural end). */
  readonly report?: (line: string) => void;
}

/** The default pump interval, ms: well inside a task's ~100 ms queue. */
export const AUDIO_PUMP_INTERVAL_MS = 10;

/** Pumps `output` every `intervalMs` while it has players; returns the stop. */
export function paceAudioOutput(
  output: PacedAudioOutput,
  options: AudioPacerOptions = {},
): () => void {
  const intervalMs = options.intervalMs ?? AUDIO_PUMP_INTERVAL_MS;
  const timers = options.timers ?? {
    setInterval: (callback: () => void, ms: number) => setInterval(callback, ms),
    clearInterval: (timer: unknown) => {
      clearInterval(timer as ReturnType<typeof setInterval>);
    },
  };
  const now = options.now ?? (() => performance.now());
  const report = options.report;
  let timer: unknown = null;
  let stopped = false;
  let window = { start: 0, pumps: 0, maxGap: 0, empty: 0 };
  let last = 0;
  const flush = (why: string) => {
    if (!report || !window.pumps) return;
    report(
      `[audio-pace] ${why} pumps=${String(window.pumps)} maxGapMs=${window.maxGap.toFixed(1)} ` +
        `emptyQueue=${String(window.empty)} queuedBytes=${String(output.queuedBytes)}`,
    );
  };
  const idle = () => {
    if (timer === null) return;
    timers.clearInterval(timer);
    timer = null;
    flush("idle");
  };
  const tick = () => {
    const at = now();
    if (report) {
      if (window.pumps) window.maxGap = Math.max(window.maxGap, at - last);
      window.pumps++;
      if (output.resources && output.queuedBytes === 0) window.empty++;
      if (at - window.start >= 1000) {
        flush("busy");
        window = { start: at, pumps: 0, maxGap: 0, empty: 0 };
      }
      last = at;
    }
    try {
      output.pump();
    } catch (error) {
      options.onError?.(error);
    }
    if (!output.resources) idle();
  };
  const busy = () => {
    if (stopped || timer !== null) return;
    window = { start: now(), pumps: 0, maxGap: 0, empty: 0 };
    timer = timers.setInterval(tick, intervalMs);
  };
  const unwatch = output.whenBusy(busy);
  if (output.resources) busy();
  return () => {
    if (stopped) return;
    stopped = true;
    unwatch();
    idle();
  };
}
