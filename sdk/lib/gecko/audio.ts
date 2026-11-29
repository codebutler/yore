// Drain the two shared PCM ring formats used by the bundled Gecko backends.
// The page owns playback so the same stream reaches browser and native audio.
import { createPcmStream, primeAudioForGesture, type PcmStream } from "../../platform/audio.ts";
import { readLocalStorage } from "../../platform/storage.ts";

type Ring =
  | {
      kind: "cubeb";
      i32: Int32Array;
      f32: Float32Array;
      ring: number;
      cap: number;
      channels: number;
    }
  | { kind: "webcodecs"; ctrl: Int32Array; pcm: Float32Array };

interface Output {
  stream: PcmStream;
  rate: number;
  ring: Ring | null;
  lastPump: number;
  credit: number;
}

export class GeckoAudioOutput {
  readonly #outputs = new Map<number, Output>();
  readonly #timer: ReturnType<typeof setInterval>;
  #lastReport = performance.now();
  #frames = 0;
  #nonzero = 0;

  constructor() {
    this.#timer = setInterval(() => {
      this.#pump();
    }, 10);
  }

  message(data: Record<string, unknown>): void {
    const id = Number(data.id);
    if (data.type === "audio-resume") {
      primeAudioForGesture();
      return;
    }
    if (data.type === "audio-close") {
      this.#outputs.get(id)?.stream.close();
      this.#outputs.delete(id);
      return;
    }
    if (data.type === "audio-node") {
      const name = String(data.name);
      if (readLocalStorage("yore.gecko.audioDebug") === "1")
        console.debug("[gecko-audio] node", id, name);
      const output: Output = {
        stream: createPcmStream(),
        rate: Number(data.rate) || 48_000,
        ring: null,
        lastPump: performance.now(),
        credit: 0,
      };
      if (name === "host-audio-sink") {
        const options = data.options as
          | null
          | undefined
          | {
              processorOptions?: { ctrl?: SharedArrayBuffer; pcm?: SharedArrayBuffer };
            };
        const ctrl = options?.processorOptions?.ctrl;
        const pcm = options?.processorOptions?.pcm;
        if (ctrl instanceof SharedArrayBuffer && pcm instanceof SharedArrayBuffer)
          output.ring = {
            kind: "webcodecs",
            ctrl: new Int32Array(ctrl),
            pcm: new Float32Array(pcm),
          };
      }
      this.#outputs.set(id, output);
      return;
    }
    if (data.type === "audio-port") {
      const output = this.#outputs.get(id);
      if (!output) return;
      const message = data.data as {
        stop?: boolean;
        sab?: SharedArrayBuffer;
        ring?: number;
        cap?: number;
        channels?: number;
      };
      if (message.stop) {
        output.ring = null;
        output.credit = 0;
        return;
      }
      const { ring, cap, channels } = message;
      if (
        message.sab instanceof SharedArrayBuffer &&
        typeof ring === "number" &&
        typeof cap === "number" &&
        typeof channels === "number" &&
        Number.isInteger(message.ring) &&
        Number.isInteger(message.cap) &&
        Number.isInteger(message.channels) &&
        cap > 0 &&
        channels > 0
      )
        output.ring = {
          kind: "cubeb",
          i32: new Int32Array(message.sab),
          f32: new Float32Array(message.sab),
          ring,
          cap,
          channels,
        };
      output.lastPump = performance.now();
      output.credit = 0;
    }
  }

  #pump(): void {
    for (const output of this.#outputs.values()) {
      const ring = output.ring;
      if (!ring) continue;
      const now = performance.now();
      output.credit = Math.min(
        2048,
        output.credit + (output.rate * (now - output.lastPump)) / 1000,
      );
      output.lastPump = now;
      const cubeb = ring.kind === "cubeb";
      const ctrl = cubeb ? ring.i32 : ring.ctrl;
      if (!cubeb && Atomics.load(ctrl, 4) === 0) {
        output.credit = 0;
        continue;
      }
      const writeAt = cubeb ? ring.ring >>> 2 : 0;
      const readAt = cubeb ? (ring.ring + 4) >>> 2 : 1;
      const cap = cubeb ? ring.cap : Atomics.load(ctrl, 2);
      const channels = cubeb ? ring.channels : Atomics.load(ctrl, 3);
      if (cap < 1 || channels < 1 || channels > 8) continue;
      const write = Atomics.load(ctrl, writeAt);
      let read = Atomics.load(ctrl, readAt);
      const available = (write - read) >>> 0;
      if (available > cap) read = (write - cap) >>> 0;
      const frames = Math.min((write - read) >>> 0, Math.floor(output.credit), 2048);
      if (!frames) {
        if (available === 0) output.credit = 0;
        continue;
      }
      output.credit -= frames;
      const left = new Float32Array(frames);
      const right = new Float32Array(frames);
      const data = cubeb ? ring.f32 : ring.pcm;
      const base = cubeb ? (ring.ring + 8) >>> 2 : 0;
      for (let frame = 0; frame < frames; frame++) {
        const index = base + ((read + frame) % cap) * channels;
        left[frame] = data[index] ?? 0;
        right[frame] = data[index + (channels > 1 ? 1 : 0)] ?? 0;
        if (left[frame] || right[frame]) this.#nonzero++;
      }
      this.#frames += frames;
      Atomics.store(ctrl, readAt, (read + frames) >>> 0);
      output.stream.play(output.rate, [left, right]);
    }
    if (
      readLocalStorage("yore.gecko.audioDebug") === "1" &&
      performance.now() - this.#lastReport >= 1000
    ) {
      console.debug(
        "[gecko-audio] frames",
        this.#frames,
        "nonzero",
        this.#nonzero,
        "nodes",
        this.#outputs.size,
      );
      this.#frames = this.#nonzero = 0;
      this.#lastReport = performance.now();
    }
  }

  resume(): void {
    primeAudioForGesture();
  }

  close(): void {
    clearInterval(this.#timer);
    for (const output of this.#outputs.values()) output.stream.close();
    this.#outputs.clear();
  }
}
