// A Flash session on Linux: Ruffle is a program, in a process of its own
// (sdk/platform/native/linux/engine/flash). It has no network and no files;
// what a movie keeps it tells here.
import type { Canvas } from "../../../gui/toolkit.ts";
import { environmentOf } from "../../../gui/environment.ts";
import type { StartEngine } from "../../../platform/native/linux/engine/contract.ts";
import { base64ToBytes, bytesToBase64 } from "../../../std/internal/base64.ts";
import { bindEngineInput } from "../../internal/engine-input.ts";
import { showEngine } from "../../internal/engine-view.ts";
import type { FlashEngine, FlashLaunch, FlashSession } from "./engine.ts";
import { isSharedObjectValue, keptByMovies } from "./kept.ts";

const SAY = { kept: 0, movie: 1, playing: 2 } as const;
const HEAR = { keep: 0, forget: 1 } as const;
/** It draws no more than this (main.rs). */
const PIXELS = 2400 * 1800;

/** Where things are on this computer. */
export interface FlashPlaces {
  readonly start: StartEngine;
  /** The engines' programs. */
  readonly engines: string;
}

/** A name as the program reads it: how long it is, and it. */
export function sayName(name: string): Uint8Array {
  const letters = new TextEncoder().encode(name);
  const bytes = new Uint8Array(4 + letters.length);
  new DataView(bytes.buffer).setUint32(0, letters.length, true);
  bytes.set(letters, 4);
  return bytes;
}

/** A name, and what comes after it. */
export function hearName(bytes: Uint8Array<ArrayBuffer>): {
  name: string;
  rest: Uint8Array<ArrayBuffer>;
} {
  const end = 4 + new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(0, true);
  return { name: new TextDecoder().decode(bytes.subarray(4, end)), rest: bytes.subarray(end) };
}

async function start(
  places: FlashPlaces,
  canvas: Canvas,
  launch: FlashLaunch,
): Promise<FlashSession> {
  const { signal } = launch;
  const kept = await keptByMovies();
  signal.throwIfAborted();
  const scale = environmentOf(canvas).services.geometry.read().scale || 1;
  const view = showEngine(
    canvas,
    places.start,
    {
      program: `${places.engines}/flash`,
      words: [String(scale)],
      label: "Flash",
      pixels: PIXELS,
      own(kind, bytes) {
        const { name, rest } = hearName(bytes);
        if (kind === HEAR.keep) kept.keep(name, bytesToBase64(rest));
        else if (kind === HEAR.forget) kept.keep(name, null);
      },
    },
    launch.onFailure,
  );
  const { engine } = view;
  const release = bindEngineInput(canvas, view);
  let disposal: Promise<void> | null = null;
  const dispose = () =>
    (disposal ??= (async () => {
      signal.removeEventListener("abort", abort);
      release();
      // A movie keeps the last of it as it ends.
      await view.dispose();
      await kept.flush();
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  const load = () => {
    engine.say(SAY.movie, sayName(launch.name), launch.swf);
  };
  try {
    for (const [name, value] of kept.entries)
      if (isSharedObjectValue(value)) engine.say(SAY.kept, sayName(name), base64ToBytes(value));
    load();
    await view.ready;
    signal.throwIfAborted();
  } catch (error) {
    await dispose();
    throw error;
  }
  canvas.focus();
  const playing = (on: boolean) => () => {
    engine.say(SAY.playing, Uint8Array.of(on ? 1 : 0));
  };
  return { play: playing(true), pause: playing(false), rewind: load, dispose };
}

export const linuxFlash = (places: FlashPlaces): FlashEngine => ({
  start: (canvas, launch) => start(places, canvas, launch),
});
