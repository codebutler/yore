// The standalone app's sound: the bindings that play through its output.
// Amp's MIDI and WAV once said "unavailable: audio asset reader" in a
// packaged app, because nothing bound the audio seams there.

import { afterEach, expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import {
  createAudioOutput,
  type AudioDriver,
} from "../../../../sdk/platform/native/audio/output.ts";
import { paceAudioOutput } from "../../../../sdk/platform/native/audio/pacer.ts";
import { readAudioAsset } from "../../../../sdk/platform/audio-assets.ts";
import { createAudioTask } from "../../../../sdk/platform/audio-task.ts";
import { beep, setMasterVolume, setMuted, tone } from "../../../../sdk/system/audio.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../../sdk/platform/storage-host.ts";
import { testHostPlatform } from "../../../test-host-platform.ts";
import type { SingleAppHost } from "../runtime.ts";
import bindSound from "./sound.ts";
import bindAudioAssets from "./audio-assets.ts";
import bindAudioTasks from "./audio-tasks.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A driver over no device: what each stream was given, at what gain. */
function device() {
  let next = 0;
  const streams = new Map<number, { samples: number; peak: number; gain: number }>();
  const driver: AudioDriver = {
    ensure() {},
    renew() {},
    open() {
      streams.set(++next, { samples: 0, peak: 0, gain: 1 });
      return next;
    },
    format() {},
    put(id, data) {
      const stream = streams.get(id);
      if (!stream) throw new Error("no stream");
      stream.samples += data.length;
      for (const value of data) stream.peak = Math.max(stream.peak, Math.abs(value));
    },
    queued: () => 0,
    gain(id, value) {
      const stream = streams.get(id);
      if (stream) stream.gain = value;
    },
    readGain: (id) => streams.get(id)?.gain ?? 0,
    flush() {},
    close() {},
    dispose() {},
  };
  return { driver, streams };
}

/** Storage in memory, holding `values`. */
function memoryStorage(values: Record<string, string>): KeyValueStorage {
  const map = new Map(Object.entries(values));
  return {
    get: (key) => map.get(key) ?? null,
    set(key, value) {
      map.set(key, value);
    },
    delete(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    entries: (prefix = "") => [...map].filter(([key]) => key.startsWith(prefix)),
  };
}

function hostWith(audio: SingleAppHost["audio"]): SingleAppHost {
  const screen = recordingWindowEnvironment();
  cleanups.push(() => {
    screen.environment.dispose();
  });
  return {
    environment: screen.environment,
    platform: testHostPlatform({ isApple: true }).platform,
    clipboard: null,
    audio,
    platformName: "macos-app",
    provide: () => () => {},
  };
}

test("a beep and a tone play through the app's output, at the stored volume, then the set volume and mute", async () => {
  cleanups.push(
    bindStorageHost({
      local: memoryStorage({ "yore-volume": "0.25" }),
      session: memoryStorage({}),
      onLocalChange: () => () => {},
    }),
  );
  const { driver, streams } = device();
  const output = createAudioOutput(driver);
  cleanups.push(() => {
    output.dispose();
  });
  const release = await bindSound(hostWith(() => output));
  cleanups.push(release);
  beep();
  output.pump();
  expect(output.gains).toEqual([0.25]);
  setMasterVolume(0.5);
  tone({ freq: 220, duration: 0.05 });
  output.pump();
  const played = [...streams.values()];
  expect(played.length).toBe(2);
  for (const stream of played) {
    expect(stream.samples).toBeGreaterThan(0);
    expect(stream.peak).toBeGreaterThan(0);
  }
  expect(output.gains).toEqual([0.5, 0.5]);
  setMuted(true);
  expect(output.gains).toEqual([0, 0]);
  setMuted(false);
  setMasterVolume(0.8);
});

test("the output is pumped on its own while it plays, and left alone when it stops", async () => {
  const { driver } = device();
  const output = createAudioOutput(driver);
  let pumps = 0;
  const pump = output.pump.bind(output);
  output.pump = () => {
    pumps++;
    pump();
  };
  const stop = paceAudioOutput(output, { intervalMs: 1 });
  cleanups.push(() => {
    stop();
    output.dispose();
  });
  await Bun.sleep(20);
  expect(pumps).toBe(0);
  const player = output.createPlayer();
  // Turns of the event loop, not time: a busy machine runs few of them in 20 ms.
  const deadline = performance.now() + 10_000;
  while (pumps <= 3 && performance.now() < deadline) await Bun.sleep(1);
  expect(pumps).toBeGreaterThan(3);
  player.close();
  let quiet = 0;
  while (quiet < 20 && performance.now() < deadline) {
    const before = pumps;
    await Bun.sleep(1);
    quiet = pumps === before ? quiet + 1 : 0;
  }
  expect(quiet).toBe(20);
});

test("without an output, a task says sound is unavailable; assets read the resources", async () => {
  const releaseTasks = await bindAudioTasks(hostWith(null));
  cleanups.push(releaseTasks);
  expect(() => createAudioTask("file:///x.ts", {})).toThrow(
    "Sound is not available in a standalone app",
  );
  const releaseAssets = await bindAudioAssets(hostWith(null));
  cleanups.push(releaseAssets);
  const bytes = await readAudioAsset("vendor/tonejs-midi/LICENSE");
  expect(new TextDecoder().decode(bytes)).toContain("MIT");
});
