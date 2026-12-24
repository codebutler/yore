import { expect, test } from "bun:test";
import { bindAudioTasks, type AudioTask } from "../../sdk/platform/audio-task.ts";
import { NoSoundOutputError } from "../../sdk/platform/audio-host.ts";
import { createBackend, playbackTrouble } from "./backend.ts";

test("a song that found no sound output plays when there is one", async () => {
  let running = false;
  const task: AudioTask = {
    onSnapshot: null,
    onError: null,
    queuedSeconds: 0,
    // The task answers for its graph; only the output is missing.
    call: <T>() => Promise.resolve({ position: 0, cat: [] } as T),
    cancelPending() {},
    setRunning(on) {
      running = on;
    },
    dispose: () => Promise.resolve(),
  };
  const unbind = bindAudioTasks(() => task);
  try {
    const backend = await createBackend("fluidsynth");
    const told: string[] = [];
    backend.onError = (error) => told.push(playbackTrouble(error));
    await backend.init();
    await backend.play(0);
    task.onError?.(new NoSoundOutputError());
    expect(told).toEqual(["This computer has no sound output"]);
    expect(backend.playing).toBe(false);
    // Amp asks both before it plays again.
    expect(backend.isReady()).toBe(true);
    expect(backend.getPositionSec()).toBe(0);
    running = false;
    await backend.play(0);
    expect([running, backend.playing]).toEqual([true, true]);
    await backend.dispose?.();
  } finally {
    unbind();
  }
});

test("another failure keeps its reason", () => {
  expect(playbackTrouble(new Error("bad file"))).toBe("Playback failed: bad file");
});
