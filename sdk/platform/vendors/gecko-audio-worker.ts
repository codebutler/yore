// Gecko's bundled audio backends expect Web Audio on their Emscripten main
// thread. Surf puts that thread in a worker, where AudioContext is absent.
// Keep their shared PCM rings intact and send the ring descriptors to the
// page; the page's audio service drains them into the platform output.
/* eslint-disable */
// @ts-nocheck — emulates the small Web Audio surface in the Gecko vendor ABI.

export function installGeckoAudioWorker(emit: (message: unknown) => void): void {
  if (globalThis.AudioContext) return;
  let nextId = 1;
  class Context {
    readonly sampleRate = 48_000;
    readonly audioWorklet = { addModule: async (_url) => {} };
    readonly destination = {};
    state = "running";
    resume() {
      emit({ type: "audio-resume" });
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
  }
  class Node {
    readonly id = nextId++;
    readonly port = {
      postMessage: (data) => emit({ type: "audio-port", id: this.id, data }),
      close: () => emit({ type: "audio-close", id: this.id }),
    };
    constructor(context, name, options) {
      emit({ type: "audio-node", id: this.id, name, rate: context.sampleRate, options });
    }
    connect() {}
    disconnect() {
      emit({ type: "audio-close", id: this.id });
    }
  }
  globalThis.AudioContext = Context;
  globalThis.AudioWorkletNode = Node;
}

/** The WebCodecs backend checks window.AudioContext at playback time. Do not
 * set window before the Emscripten glue has detected its worker environment. */
export function exposeGeckoAudioWindow(): void {
  if (typeof globalThis.window !== "undefined") return;
  globalThis.window = {
    AudioContext: globalThis.AudioContext,
    addEventListener: globalThis.addEventListener.bind(globalThis),
    removeEventListener: globalThis.removeEventListener.bind(globalThis),
  };
}
