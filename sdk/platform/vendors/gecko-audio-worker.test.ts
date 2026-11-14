import { expect, test } from "bun:test";
import { exposeGeckoAudioWindow, installGeckoAudioWorker } from "./gecko-audio-worker.ts";

function property(value: unknown, key: string): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    throw new Error(`Expected an object exposing ${key}`);
  return Reflect.get(value, key);
}
function construct(value: unknown, args: readonly unknown[] = []): unknown {
  if (typeof value !== "function") throw new Error("Expected the installed guest constructor");
  return Reflect.construct(value, args);
}
function invoke(owner: unknown, key: string, args: readonly unknown[] = []): unknown {
  const method = property(owner, key);
  if (typeof method !== "function") throw new Error(`Expected guest method ${key}`);
  return Reflect.apply(method, owner, args);
}
function isolatedGlobals(run: () => void): void {
  const names = ["AudioContext", "AudioWorkletNode", "window"] as const;
  const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  try {
    for (const name of names)
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: undefined,
      });
    run();
  } finally {
    names.forEach((name, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
}

test("worker audio preserves native constructors when a host already supplies them", () => {
  isolatedGlobals(() => {
    // Native constructors are opaque identities: the installer must not replace or instantiate them.
    // oxlint-disable-next-line typescript/no-extraneous-class
    const Context = class {};
    // oxlint-disable-next-line typescript/no-extraneous-class
    const Worklet = class {};
    Reflect.set(globalThis, "AudioContext", Context);
    Reflect.set(globalThis, "AudioWorkletNode", Worklet);
    const messages: unknown[] = [];
    installGeckoAudioWorker((message) => {
      messages.push(message);
    });
    expect(property(globalThis, "AudioContext")).toBe(Context);
    expect(property(globalThis, "AudioWorkletNode")).toBe(Worklet);
    expect(messages).toEqual([]);
  });
});

test("guest contexts and ports forward exact PCM-ring descriptors and close messages", () => {
  isolatedGlobals(() => {
    const messages: unknown[] = [];
    installGeckoAudioWorker((message) => {
      messages.push(message);
    });
    const context = construct(property(globalThis, "AudioContext"));
    expect(property(context, "sampleRate")).toBe(48000);
    expect(property(context, "state")).toBe("running");
    expect(
      invoke(property(context, "audioWorklet"), "addModule", ["unused-worklet.js"]),
    ).toBeInstanceOf(Promise);
    expect(invoke(context, "resume")).toBeInstanceOf(Promise);
    const options = {
      processorOptions: { ctrl: new SharedArrayBuffer(16), pcm: new SharedArrayBuffer(32) },
    };
    const node = construct(property(globalThis, "AudioWorkletNode"), [
      context,
      "host-audio-sink",
      options,
    ]);
    const next = construct(property(globalThis, "AudioWorkletNode"), [
      context,
      "other-backend",
      options,
    ]);
    const port = property(node, "port");
    const data = { sab: options.processorOptions.pcm, cap: 8, channels: 2 };
    invoke(node, "connect", [property(context, "destination")]);
    invoke(port, "postMessage", [data]);
    invoke(port, "close");
    invoke(node, "disconnect");
    expect(property(next, "id")).toBe(2);
    expect(messages).toEqual([
      { type: "audio-resume" },
      { type: "audio-node", id: 1, name: "host-audio-sink", rate: 48000, options },
      { type: "audio-node", id: 2, name: "other-backend", rate: 48000, options },
      { type: "audio-port", id: 1, data },
      { type: "audio-close", id: 1 },
      { type: "audio-close", id: 1 },
    ]);
    expect(property(messages[1], "options")).toBe(options);
    expect(property(messages[3], "data")).toBe(data);
    expect(invoke(context, "close")).toBeInstanceOf(Promise);
    expect(property(context, "state")).toBe("closed");
  });
});

test("late window exposure preserves an existing window and otherwise binds the real event owner", () => {
  isolatedGlobals(() => {
    installGeckoAudioWorker(() => {});
    const existing = {};
    Reflect.set(globalThis, "window", existing);
    exposeGeckoAudioWindow();
    expect(property(globalThis, "window")).toBe(existing);
    Reflect.set(globalThis, "window", undefined);
    exposeGeckoAudioWindow();
    const window = property(globalThis, "window");
    expect(property(window, "AudioContext")).toBe(property(globalThis, "AudioContext"));
    let calls = 0;
    const listener = () => {
      calls++;
    };
    invoke(window, "addEventListener", ["gecko-audio-owner-canary", listener]);
    try {
      globalThis.dispatchEvent(new Event("gecko-audio-owner-canary"));
      expect(calls).toBe(1);
    } finally {
      invoke(window, "removeEventListener", ["gecko-audio-owner-canary", listener]);
    }
    globalThis.dispatchEvent(new Event("gecko-audio-owner-canary"));
    expect(calls).toBe(1);
  });
});
