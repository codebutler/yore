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
      const worker = new Worker(
        new URL("../../sdk/platform/native/audio/graph-worker.ts", import.meta.url),
      );
      let id = 0;
      const pending = new Map<
        number,
        { resolve(value: unknown): void; reject(error: unknown): void }
      >();
      worker.onmessage = ({ data }) => {
        const owner = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) owner?.reject(data.error);
        else owner?.resolve(data.result);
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
          for (const channel of result.channels as Float32Array[]) {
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
