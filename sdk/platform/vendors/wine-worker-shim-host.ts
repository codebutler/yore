// Platform-owned compatibility installation for the vendored Wine runtime.
// The worker-facing contract contains only semantic values and callbacks;
// native compatibility objects remain private to this adapter.

export type WineAudioContextValue = object;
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
  // These are the guest's small compatibility capabilities, not a browser Window/Document.
  Object.assign(g, {
    window: g,
    requestAnimationFrame: (cb: (timestamp: number) => void) =>
      setTimeout(() => {
        cb(performance.now());
      }, 16),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => {
      clearTimeout(id);
    },
  });
  const fonts: unknown = Reflect.get(g, "fonts");
  Object.assign(g, {
    document: {
      getElementById: () => null,
      createElement(tag: unknown) {
        return String(tag).toLowerCase() === "canvas"
          ? new OffscreenCanvas(1, 1)
          : makeElementStub();
      },
      body: {
        appendChild() {},
        removeChild() {},
        classList: { add() {}, remove() {}, contains: () => false },
      },
      fonts: fonts ?? { load: () => Promise.resolve([]), ready: Promise.resolve() },
      addEventListener() {},
      removeEventListener() {},
      getSelection: () => null,
    },
  });

  const storage: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(opts.storageSeed)) storage[key] = value;
  Object.defineProperty(storage, "getItem", {
    value: (key: string) => {
      const value = storage[key];
      return typeof value === "string" ? value : null;
    },
    enumerable: false,
  });
  Object.defineProperty(storage, "setItem", {
    value: (key: string, value: unknown) => {
      const text = String(value);
      storage[key] = text;
      opts.onStorageSet(key, text);
    },
    enumerable: false,
  });
  Object.defineProperty(storage, "removeItem", {
    value: (key: string) => {
      Reflect.deleteProperty(storage, key);
      opts.onStorageSet(key, null);
    },
    enumerable: false,
  });
  Object.assign(g, { localStorage: storage });
  const open = (url: unknown) => {
    opts.onOpenUrl(String(url));
    return null;
  };
  Object.assign(g, {
    open,
    // A library may declare a custom element whenever customElements exists
    // (TinySynth's <webaudio-tinysynth>). Declaring one needs a base class;
    // define() then ignores it, since a worker has no document to put it in.
    customElements: { define() {}, get: () => undefined },
    HTMLElement: function HTMLElement() {},
    AudioContext: opts.audioContextClass,
  });
}
