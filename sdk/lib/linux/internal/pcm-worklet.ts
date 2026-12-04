// pcm-worklet.ts — AudioWorklet processor for the Linux guest's virtio-snd PCM
// stream (nix-wasm#145). The main-thread sink (guest-audio.ts) posts s16le
// interleaved chunks ({ type: "pcm", buf, channels, rate? }, transferred); this
// processor queues them and renders stereo output at the AudioContext rate
// with a linear-interpolating fractional cursor (guest rate → sampleRate resample —
// contexts commonly run at 44100). Mono chunks play on both channels.
//
// Bounded: at most MAX_BUFFERED_FRAMES are queued (~4s) — a guest outrunning
// real time (the device paces completions, so this only happens transiently)
// drops the excess loudly rather than buffering unbounded.
//
// This file is loaded with audioWorklet.addModule() (see
// sdk/platform/audio.ts's loadWorkletModule) — it runs in the
// AudioWorkletGlobalScope, not the page.

// The service worker transpiles it like any other module: a worklet's module
// requests go through the page's service worker.

// The worklet runtime's globals, declared at this module boundary: TypeScript's
// DOM library omits them, and declaring them ambiently would also expose them
// to every ordinary page module.
declare const AudioWorkletProcessor: new () => { readonly port: MessagePort };
declare function registerProcessor(
  name: string,
  ctor: new () => { process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean },
): void;
declare const sampleRate: number;

interface PcmChunk {
  rate: number;
  data: Int16Array;
  channels: number;
}

const GUEST_RATE = 48000;
const MAX_BUFFERED_FRAMES = GUEST_RATE * 4;

class GuestPcmProcessor extends AudioWorkletProcessor {
  queue: PcmChunk[] = [];
  queuedFrames = 0;
  cursor = 0; // fractional frame position within queue[0]

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<unknown>) => {
      const m = e.data;
      if (typeof m !== "object" || m === null || !("type" in m)) return;
      if (
        m.type === "pcm" &&
        "buf" in m &&
        (m.buf instanceof ArrayBuffer || m.buf instanceof SharedArrayBuffer)
      ) {
        const channels = "channels" in m && m.channels === 1 ? 1 : 2;
        const data = new Int16Array(m.buf);
        const frames = Math.floor(data.length / channels);
        if (this.queuedFrames + frames > MAX_BUFFERED_FRAMES) {
          console.warn("[guest-pcm] buffer full — dropping", frames, "frames");
          return;
        }
        const rate =
          "rate" in m && typeof m.rate === "number" && Number.isFinite(m.rate) && m.rate > 0
            ? m.rate
            : GUEST_RATE;
        this.queue.push({ data, channels, rate });
        this.queuedFrames += frames;
      } else if (m.type === "flush") {
        this.queue = [];
        this.queuedFrames = 0;
        this.cursor = 0;
      }
    };
  }

  /** Read (frame, ch) from the head chunk with linear interpolation. */
  _sample(chunk: PcmChunk, frame: number, frac: number, ch: number): number {
    const channels = chunk.channels;
    const frames = Math.floor(chunk.data.length / channels);
    const c = channels === 1 ? 0 : ch;
    // A short/empty chunk historically contributes NaN for a missing sample.
    const a = (chunk.data[frame * channels + c] ?? NaN) / 32768;
    // Interpolate within the chunk; hold flat at the boundary (event-sound
    // tolerance — a one-sample flat spot at a chunk seam is inaudible).
    const nf = frame + 1 < frames ? frame + 1 : frame;
    const b = (chunk.data[nf * channels + c] ?? NaN) / 32768;
    return a + (b - a) * frac;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    if (!left) return true;
    const right = out[1] ?? left;

    for (let i = 0; i < left.length; i++) {
      const head = this.queue[0];
      if (!head) {
        left[i] = 0;
        right[i] = 0;
        continue;
      }
      const frame = Math.floor(this.cursor);
      const frac = this.cursor - frame;
      left[i] = this._sample(head, frame, frac, 0);
      right[i] = this._sample(head, frame, frac, 1);
      this.cursor += head.rate / sampleRate;
      const headFrames = Math.floor(head.data.length / head.channels);
      if (this.cursor >= headFrames) {
        this.cursor -= headFrames;
        this.queuedFrames -= headFrames;
        this.queue.shift();
      }
    }
    return true; // keep alive — the guest may play again at any time
  }
}

registerProcessor("yore-guest-pcm", GuestPcmProcessor);

export {};
