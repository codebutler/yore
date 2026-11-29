import { HybridBackend } from "./backend-hybrid.ts";
import { SoundfontBackend } from "./backend-soundfont.ts";
import { createModuleWorker } from "../../sdk/platform/make-worker.ts";
import { expect, test } from "bun:test";

// A single original C4 note, 480 ticks at 120 bpm. The bytes and parsed
// metadata describe the same song; this exercises the real shipped synths.
const midi = {
  duration: 0.5,
  durationTicks: 480,
  tracks: [
    {
      name: "Voice",
      channel: 0,
      instrument: { number: 0, name: "acoustic_grand_piano", percussion: false },
      notes: [{ time: 0, duration: 0.5, midi: 60, name: "C4", velocity: 1 }],
    },
  ],
};
const bytes = new Uint8Array([
  77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224, 77, 84, 114, 107, 0, 0, 0, 16, 0, 192, 0, 0,
  144, 60, 127, 131, 96, 128, 60, 0, 0, 255, 47, 0,
]).buffer;
for (const name of ["fluidsynth", "hybrid", "soundfont"]) {
  test.skipIf(name === "soundfont" && Bun.env.YORE_MIDI_SAMPLE_TESTS !== "1")(
    `real ${name} graph produces finite PCM and retires its worklets`,
    async () => {
      const worker = createModuleWorker(
        new URL("../../sdk/platform/native/audio/graph-worker.ts", import.meta.url),
      );
      let id = 0;
      const pending = new Map<
        number,
        { resolve(value: unknown): void; reject(error: unknown): void }
      >();
      worker.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data;
        if (
          typeof data !== "object" ||
          data === null ||
          !("id" in data) ||
          typeof data.id !== "number"
        )
          throw new TypeError("Audio graph reply requires its numeric request id");
        const owner = pending.get(data.id);
        pending.delete(data.id);
        if ("error" in data && data.error) owner?.reject(data.error);
        else owner?.resolve("result" in data ? data.result : undefined);
      };
      worker.onerror = (event) => {
        for (const owner of pending.values()) owner.reject(new Error(event.message));
        pending.clear();
      };
      const request = (operation: string, payload: object = {}): Promise<unknown> =>
        new Promise((resolve, reject) => {
          const key = ++id;
          pending.set(key, { resolve, reject });
          worker.postMessage({ id: key, operation, ...payload });
        });
      try {
        await request("open", {
          module: new URL("./backend-task.ts", import.meta.url).href,
          repository: new URL("../../", import.meta.url).href,
          options: { name, soundfont: "soundfonts/GeneralUser-GS.sf3" },
        });
        await request("call", { method: "load", args: [midi, bytes, "original-note.mid", [0]] });
        await request("call", { method: "play", args: [0] });
        let peak = 0;
        for (let i = 0; i < 24; i++) {
          const result = (await request("render")) as {
            channels: Float32Array[];
            snapshot: { cat: number[] };
          };
          for (const channel of result.channels) {
            for (const sample of channel) {
              if (!Number.isFinite(sample)) throw new Error("Nonfinite synth output");
              peak = Math.max(peak, Math.abs(sample));
            }
          }
          if (name === "hybrid") expect(result.snapshot.cat).toEqual([0]);
        }
        expect(peak).toBeGreaterThan(0.0001);
        const paused = (await request("call", { method: "pause", args: [] })) as {
          position: number;
        };
        await request("render");
        const still = (await request("call", { method: "pause", args: [] })) as {
          position: number;
        };
        expect(still.position).toBe(paused.position);
      } finally {
        try {
          await request("close");
        } finally {
          await worker.terminate();
        }
      }
    },
    30000,
  );
}

// Controller-only: no soundfont runtime, instrument sample or graph is opened.
test("SoundFont seek launches eagerly and reports the original resumed-play failure", async () => {
  let rejectPlay: (error: Error) => void = () => {
    throw new Error("Seek fixture was not initialized");
  };
  const completion = new Promise<void>((_resolve, reject) => {
    rejectPlay = reject;
  });
  const backend = new SoundfontBackend();
  const starts: { receiver: SoundfontBackend; seconds: number }[] = [];
  const errors: { receiver: SoundfontBackend; error: unknown }[] = [];
  backend.play = function (this: SoundfontBackend, seconds: number) {
    starts.push({ receiver: this, seconds });
    return completion;
  };
  backend.onError = function (this: SoundfontBackend, error: unknown) {
    errors.push({ receiver: this, error });
  };
  try {
    backend.playing = true;
    backend.seek(3.25);
    expect(starts).toEqual([{ receiver: backend, seconds: 3.25 }]);
    expect(errors).toEqual([]);
    const failure = new Error("original resumed-play failure");
    rejectPlay(failure);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.receiver).toBe(backend);
    expect(errors[0]?.error).toBe(failure);
  } finally {
    backend.dispose();
  }
});

// Exercises the real seek controller with the consumed worklet protocol only.
// No synthesizer runtime, soundfont asset or audio output is started.
test("Hybrid seek admits both players eagerly and late completion cannot resurrect disposal", async () => {
  let failMain: (error: Error) => void = () => {
    throw new Error("Main fixture was not initialized");
  };
  let finishCat: () => void = () => {
    throw new Error("Cat fixture was not initialized");
  };
  const main = new Promise<void>((_resolve, reject) => {
    failMain = reject;
  });
  const cat = new Promise<void>((resolve) => {
    finishCat = resolve;
  });
  const starts: [string, boolean][] = [];
  const pair = (name: string, completion: Promise<void>): NonNullable<HybridBackend["main"]> => {
    const node = { connect() {}, disconnect() {} };
    const synth: NonNullable<HybridBackend["main"]>["synth"] = {
      init() {},
      createAudioNode: () => node,
      loadSFont: () => Promise.resolve(),
      addSMFDataToPlayer: () => Promise.resolve(),
      playPlayer() {
        starts.push([name, this === synth]);
        return completion;
      },
      stopPlayer() {},
      resetPlayer() {},
      seekPlayer() {},
      midiControl() {},
      midiAllSoundsOff() {},
      midiAllNotesOff() {},
      close() {},
    };
    return { node, synth };
  };
  const backend = new HybridBackend();
  backend.main = pair("main", main);
  backend.cat = pair("cat", cat);
  backend.currentMidi = midi;
  backend.playing = true;
  const errors: unknown[] = [];
  backend.onError = (error) => {
    errors.push(error);
  };
  try {
    backend.seek(0.25);
    expect(starts).toEqual([
      ["main", true],
      ["cat", true],
    ]);
    expect(errors).toEqual([]);
    const failure = new Error("original hybrid seek failure");
    failMain(failure);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(errors).toEqual([failure]);
    expect(errors[0]).toBe(failure);
    backend.dispose();
    finishCat();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(backend.main).toBeNull();
    expect(backend.cat).toBeNull();
    expect(backend.playing).toBe(false);
  } finally {
    backend.dispose();
  }
});
