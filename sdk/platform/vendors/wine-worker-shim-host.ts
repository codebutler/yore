// Platform-owned compatibility installation for the vendored Wine runtime.
// The worker-facing contract contains only semantic values and callbacks;
// native compatibility objects remain private to this adapter.

/* eslint-disable */
// @ts-nocheck — compatibility objects match the vendored classic scripts.

export interface WineAudioContextValue {}
export type WineAudioContextClass = new (opts?: {
  readonly sampleRate?: number;
}) => WineAudioContextValue;
export interface WineWorkerShimOpts {
  readonly storageSeed: Readonly<Record<string, string>>;
  readonly onStorageSet: (key: string, value: string | null) => void;
  readonly onOpenUrl: (url: string) => void;
  readonly audioContextClass: WineAudioContextClass;
}

const makeElementStub = () => ({
  style: {},
  click() {},
  remove() {},
  setAttribute() {},
  appendChild() {},
  href: "",
  download: "",
});

export function installWineWorkerShim(opts: WineWorkerShimOpts): void {
  const g = globalThis;
  g.window = globalThis;
  g.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  g.cancelAnimationFrame = (id) => clearTimeout(id);
  g.document = {
    getElementById: () => null,
    createElement(tag) {
      return String(tag).toLowerCase() === "canvas" ? new OffscreenCanvas(1, 1) : makeElementStub();
    },
    body: {
      appendChild() {},
      removeChild() {},
      classList: { add() {}, remove() {}, contains: () => false },
    },
    fonts: g.fonts ?? { load: async () => [], ready: Promise.resolve() },
    addEventListener() {},
    removeEventListener() {},
    getSelection: () => null,
  };

  const storage = {};
  for (const [key, value] of Object.entries(opts.storageSeed)) storage[key] = value;
  Object.defineProperty(storage, "getItem", {
    value: (key) => (typeof storage[key] === "string" ? storage[key] : null),
    enumerable: false,
  });
  Object.defineProperty(storage, "setItem", {
    value: (key, value) => {
      const text = String(value);
      storage[key] = text;
      opts.onStorageSet(key, text);
    },
    enumerable: false,
  });
  Object.defineProperty(storage, "removeItem", {
    value: (key) => {
      delete storage[key];
      opts.onStorageSet(key, null);
    },
    enumerable: false,
  });
  g.localStorage = storage;
  g.open = (url) => {
    opts.onOpenUrl(String(url));
    return null;
  };
  g.customElements = { define() {}, get: () => undefined };
  g.AudioContext = opts.audioContextClass;
}
