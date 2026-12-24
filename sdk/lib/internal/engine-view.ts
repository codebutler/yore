// An engine in a process of its own, on a Canvas: its pictures as large as
// they fit, its sound, and the size it has; and the controllers, for one that
// has a use for them. What the keyboard and the mouse are to it differs, and is
// its session's.
import type { Canvas } from "../../gui/toolkit.ts";
import { canvasBlitTarget } from "../../gui/canvas-surface.ts";
import { environmentOf } from "../../gui/environment.ts";
import type {
  EngineLaunch,
  EnginePad,
  EnginePicture,
  EngineProcess,
  StartEngine,
} from "../../platform/native/linux/engine/contract.ts";
import { gamepadSnapshots } from "../../platform/gamepads.ts";
import { createPcmStream, type PcmStream } from "../engine-worker.ts";

/** How often the controllers are looked at, ms. */
const PADS_EVERY = 8;
/** Sound begins with this much silence before it, so that a turn that is late
 *  is not heard, and what waits is dropped beyond the most, seconds. The
 *  engine's clock and the sound card's are never quite the same. */
const SOUND_AHEAD = 0.04;
const SOUND_MOST = 0.2;
/** Where there is no sound card, how often one is looked for, ms. */
const SOUND_AGAIN = 5000;

const BLACK = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) };

export interface EngineView {
  readonly engine: EngineProcess;
  /** Resolves once the engine runs; rejects with why it does not. */
  readonly ready: Promise<void>;
  setMuted(muted: boolean): void;
  /** Where a point of the canvas is in the picture, from 0 to 1. */
  place(x: number, y: number): { x: number; y: number };
  /** Ends the engine; resolves once it has. */
  readonly dispose: () => Promise<void>;
}

/** The largest place of a shape in a canvas. */
export function fitPicture(
  width: number,
  height: number,
  aspect: number,
): { left: number; top: number; width: number; height: number } {
  const wide = Math.min(width, Math.round(height * aspect));
  const high = Math.min(height, Math.round(wide / aspect));
  return {
    left: Math.floor((width - wide) / 2),
    top: Math.floor((height - high) / 2),
    width: Math.max(1, wide),
    height: Math.max(1, high),
  };
}

/** The controllers here, with `held` on the first. Its triggers are axes to
 *  the system and buttons to an engine. */
export function enginePads(held: number): EnginePad[] {
  const pads = gamepadSnapshots().map((pad) => {
    let buttons = pad.buttons.reduce((bits, down, at) => (down ? bits | (1 << at) : bits), 0);
    if ((pad.axes[4] ?? 0) > 0.5) buttons |= 1 << 6;
    if ((pad.axes[5] ?? 0) > 0.5) buttons |= 1 << 7;
    return { index: pad.index, buttons, axes: pad.axes };
  });
  if (!held) return pads;
  const first = pads.find((pad) => pad.index === 0);
  if (first) first.buttons |= held;
  else pads.push({ index: 0, buttons: held, axes: [] });
  return pads;
}

/** Tells an engine of the controllers here, until it is closed. */
export function bindEnginePads(engine: Pick<EngineProcess, "pads">): {
  /** Buttons held on player one's controller by other means, as bits. */
  hold(buttons: number): void;
  close(): void;
} {
  let held = 0;
  let told = "[]";
  const look = () => {
    const pads = enginePads(held);
    const now = JSON.stringify(pads);
    if (now === told) return;
    told = now;
    engine.pads(pads);
  };
  const looking = setInterval(look, PADS_EVERY);
  return {
    hold(buttons) {
      held = buttons;
      look();
    },
    close() {
      clearInterval(looking);
    },
  };
}

/** What an engine plays, as it says it. It goes on without where nothing can be
 *  heard: a computer may have no sound card, and a sound card may be taken away. */
