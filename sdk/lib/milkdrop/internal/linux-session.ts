// A MilkDrop session on Linux: projectM is a program, in a process of its own
// (sdk/platform/native/linux/engine/milkdrop.c). It reads the presets, and says
// what is where in them.
import type { Canvas } from "../../../gui/toolkit.ts";
import { audioSampleRate } from "../../../platform/audio.ts";
import type { StartEngine } from "../../../platform/native/linux/engine/contract.ts";
import { showEngine } from "../../internal/engine-view.ts";
import { decodePackIndex, presetInfo, type IndexRow } from "../preset-pack.ts";
import { freshSamples } from "../protocol.ts";
import {
  abortError,
  MilkdropUnavailableError,
  type MilkdropEngine,
  type MilkdropOptions,
  type MilkdropSession,
} from "./engine.ts";

const SAY = { load: 0, sound: 1 } as const;
const HEAR = { index: 0, loaded: 1, rejected: 2 } as const;
/** It draws no more than this (milkdrop.c). */
const PIXELS = 1920 * 1200;

/** Where things are on this computer. */
export interface MilkdropPlaces {
  readonly start: StartEngine;
  /** The engines' programs. */
  readonly engines: string;
}

async function start(
  places: MilkdropPlaces,
  canvas: Canvas,
  options: MilkdropOptions,
): Promise<MilkdropSession> {
  const { signal } = options;
  signal.throwIfAborted();
  let presets: readonly IndexRow[] = [];
  let suspended = false;
  const loaded = new Set<(index: number) => void>();
  const failed = new Set<(index: number, reason: string) => void>();
  const errors = new Set<(error: Error) => void>();
  const {
    engine,
    ready,
    dispose: end,
  } = showEngine(
    canvas,
    places.start,
    {
      program: `${places.engines}/milkdrop`,
      words: [`${places.engines}/presets`],
      label: "MilkDrop",
      pixels: PIXELS,
      own(kind, bytes) {
        if (kind === HEAR.index) {
          presets = decodePackIndex(bytes).filter((row) => row.kind === "preset");
          return;
        }
        const index = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
        if (kind === HEAR.loaded) for (const fn of loaded) fn(index);
        else if (kind === HEAR.rejected)
          for (const fn of failed) fn(index, "projectM could not read the preset");
      },
    },
    (message) => {
      for (const fn of errors) fn(new Error(message));
      void dispose();
    },
  );
  let disposal: Promise<void> | null = null;
  const dispose = () =>
    (disposal ??= (async () => {
      signal.removeEventListener("abort", abort);
      loaded.clear();
      failed.clear();
      errors.clear();
      await end();
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await ready;
  } catch (error) {
    await dispose();
    if (signal.aborted) throw abortError(signal);
    throw new MilkdropUnavailableError(error instanceof Error ? error.message : String(error));
  }

  return {
    presets: presets.map(presetInfo),
    load(index, transition) {
      const row = presets[index];
      if (!row) {
        for (const fn of failed) fn(index, "there is no such preset");
        return;
      }
      const words = Uint32Array.of(index, row.offset, row.length, transition === "soft" ? 1 : 0);
      engine.say(SAY.load, new Uint8Array(words.buffer));
    },
    pushAudio(wave, dtSeconds) {
      if (suspended || disposal) return;
      const samples = freshSamples(wave, dtSeconds, audioSampleRate() || 48000);
      if (samples.length) engine.say(SAY.sound, samples);
    },
    // Its canvas says by itself how large it is.
    resize() {},
    suspend(on) {
      if (on === suspended) return;
      suspended = on;
      if (on) engine.pause();
      else engine.resume();
    },
    onPresetLoaded: (fn) => void loaded.add(fn),
    onPresetFailed: (fn) => void failed.add(fn),
    onError: (fn) => void errors.add(fn),
    dispose,
  };
}

export const linuxMilkdrop = (places: MilkdropPlaces): MilkdropEngine => ({
  start: (canvas, options) => start(places, canvas, options),
});
