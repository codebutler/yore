// audio.ts — the worker half of Wine's audio bridge (issue #594 phase 3).
// Dedicated workers have no AudioContext, but the vendored wine-assembly
// audio code (host-imports' voice manager, the MIDI oscillator synth, beeps,
// PlaySound's decodeAudioData) only uses a narrow WebAudio slice — so the
// shim installs THIS proxy as the worker-global `AudioContext`. Every graph
// mutation (node create, param automation, connect, start/stop) serializes to
// a protocol AudioOp; the main-thread shell replays the ops against the real
// shared AudioContext, routed through Yore's master gain so system volume/mute
// apply. Buffers created worker-side (PCM decoded from guest memory) upload
// their channel data when first attached to a source; decodeAudioData round-
// trips the encoded bytes to main.
//
// Time: scheduling uses absolute AudioContext seconds, so the proxy estimates
// currentTime as (last synced ctxTime) + local elapsed — main pushes an
// audio-time sync after every applied batch and on a 1s cadence. Before the
// first sync the estimate is 0: past times clamp to "now" on the real
// context, so the first sound plays immediately rather than in the far
// future (the worker's own clock origin is unrelated to the context's).
//
// DOM-free (webworker lib, tsconfig.nodom.json) and bun-testable: everything
// flows through the injected `post` fn; timers/batching use queueMicrotask.

import type {
  AudioOp,
  AudioNodeKind,
  AudioParamMethod,
  AudioParamName,
  WorkerToMain,
} from "./protocol.ts";

type PostFn = (msg: WorkerToMain, transfer?: Transferable[]) => void;

export interface WorkerAudio {
  /** Install as the worker-global `AudioContext` (shim.ts). */
  AudioContextClass: new (opts?: { sampleRate?: number }) => unknown;
  /** Protocol reply handlers (guest-main dispatch). */
  onTime(ctxTime: number, state: "running" | "suspended"): void;
  onEnded(node: number): void;
  onDecoded(id: number, ok: boolean, duration: number): void;
}