export function createEngineSound(open: () => PcmStream = createPcmStream): {
  readonly play: (rate: number, channels: number, samples: Int16Array<ArrayBuffer>) => void;
  mute(muted: boolean): void;
  close(): void;
} {
  let muted = false;
  let closed = false;
  let pcm: { readonly stream: PcmStream; readonly rate: number; readonly channels: number } | null =
    null;
  let again = 0;
  const heard = (rate: number, channels: number, samples: Int16Array<ArrayBuffer>) => {
    if (pcm?.rate !== rate || pcm.channels !== channels) {
      pcm?.stream.close();
      pcm = null;
      pcm = { stream: open(), rate, channels };
    }
    const waits = pcm.stream.queuedFrames?.();
    if (waits !== undefined && waits > rate * SOUND_MOST) return;
    const silence = waits === 0 ? Math.round(rate * SOUND_AHEAD) : 0;
    const frames = samples.length / channels;
    pcm.stream.play(
      rate,
      Array.from({ length: channels }, (_, channel) => {
        const one = new Float32Array(silence + frames);
        for (let at = 0; at < frames; at++)
          one[silence + at] = (samples[at * channels + channel] ?? 0) / 32768;
        return one;
      }),
    );
  };
  return {
    play(rate, channels, samples) {
      // An engine says these itself, and may say anything.
      if (muted || closed || channels < 1 || channels > 8 || rate < 1000 || rate > 384_000) return;
      if (performance.now() < again) return;
      try {
        heard(rate, channels, samples);
      } catch (error) {
        if (!again) console.error("[engine] it plays without sound:", error);
        again = performance.now() + SOUND_AGAIN;
        pcm?.stream.close();
        pcm = null;
      }
    },
    mute(value) {
      muted = value;
    },
    close() {
      closed = true;
      pcm?.stream.close();
    },
  };
}

export function showEngine(
  canvas: Canvas,
  start: StartEngine,
  launch: Omit<EngineLaunch, "ready" | "picture" | "sound" | "ended">,
  /** It ended without being told to, once it ran. */
  onFailure: (message: string) => void,
): EngineView {
  const blit = canvasBlitTarget(canvas);
  const sound = createEngineSound();
  let shown: EnginePicture | null = null;
  let size = { width: 0, height: 0 };
  let place = { left: 0, top: 0, width: 1, height: 1 };
  let running = false;
  let disposed: Promise<void> | null = null;

  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
  const ready = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Its session may have gone before it asks.
  ready.catch(() => {});

  const draw = () => {
    if (!shown) return;
    const next = fitPicture(size.width, size.height, shown.aspect);
    if (
      next.left !== place.left ||
      next.top !== place.top ||
      next.width !== place.width ||
      next.height !== place.height
    ) {
      place = next;
      blit.blitPixels(BLACK, 0, 0, undefined, size);
    }
    blit.blitPixels(shown, place.left, place.top, undefined, place);
  };
  const resize = () => {
    const box = canvas.measureLayout();
    const scale = environmentOf(canvas).services.geometry.read().scale || 1;
    const next = {
      width: Math.max(1, Math.round(box.width * scale)),
      height: Math.max(1, Math.round(box.height * scale)),
    };
    if (next.width === size.width && next.height === size.height) return;
    size = next;
    place = { left: 0, top: 0, width: 0, height: 0 };
    canvas.backing(size.width, size.height);
    engine.size(size.width, size.height);
    draw();
  };

  const engine = start({
    ...launch,
    ready() {
      running = true;
      settle?.resolve();
    },
    picture(picture) {
      // The one before is kept until now, for a window that is resized.
      if (shown) engine.taken(shown);
      shown = picture;
      draw();
    },
    sound(rate, channels, samples) {
      sound.play(rate, channels, samples);
    },
    ended(trouble) {
      settle?.reject(new Error(trouble ?? "It was ended"));
      if (trouble !== null && running) onFailure(trouble);
    },
  });
  resize();
  canvas.onOwnResize(() => {
    if (!disposed) resize();
  });

  return {
    engine,
    ready,
    setMuted(value) {
      sound.mute(value);
    },
    place(x, y) {
      const box = canvas.measure();
      const scale = box.width ? size.width / box.width : 1;
      return {
        x: ((x - box.left) * scale - place.left) / place.width,
        y: ((y - box.top) * scale - place.top) / place.height,
      };
    },
    dispose: () =>
      (disposed ??= (async () => {
        sound.close();
        await engine.end();
        shown = null;
      })()),
  };
}
