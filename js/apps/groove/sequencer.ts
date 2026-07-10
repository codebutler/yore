// Groove sequencer engine — the real-time transport, extracted from view.ts
// per the "views are UI-only" rule (.claude/rules/gui-apps.md). Steps are
// scheduled via the standard Chris-Wilson lookahead pattern so timing stays
// sample-accurate even when the main thread stutters: a setInterval runs
// every 25ms, looks 100ms ahead, and queues any step boundaries that fall
// inside that window at exact audioCtx.currentTime values. The scheduler
// therefore runs AHEAD of audible time — the playhead signal is derived from
// audioCtx.currentTime each animation frame so it tracks what the listener
// actually hears.
//
// Headless-importable per the bun-test rule: a bare `import` touches no
// audio, DOM, or timers — the pattern signals, voice library, and the
// js/audio.js seams are all injected through createSequencer(deps), and the
// engine only reaches them inside start/stop/toggleStepAudition.

import { signal, type ReadSignal } from "../../../sdk/gui/reactive.ts";
import { STEP_COUNT } from "./store.ts";

const LOOKAHEAD_MS = 25; // scheduler tick interval
const SCHEDULE_AHEAD_S = 0.1; // how far ahead we queue (100ms)

/** The slice of AudioContext the engine touches, typed structurally — the
 *  no-DOM gate's es2022+webworker lib has no Web Audio types. */
export interface SequencerAudioContext {
  currentTime: number;
  state: string;
  resume(): unknown;
}

/** One drum voice (js/apps/groove/drums.js shape): schedules its hit on the
 *  shared AudioContext at WebAudio time `when`. `dest` is the master gain
 *  node — opaque here, the engine only passes it through. */
export interface SequencerVoice {
  play(ctx: SequencerAudioContext, dest: unknown, when: number, vel: number): void;
}

export interface SequencerDeps {
  /** pattern[voice][step] cell on/off signals — read access only. */
  pattern: ReadSignal<boolean>[][];
  /** Voice library, index-aligned with the pattern rows. */
  voices: readonly SequencerVoice[];
  /** Current BPM (the owner keeps the mutable value). */
  getBpm(): number;
  /** js/audio.js seams, injected so a bare import stays headless. */
  ensureAudio(): void;
  getAudioCtx(): SequencerAudioContext;
  getMasterGain(): unknown;
}

export interface Sequencer {
  /** Transport running? */
  playing: ReadSignal<boolean>;
  /** Audible playhead column (-1 = stopped). */
  playhead: ReadSignal<number>;
  start(): void;
  /** Stop the transport (also the dispose path — clears both timers). */
  stop(): void;
  /** Cell-toggle audition: when a cell was just turned ON while the transport
   *  is stopped, play that voice immediately for instant feedback; while
   *  running, rely on the next step trigger instead. */
  toggleStepAudition(voice: number, on: boolean): void;
}

export function createSequencer(deps: SequencerDeps): Sequencer {
  const playing = signal(false);
  const currentStep = signal(-1); // audible playhead column (-1 = stopped)

  let nextNoteTime = 0;
  let schedStep = 0;
  let schedTimer: ReturnType<typeof setInterval> | null = null;
  let uiTimer: number | null = null;

  function secondsPerStep(): number {
    // 16th-notes: a quarter note is 60/BPM seconds; sixteenth = /4.
    return 60 / Math.max(1, deps.getBpm()) / 4;
  }

  function scheduleStep(step: number, when: number): void {
    const dest = deps.getMasterGain();
    const ctx = deps.getAudioCtx();
    for (let v = 0; v < deps.voices.length; v++) {
      if (deps.pattern[v][step].get()) deps.voices[v].play(ctx, dest, when, 1);
    }
  }

  function scheduler(): void {
    const ctx = deps.getAudioCtx();
    if (!ctx) return;
    const horizon = ctx.currentTime + SCHEDULE_AHEAD_S;
    while (nextNoteTime < horizon) {
      scheduleStep(schedStep, nextNoteTime);
      nextNoteTime += secondsPerStep();
      schedStep = (schedStep + 1) % STEP_COUNT;
    }
  }

  // The scheduler runs ahead of audible time. To paint the playhead in sync
  // with what the listener actually hears, derive the displayed step from
  // audioCtx.currentTime each animation frame.
  function startPlayheadLoop(): void {
    const startTime = nextNoteTime - secondsPerStep(); // step 0's audible moment
    const loop = () => {
      if (!playing.get()) return;
      const ctx = deps.getAudioCtx();
      const elapsed = ctx.currentTime - startTime;
      const stepIdx = Math.max(0, Math.floor(elapsed / secondsPerStep())) % STEP_COUNT;
      currentStep.set(stepIdx);
      uiTimer = requestAnimationFrame(loop);
    };
    uiTimer = requestAnimationFrame(loop);
  }

  function start(): void {
    deps.ensureAudio();
    const ctx = deps.getAudioCtx();
    if (ctx.state === "suspended") ctx.resume();
    playing.set(true);
    schedStep = 0;
    nextNoteTime = ctx.currentTime + 0.05;
    schedTimer = setInterval(scheduler, LOOKAHEAD_MS);
    startPlayheadLoop();
  }

  function stop(): void {
    playing.set(false);
    if (schedTimer) {
      clearInterval(schedTimer);
      schedTimer = null;
    }
    if (uiTimer != null) {
      cancelAnimationFrame(uiTimer);
      uiTimer = null;
    }
    currentStep.set(-1);
  }

  function toggleStepAudition(voice: number, on: boolean): void {
    // Audition the voice when turning it on — instant feedback while the
    // transport isn't running, otherwise rely on the next step trigger.
    if (on && !playing.get()) {
      deps.ensureAudio();
      const ctx = deps.getAudioCtx();
      deps.voices[voice].play(ctx, deps.getMasterGain(), ctx.currentTime, 1);
    }
  }

  return { playing, playhead: currentStep, start, stop, toggleStepAudition };
}
