// Read Directions Aloud: the words of one step (spokenStep, pure) and the
// reader that speaks a plan step by step (createReader). The reader takes its
// voice, steps and row selection as values, so it runs headless under
// bun test; view.ts hands it the user's own Voice (preferred voice and rate).

import { atIndex, must } from "./must.ts";
import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import { instructionText, type RowFacts } from "./instructions.ts";
import type { Step } from "./itinerary.ts";

const MI = 1609.344;
const POINT_KINDS = new Set<Step["kind"]>(["state", "stop", "overnight", "arrive"]);

/** A distance as it is said: whole miles from ten up, one decimal under,
 *  "less than a mile" under half a mile. */
export function spokenMiles(meters: number): string {
  const miles = meters / MI;
  if (miles < 0.5) return "less than a mile";
  if (miles < 9.95) {
    const t = Number(miles.toFixed(1));
    return t === 1 ? "1 mile" : `${String(t)} miles`;
  }
  return `${String(Math.round(miles))} miles`;
}

/** One step as speech: its instruction in spoken shield names, then how far. */
export function spokenStep(step: Step, facts?: RowFacts): string {
  const words = instructionText(step, facts);
  if (POINT_KINDS.has(step.kind) || step.legMeters <= 0) return words;
  return `${words} for ${spokenMiles(step.legMeters)}`;
}

/** The slice of a Voice the reader uses. */
export interface SpeechVoice {
  speak(text: string): Promise<boolean>;
  stop(): void;
}

export interface ReaderDeps {
  /** The steps now; read each time a reading starts. */
  steps(): readonly Step[];
  /** Made on the first reading, so a window that never reads makes none. */
  voice(): SpeechVoice;
  /** A row's facts (an overnight row's day and hours). */
  facts?(index: number): RowFacts | undefined;
  /** Called as each step starts. */
  select(index: number): void;
  /** Called when a reading starts (bring the Itinerary forward). */
  onStart?(): void;
  debug?(line: string): void;
}

export interface Reader {
  /** True while a reading is under way. */
  reading: ReadSignal<boolean>;
  start(): void;
  stop(): void;
  toggle(): void;
  dispose(): void;
}

export function createReader(deps: ReaderDeps): Reader {
  const reading = signal(false);
  let token = 0;
  let voice: SpeechVoice | null = null;
  const dbg = (line: string) => deps.debug?.(line);

  async function run(mine: number): Promise<void> {
    const steps = deps.steps();
    for (let i = 0; i < steps.length; i++) {
      if (mine !== token) return;
      deps.select(i);
      const text = spokenStep(atIndex(steps, i), deps.facts?.(i));
      dbg(`step ${String(i)}: ${text}`);
      try {
        await must(voice, "voice").speak(text);
      } catch (e) {
        dbg(`speak failed: ${String(e)}`);
        break;
      }
    }
    if (mine === token) finish();
  }

  function finish(): void {
    token++;
    reading.set(false);
    dbg("end");
  }

  const reader: Reader = {
    reading,
    start() {
      if (reading.get() || !deps.steps().length) return;
      voice ??= deps.voice();
      token++;
      reading.set(true);
      deps.onStart?.();
      dbg("start");
      void run(token);
    },
    stop() {
      if (!reading.get()) return;
      token++;
      reading.set(false);
      voice?.stop();
      dbg("stop");
    },
    toggle() {
      if (reading.get()) reader.stop();
      else reader.start();
    },
    dispose() {
      reader.stop();
    },
  };
  return reader;
}
