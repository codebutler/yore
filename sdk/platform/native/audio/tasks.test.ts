import { expect, test } from "bun:test";
import { NoSoundOutputError } from "../../audio-host.ts";
import { createAudioOutput, type AudioDriver } from "./output.ts";
import { nativeAudioTasks } from "./tasks.ts";
function fixture() {
  let bytes = 0,
    peak = 0,
    puts = 0,
    streams = 0,
    time = 0,
    silent = false;
  const gains = new Map<number, number>();
  const driver: AudioDriver = {
    ensure() {},
    renew() {},
    open() {
      if (silent) throw new NoSoundOutputError();
      streams++;
      return streams;
    },
    format() {},
    put(_stream, data) {
      bytes += data.byteLength;
      puts++;
      for (const value of data) peak = Math.max(peak, Math.abs(value));
    },
    queued: () => bytes,
    gain(stream, value) {
      gains.set(stream, value);
    },
    readGain: (stream) => gains.get(stream) ?? 1,
    flush() {},
    close() {
      bytes = 0;
      streams--;
    },
    dispose() {},
  };
  const host = createAudioOutput(driver, () => time);
  const tasks = nativeAudioTasks(host, new URL("../../../../", import.meta.url).href);
  const create = (options = {}) =>
    tasks.create(new URL("./task-fixture.ts", import.meta.url).href, options);
  return {
    host,
    tasks,
    create,
    get bytes() {
      return bytes;
    },
    get puts() {
      return puts;
    },
    get peak() {
      return peak;
    },
    get streams() {
      return streams;
    },
    /** Takes the computer's sound output away, or gives it one. */
    silence(on: boolean) {
      silent = on;
    },
    /** Lets `seconds` go by. */
    wait(seconds: number) {
      time += seconds;
    },
    drain() {
      bytes = 0;
    },
  };
}
async function until(check: () => boolean, pump: () => void) {
  const end = performance.now() + 2000;
  while (!check() && performance.now() < end) {
    pump();
    await Bun.sleep(5);
  }
  expect(check()).toBe(true);
}
test("Bun graph renders bounded PCM, pauses exactly, resumes and disposes", async () => {
  const f = fixture(),
    task = f.create();
  const failures: unknown[] = [];
  task.onError = (e) => failures.push(e);
  try {
    await task.call("gain", [0.25]);
    task.setRunning(true);
    await until(
      () => f.bytes >= 4800 * 8,
      () => {
        f.host.pump();
      },
    );
    expect(f.bytes).toBeLessThanOrEqual((4800 + 2048) * 8);
    expect(f.peak).toBeGreaterThan(0.2);
    expect(f.peak).toBeLessThanOrEqual(0.251);
    const count = f.puts;
    for (let i = 0; i < 10; i++) {
      f.host.pump();
      await Bun.sleep(2);
    }
    expect(f.puts).toBe(count);
    task.setRunning(false);
    expect(f.host.resources).toBe(0);
    expect(f.streams).toBe(0);
    f.host.pump();
    await Bun.sleep(10);
    expect(f.bytes).toBe(0);
    task.setRunning(true);
    await until(
      () => f.bytes > 0,
      () => {
        f.host.pump();
      },
    );
    await task.dispose();
    expect(f.host.resources).toBe(0);
    expect(failures).toEqual([]);
  } finally {
    await f.tasks.dispose();
    f.host.dispose();
  }
});
test("a task without a sound output says so, and plays once there is one", async () => {
  const f = fixture();
  f.silence(true);
  const task = f.create();
  const failures: unknown[] = [];
  task.onError = (error) => failures.push(error);
  try {
    await task.call("time");
    task.setRunning(true);
    await until(
      () => failures.length > 0,
      () => {
        f.host.pump();
      },
    );
    expect(failures).toEqual([new NoSoundOutputError()]);
    // It still answers, and the next start is a new try.
    await task.call("time");
    f.silence(false);
    f.wait(3);
    task.setRunning(true);
    await until(
      () => f.peak > 0,
      () => {
        f.host.pump();
      },
    );
    expect(failures).toHaveLength(1);
  } finally {
    await f.tasks.dispose();
    f.host.dispose();
  }
}, 15_000);

