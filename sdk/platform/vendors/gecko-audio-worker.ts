// Gecko's bundled audio backends expect Web Audio on their Emscripten main
// thread. Surf puts that thread in a worker, where AudioContext is absent.
// Keep their shared PCM rings intact and send the ring descriptors to the
// page; the page's audio service drains them into the platform output.
// These constructors implement the guest's consumed ABI, not the full DOM
// AudioContext/AudioWorkletNode surface. Keep that distinction at the host seam.
interface GeckoAudioGlobals {
  AudioContext?: unknown;
  AudioWorkletNode?: unknown;
  window?: unknown;
}
const audioGlobals: GeckoAudioGlobals = globalThis;

export function installGeckoAudioWorker(emit: (message: unknown) => void): void {
  if (audioGlobals.AudioContext) return;
  let nextId = 1;
  class Context {
    readonly sampleRate = 48_000;
    readonly audioWorklet = { addModule: (_url: unknown) => Promise.resolve() };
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
      postMessage: (data: unknown) => {
        emit({ type: "audio-port", id: this.id, data });
      },
      close: () => {
        emit({ type: "audio-close", id: this.id });
      },
    };
    constructor(context: { readonly sampleRate: number }, name: string, options: unknown) {
      emit({ type: "audio-node", id: this.id, name, rate: context.sampleRate, options });
    }
    connect() {}
    disconnect() {
      emit({ type: "audio-close", id: this.id });
    }
  }
  audioGlobals.AudioContext = Context;
  audioGlobals.AudioWorkletNode = Node;
}

/** The WebCodecs backend checks window.AudioContext at playback time. Do not
 * set window before the Emscripten glue has detected its worker environment. */
export function exposeGeckoAudioWindow(): void {
  if (typeof audioGlobals.window !== "undefined") return;
  audioGlobals.window = {
    AudioContext: audioGlobals.AudioContext,
    addEventListener: globalThis.addEventListener.bind(globalThis),
    removeEventListener: globalThis.removeEventListener.bind(globalThis),
  };
}