export function createWorkerAudio(post: PostFn): WorkerAudio {
  let nextId = 1; // node + buffer id space; 0 = the main-side master gain
  let queue: AudioOp[] = [];
  let transfers: Transferable[] = [];
  let flushScheduled = false;

  // Clock: 0 until the first audio-time sync lands (see header).
  let synced = false;
  let baseCtxTime = 0;
  let baseAt = 0;
  let state: "running" | "suspended" = "suspended";

  const endedCbs = new Map<number, () => void>();
  const decodePending = new Map<
    number,
    { resolve: (buf: BufferProxy) => void; reject: (err: Error) => void }
  >();

  function op(o: AudioOp, t?: Transferable[]): void {
    queue.push(o);
    if (t) transfers.push(...t);
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        const ops = queue;
        const tr = transfers;
        queue = [];
        transfers = [];
        if (ops.length) post({ type: "audio-ops", ops }, tr);
      });
    }
  }

  function currentTime(): number {
    if (!synced) return 0;
    return baseCtxTime + (performance.now() - baseAt) / 1000;
  }

  class ParamProxy {
    private _value: number;
    constructor(
      private node: number,
      private name: AudioParamName,
      defaultValue: number,
    ) {
      this._value = defaultValue;
    }
    get value(): number {
      return this._value;
    }
    set value(v: number) {
      this._value = v;
      this.call("value", [v]);
    }
    setValueAtTime(v: number, t: number): void {
      this._value = v;
      this.call("setValueAtTime", [v, t]);
    }
    linearRampToValueAtTime(v: number, t: number): void {
      this._value = v;
      this.call("linearRampToValueAtTime", [v, t]);
    }
    exponentialRampToValueAtTime(v: number, t: number): void {
      this._value = v;
      this.call("exponentialRampToValueAtTime", [v, t]);
    }
    cancelScheduledValues(t: number): void {
      this.call("cancelScheduledValues", [t]);
    }
    private call(method: AudioParamMethod, args: number[]): void {
      op({ op: "param", id: this.node, param: this.name, method, args });
    }
  }

  class BufferProxy {
    readonly id: number;
    /** null for main-side (decoded) buffers — channel data never lived here. */
    private channels: Float32Array<ArrayBuffer>[] | null;
    private uploaded: boolean;
    readonly sampleRate: number;
    readonly length: number;
    readonly numberOfChannels: number;
    readonly duration: number;
    constructor(
      numberOfChannels: number,
      length: number,
      sampleRate: number,
      remote?: { id: number; duration: number },
    ) {
      this.id = remote ? remote.id : nextId++;
      this.numberOfChannels = numberOfChannels;
      this.length = length;
      this.sampleRate = sampleRate;
      this.duration = remote ? remote.duration : sampleRate > 0 ? length / sampleRate : 0;
      this.uploaded = !!remote;
      this.channels = remote
        ? null
        : Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    /** Main-side decoded buffer: only the duration is known worker-side. */
    static remote(id: number, duration: number): BufferProxy {
      return new BufferProxy(0, 0, 0, { id, duration });
    }
    getChannelData(ch: number): Float32Array<ArrayBuffer> {
      if (!this.channels || !this.channels[ch]) return new Float32Array(0);
      return this.channels[ch];
    }
    /** Ship channel data to main the first time a source uses this buffer. */
    ensureUploaded(): void {
      if (this.uploaded) return;
      this.uploaded = true;
      const channels = this.channels ?? [];
      this.channels = null; // buffers transfer (detach) — drop our refs
      op(
        { op: "buffer", id: this.id, rate: this.sampleRate, channels },
        channels.map((c) => c.buffer).filter((b): b is ArrayBuffer => b instanceof ArrayBuffer),
      );
    }
  }

  class NodeProxy {
    readonly id: number;
    constructor(kind: AudioNodeKind) {
      this.id = nextId++;
      op({ op: "node", id: this.id, kind });
    }
    connect(target: unknown): unknown {
      const t =
        target instanceof NodeProxy ? target.id : target instanceof DestinationProxy ? 0 : null;
      if (t !== null) op({ op: "connect", id: this.id, target: t });
      return target;
    }
    disconnect(): void {
      op({ op: "disconnect", id: this.id });
    }
    protected watchEnded(cb: (() => void) | null): void {
      if (!cb) {
        endedCbs.delete(this.id);
        return;
      }
      if (!endedCbs.has(this.id)) op({ op: "watch-ended", id: this.id });
      endedCbs.set(this.id, cb);
    }
  }

  class DestinationProxy {}

  class GainProxy extends NodeProxy {
    readonly gain: ParamProxy;
    constructor() {
      super("gain");
      this.gain = new ParamProxy(this.id, "gain", 1);
    }
  }

  class StereoPannerProxy extends NodeProxy {
    readonly pan: ParamProxy;
    constructor() {
      super("pan");
      this.pan = new ParamProxy(this.id, "pan", 0);
    }
  }

  class OscillatorProxy extends NodeProxy {
    readonly frequency: ParamProxy;
    private _type = "sine";
    constructor() {
      super("osc");
      this.frequency = new ParamProxy(this.id, "frequency", 440);
    }
    get type(): string {
      return this._type;
    }
    set type(v: string) {
      this._type = v;
      op({ op: "prop", id: this.id, prop: "type", value: v });
    }
    set onended(cb: (() => void) | null) {
      this.watchEnded(cb);
    }
    start(when?: number): void {
      op({ op: "start", id: this.id, when: when ?? null });
    }
    stop(when?: number): void {
      op({ op: "stop", id: this.id, when: when ?? null });
    }
  }

  class BufferSourceProxy extends NodeProxy {
    readonly playbackRate: ParamProxy;
    private _buffer: BufferProxy | null = null;
    private _loop = false;
    constructor() {
      super("src");
      this.playbackRate = new ParamProxy(this.id, "playbackRate", 1);
    }
    get buffer(): BufferProxy | null {
      return this._buffer;
    }
    set buffer(b: BufferProxy | null) {
      this._buffer = b;
      if (b) {
        b.ensureUploaded();
        op({ op: "srcbuf", id: this.id, buf: b.id });
      }
    }
    get loop(): boolean {
      return this._loop;
    }
    set loop(v: boolean) {
      this._loop = v;
      op({ op: "prop", id: this.id, prop: "loop", value: v });
    }
    set onended(cb: (() => void) | null) {
      this.watchEnded(cb);
    }
    start(when?: number): void {
      op({ op: "start", id: this.id, when: when ?? null });
    }
    stop(when?: number): void {
      op({ op: "stop", id: this.id, when: when ?? null });
    }
  }

  class AudioContextProxy {
    readonly sampleRate: number;
    readonly destination = new DestinationProxy();
    constructor(opts?: { sampleRate?: number }) {
      this.sampleRate = opts?.sampleRate ?? 44100;
    }
    get state(): string {
      return state;
    }
    get currentTime(): number {
      return currentTime();
    }
    resume(): Promise<void> {
      op({ op: "resume" });
      return Promise.resolve();
    }
    createGain(): GainProxy {
      return new GainProxy();
    }
    createStereoPanner(): StereoPannerProxy {
      return new StereoPannerProxy();
    }
    createOscillator(): OscillatorProxy {
      return new OscillatorProxy();
    }
    createBufferSource(): BufferSourceProxy {
      return new BufferSourceProxy();
    }
    createBuffer(channels: number, length: number, rate: number): BufferProxy {
      return new BufferProxy(channels, length, rate);
    }
    decodeAudioData(data: ArrayBuffer): Promise<BufferProxy> {
      const id = nextId++;
      // Copy — the caller's buffer often views guest memory it will reuse.
      const bytes = new Uint8Array(data.byteLength);
      bytes.set(new Uint8Array(data));
      return new Promise<BufferProxy>((resolve, reject) => {
        decodePending.set(id, { resolve, reject });
        post({ type: "audio-decode", id, bytes }, [bytes.buffer]);
      });
    }
  }

  return {
    AudioContextClass: AudioContextProxy as unknown as new (opts?: {
      sampleRate?: number;
    }) => unknown,
    onTime(ctxTime, st) {
      synced = true;
      baseCtxTime = ctxTime;
      baseAt = performance.now();
      state = st;
    },
    onEnded(node) {
      const cb = endedCbs.get(node);
      endedCbs.delete(node);
      if (cb) {
        try {
          cb();
        } catch {
          /* guest callback errors must not kill the message pump */
        }
      }
    },
    onDecoded(id, ok, duration) {
      const p = decodePending.get(id);
      decodePending.delete(id);
      if (!p) return;
      if (ok) p.resolve(BufferProxy.remote(id, duration));
      else p.reject(new Error("decodeAudioData failed"));
    },
  };
}
