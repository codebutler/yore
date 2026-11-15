import { requiredValue as checkedInvariant } from "../required-value.ts";
// An AudioContext for a worker guest that schedules decoded buffers (what
// Emscripten's OpenAL does: queue AudioBuffers on buffer sources, back to
// back, against `currentTime`). A worker has no AudioContext, and the native
// host has no Web Audio on the page either, so each started source's samples
// leave as plain PCM in start order; the page plays them gaplessly with
// `createPcmStream`. The clock runs in real time, so the guest's own queue
// accounting (how much is still pending) stays honest.
//
// The subset: createBuffer/createBufferSource/createGain/createPanner and
// destination. Gain is applied (source gain × each gain node it is connected
// through, as values at start time); panning, playback rate and looping are
// not, and say so by throwing where a guest asks for something it cannot get.

export interface ScheduledAudioOptions {
  /** One started buffer's samples, per channel, at `sampleRate`. */
  onPcm(sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void;
}

class Param {
  constructor(public value: number) {}
  setValueAtTime(value: number) {
    this.value = value;
  }
  linearRampToValueAtTime(value: number) {
    this.value = value;
  }
  exponentialRampToValueAtTime(value: number) {
    this.value = value;
  }
  setTargetAtTime(value: number) {
    this.value = value;
  }
  cancelScheduledValues() {}
}

class Node {
  output: Node | null = null;
  connect(target: Node) {
    this.output = target;
    return target;
  }
  disconnect() {
    this.output = null;
  }
  /** The product of the gains from here to the destination; 0 if unconnected. */
  level(): number {
    let level = 1;
    // This cursor traverses the connected node chain; it does not capture a callback receiver.
    // oxlint-disable-next-line typescript/no-this-alias
    for (let node: Node | null = this; node; node = node.output) {
      if (node instanceof Destination) return level;
      if (node instanceof Gain) level *= node.gain.value;
    }
    return 0;
  }
}
class Destination extends Node {
  readonly maxChannelCount = 2;
  channelCount = 2;
}
class Gain extends Node {
  readonly gain = new Param(1);
}
/** Spatial positioning is not rendered: a panner passes its input through. */
class Panner extends Node {
  panningModel = "equalpower";
  distanceModel = "inverse";
  refDistance = 1;
  maxDistance = 10000;
  rolloffFactor = 1;
  coneInnerAngle = 360;
  coneOuterAngle = 360;
  coneOuterGain = 0;
  readonly positionX = new Param(0);
  readonly positionY = new Param(0);
  readonly positionZ = new Param(0);
  readonly orientationX = new Param(1);
  readonly orientationY = new Param(0);
  readonly orientationZ = new Param(0);
  setPosition() {}
  setOrientation() {}
  setVelocity() {}
}

class Buffer {
  readonly #channels: Float32Array<ArrayBuffer>[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.#channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData(channel: number) {
    const value = this.#channels[channel];
    if (!value) throw new RangeError("Audio channel is out of range");
    return value;
  }
  copyToChannel(source: Float32Array, channel: number, offset = 0) {
    this.getChannelData(channel).set(source, offset);
  }
  copyFromChannel(target: Float32Array, channel: number, offset = 0) {
    target.set(this.getChannelData(channel).subarray(offset, offset + target.length));
  }
}

export function createScheduledAudioContextClass(options: ScheduledAudioOptions) {
  const origin = performance.now();
  return class ScheduledAudioContext extends EventTarget {
    readonly destination = new Destination();
    readonly listener = {
      positionX: new Param(0),
      positionY: new Param(0),
      positionZ: new Param(0),
      forwardX: new Param(0),
      forwardY: new Param(0),
      forwardZ: new Param(-1),
      upX: new Param(0),
      upY: new Param(1),
      upZ: new Param(0),
      setPosition() {},
      setOrientation() {},
    };
    readonly sampleRate: number;
    state = "running";
    onstatechange: ((event: Event) => void) | null = null;
    constructor(settings?: { sampleRate?: number }) {
      super();
      this.sampleRate = settings?.sampleRate ?? 48000;
    }
    get currentTime() {
      return (performance.now() - origin) / 1000;
    }
    resume() {
      return Promise.resolve();
    }
    suspend() {
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
    createGain() {
      return new Gain();
    }
    createPanner() {
      return new Panner();
    }
    createBuffer(channels: number, length: number, sampleRate: number) {
      return new Buffer(channels, length, sampleRate);
    }
    createBufferSource() {
      const currentTime = () => this.currentTime;
      class Source extends Node {
        buffer: Buffer | null = null;
        readonly playbackRate = new Param(1);
        loop = false;
        onended: (() => void) | null = null;
        #timer: ReturnType<typeof setTimeout> | undefined;
        start(when = 0, offset = 0) {
          const buffer = this.buffer;
          if (!buffer) return;
          if (this.loop) throw new Error("scheduled audio: looping sources are not supported");
          const level = this.level();
          const first = Math.max(0, Math.floor(offset * buffer.sampleRate));
          const channels = [];
          for (let c = 0; c < buffer.numberOfChannels; c++) {
            const data = buffer.getChannelData(c).slice(first);
            if (level !== 1)
              for (let i = 0; i < data.length; i++)
                data[i] = checkedInvariant(data[i], "Audio sample") * level;
            channels.push(data);
          }
          if (channels[0]?.length) options.onPcm(buffer.sampleRate, channels);
          const ends = Math.max(when, currentTime()) + (buffer.length - first) / buffer.sampleRate;
          this.#timer = setTimeout(
            () => {
              this.onended?.();
            },
            Math.max(0, (ends - currentTime()) * 1000),
          );
        }
        stop() {
          clearTimeout(this.#timer);
        }
      }
      return new Source();
    }
  };
}
