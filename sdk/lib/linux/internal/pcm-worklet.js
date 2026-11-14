// pcm-worklet.js — AudioWorklet processor for the Linux guest's virtio-snd PCM
// stream (nix-wasm#145). The main-thread sink (guest-audio.js) posts s16le
// interleaved 48kHz chunks ({ type: "pcm", buf, channels }, transferred); this
// processor queues them and renders stereo output at the AudioContext rate
// with a linear-interpolating fractional cursor (48000 → sampleRate resample —
// contexts commonly run at 44100). Mono chunks play on both channels.
//
// Bounded: at most MAX_BUFFERED_FRAMES are queued (~4s) — a guest outrunning
// real time (the device paces completions, so this only happens transiently)
// drops the excess loudly rather than buffering unbounded.
//
// This file is loaded with audioWorklet.addModule() (see
// sdk/platform/audio.ts's loadWorkletModule) — it runs in the
// AudioWorkletGlobalScope, not the page.

// Type the worklet runtime at this module boundary. TypeScript's DOM library
// omits these globals, but making them ambient would also expose them to every
// ordinary page module.
const workletScope = /** @type {{
 * AudioWorkletProcessor: new () => { port: MessagePort },
 * registerProcessor: (name: string, ctor: new () => { process(inputs:Float32Array[][],outputs:Float32Array[][]): boolean }) => void,
 * sampleRate: number,
 * }} */ (/** @type {unknown} */ (globalThis));

const GUEST_RATE = 48000;
const MAX_BUFFERED_FRAMES = GUEST_RATE * 4;

class GuestPcmProcessor extends workletScope.AudioWorkletProcessor {
  constructor() {
    super();
    /** @type {{ data: Int16Array, channels: number }[]} */
    this.queue = [];
    this.queuedFrames = 0;
    this.cursor = 0; // fractional frame position within queue[0]
    this.port.onmessage = (e) => {
      /** @type {unknown} */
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
        this.queue.push({ data, channels });
        this.queuedFrames += frames;
      } else if (m.type === "flush") {
        this.queue = [];
        this.queuedFrames = 0;
        this.cursor = 0;
      }
    };
  }

  /** Read (frame, ch) from the head chunk with linear interpolation.
   * @param {{data:Int16Array,channels:number}} chunk
   * @param {number} frame
   * @param {number} frac
   * @param {number} ch
   */
  _sample(chunk, frame, frac, ch) {
    const channels = chunk.channels;
    const frames = Math.floor(chunk.data.length / channels);
    const c = channels === 1 ? 0 : ch;
    const a = chunk.data[frame * channels + c] / 32768;
    // Interpolate within the chunk; hold flat at the boundary (event-sound
    // tolerance — a one-sample flat spot at a chunk seam is inaudible).
    const nf = frame + 1 < frames ? frame + 1 : frame;
    const b = chunk.data[nf * channels + c] / 32768;
    return a + (b - a) * frac;
  }

  /** @param {Float32Array[][]} _inputs
   * @param {Float32Array[][]} outputs */
  process(_inputs, outputs) {
    const out = outputs[0];
    const left = out[0];
    const right = out.length > 1 ? out[1] : out[0];
    const step = GUEST_RATE / workletScope.sampleRate;
    for (let i = 0; i < left.length; i++) {
      const head = this.queue.at(0);
      if (!head) {
        left[i] = 0;
        right[i] = 0;
        continue;
      }
      const frame = Math.floor(this.cursor);
      const frac = this.cursor - frame;
      left[i] = this._sample(head, frame, frac, 0);
      right[i] = this._sample(head, frame, frac, 1);
      this.cursor += step;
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

workletScope.registerProcessor("yore-guest-pcm", GuestPcmProcessor);