test("one pump fills the queue to its target, each block following the last", async () => {
  const f = fixture(),
    task = f.create();
  try {
    await task.call("gain", [0.25]);
    task.setRunning(true);
    f.host.pump();
    const end = performance.now() + 2000;
    while (f.bytes < 4800 * 8 && performance.now() < end) await Bun.sleep(5);
    expect(f.bytes).toBeGreaterThanOrEqual(4800 * 8);
    expect(f.bytes).toBeLessThanOrEqual((4800 + 2048) * 8);
    await task.dispose();
  } finally {
    await f.tasks.dispose();
    f.host.dispose();
  }
});
test("disposing during initialization awaits owned worker cleanup", async () => {
  const f = fixture(),
    task = f.create({ delay: 50 });
  const pending = task.call("gain", [0.5]).catch((e: unknown) => e);
  await task.dispose();
  expect(await pending).toBeInstanceOf(Error);
  expect(f.host.resources).toBe(0);
  await f.tasks.dispose();
  f.host.dispose();
});
test("initialization failure is visible and worker can be retired", async () => {
  const f = fixture(),
    task = f.create({ fail: true });
  const error: unknown = await task.call("gain", [1]).catch((reason: unknown) => reason);
  if (!(error instanceof Error)) throw error;
  expect(error.message).toContain("fixture initialization failed");
  await task.dispose();
  expect(f.host.resources).toBe(0);
  await f.tasks.dispose();
  f.host.dispose();
});
test("task command rejection preserves failure and permits later commands", async () => {
  const f = fixture(),
    task = f.create();
  try {
    const error: unknown = await task.call("fail").catch((reason: unknown) => reason);
    if (!(error instanceof Error)) throw error;
    expect(error.message).toBe("fixture command failed");
    const gainResult: unknown = await task.call("gain", [0]);
    expect(gainResult).toBe(0);
  } finally {
    await task.dispose();
    await f.tasks.dispose();
    f.host.dispose();
  }
});

test("host shutdown retires every worker despite a task disposal failure", async () => {
  const f = fixture();
  const first = f.create({ failDispose: true });
  const second = f.create();
  await Promise.all([first.call("gain", [1]), second.call("gain", [1])]);
  first.setRunning(true);
  second.setRunning(true);
  const error = await f.tasks.dispose().catch((error: unknown) => error);
  expect(error).toBeInstanceOf(AggregateError);
  expect(f.tasks.resources).toBe(0);
  expect(f.host.resources).toBe(0);
  expect(() => f.create()).toThrow("Audio task host closed");
  f.host.dispose();
});

test("cancel pending initialization aborts its owned download before awaited retirement", async () => {
  const started = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const f = fixture();
  const task = f.create({ pendingDownload: started.buffer });
  const pending = task.call("gain", [1]).catch((error: unknown) => error);
  try {
    await until(
      () => Atomics.load(started, 0) === 1,
      () => {},
    );
    task.cancelPending();
    const error = await pending;
    expect(error.name).toBe("AbortError");
    await task.dispose();
    expect(f.tasks.resources).toBe(0);
    expect(f.host.resources).toBe(0);
  } finally {
    await f.tasks.dispose();
    f.host.dispose();
  }
});

test("graph initialization restores unity gain so the selected output applies master volume once", async () => {
  const f = fixture();
  f.host.setGain(0.4);
  const task = f.create({ initialMasterGain: 0.2 });
  try {
    await task.call("ready");
    task.setRunning(true);
    await until(
      () => f.bytes > 0,
      () => {
        f.host.pump();
      },
    );
    expect(f.peak).toBeGreaterThan(0.99);
    expect(f.host.gains).toEqual([0.4]);
  } finally {
    await f.tasks.dispose();
    f.host.dispose();
  }
});
