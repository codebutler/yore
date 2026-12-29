import { itemAt } from "../../../std/array.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { RecordingRenderer } from "../../../gui/widget-kernel.ts";
import { Canvas } from "../../../gui/toolkit.ts";
import { registerCanvasWorkerBinding } from "../../../platform/canvas-worker-bridge.ts";
import { freshSampleCount } from "../protocol.ts";
import { MilkdropUnavailableError } from "./engine.ts";
import { webMilkdrop } from "./web-session.ts";

const { start: startMilkdrop } = webMilkdrop;

interface Posted {
  readonly data: { readonly type: string } & Record<string, unknown>;
  readonly transfer: readonly Transferable[];
}

/** A Worker that records what the session posts and lets the test answer. */
class FakeWorker {
  static last: FakeWorker | null = null;
  readonly url: string;
  readonly posted: Posted[] = [];
  terminated = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  constructor(url: URL | string) {
    this.url = String(url);
    FakeWorker.last = this;
  }
  postMessage(data: Posted["data"], transfer: Transferable[] = []): void {
    this.posted.push({ data, transfer });
    if (data.type === "quit")
      queueMicrotask(() => {
        this.emit({ type: "quit-done" });
      });
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(data: object): void {
    this.onmessage?.({ data });
  }
  sent(type: string): Posted[] {
    return this.posted.filter((entry) => entry.data.type === type);
  }
}

const RealWorker = globalThis.Worker;
beforeEach(() => {
  FakeWorker.last = null;
  (globalThis as { Worker: unknown }).Worker = FakeWorker;
});
afterEach(() => {
  (globalThis as { Worker: unknown }).Worker = RealWorker;
});

/** A mounted Canvas whose renderer hands out a worker surface. */
function mountedCanvas(displayPaced = true) {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  canvas.mount(renderer, "milkdrop");
  const transfer = {
    type: "canvas-worker-transfer" as const,
    width: 150,
    height: 60,
    displayPaced,
  };
  renderer.commandResults.push(
    {
      type: "rect",
      rect: { left: 0, top: 0, right: 150, bottom: 60, width: 150, height: 60 },
    },
    { type: "canvas-transfer", transfer },
  );
  registerCanvasWorkerBinding(transfer, { surface: { fake: "surface" }, transferables: [] });
  return { renderer, canvas };
}

async function worker(): Promise<FakeWorker> {
  for (let i = 0; i < 10 && !FakeWorker.last; i++) await Promise.resolve();
  if (!FakeWorker.last) throw new Error("no worker was started");
  return FakeWorker.last;
}

const PRESETS = [
  { name: "a", folder: "x" },
  { name: "b", folder: "x" },
  { name: "c", folder: "y" },
  { name: "d", folder: "y" },
];

async function started(displayPaced = true) {
  const mounted = mountedCanvas(displayPaced);
  const controller = new AbortController();
  const starting = startMilkdrop(mounted.canvas, { signal: controller.signal });
  const fake = await worker();
  fake.emit({ type: "ready", presets: PRESETS });
  const session = await starting;
  return { ...mounted, controller, fake, session };
}

test("boot names the engine and the pack and carries the canvas", async () => {
  const { fake, session } = await started();
  const boot = itemAt(fake.sent("boot"), 0)?.data;
  expect(boot?.moduleUrl).toEndWith("/vendor/projectm/projectm.mjs");
  expect(boot?.packUrl).toEndWith("/vendor/projectm/cream-of-the-crop.pack");
  expect(boot?.canvas).toEqual({ fake: "surface" });
  expect(boot?.displayPaced).toBe(true);
  expect(boot?.width).toBe(150);
  expect(boot?.height).toBe(60);
  expect(session.presets).toEqual(PRESETS);
  await session.dispose();
});

test("dispose during boot", async () => {
  const { canvas } = mountedCanvas();
  const controller = new AbortController();
  const starting = startMilkdrop(canvas, { signal: controller.signal });
  const fake = await worker();
  controller.abort();
  const error = await starting.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe("AbortError");
  expect(fake.sent("quit")).toHaveLength(1);
  await Promise.resolve();
  expect(fake.terminated).toBe(true);
  // A late ready changes nothing and starts nothing.
  fake.emit({ type: "ready", presets: PRESETS });
  fake.emit({ type: "fatal", text: "late" });
  expect(fake.sent("quit")).toHaveLength(1);
});

test("fatal before ready rejects with MilkdropUnavailableError", async () => {
  const { canvas } = mountedCanvas();
  const starting = startMilkdrop(canvas, { signal: new AbortController().signal });
  const fake = await worker();
  fake.emit({ type: "fatal", text: "MilkDrop needs WebGL2" });
  const error = await starting.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(MilkdropUnavailableError);
  expect((error as Error).message).toBe("MilkDrop needs WebGL2");
  expect(fake.sent("quit")).toHaveLength(1);
});

test("pushAudio trims to fresh samples", async () => {
  const { renderer, canvas, fake, session } = await started();
  const wave = new Uint8Array(2048);
  for (let i = 0; i < wave.length; i++) wave[i] = i & 0xff;
  session.pushAudio(wave, 1 / 60);
  // Display-paced: the samples wait for the frame callback.
  expect(fake.sent("frame")).toHaveLength(0);
  renderer.emit({ type: "canvas-worker-frame", id: canvas.id });
  const frame = itemAt(fake.sent("frame"), 0);
  const pcm = frame?.data.pcm as Uint8Array;
  const fresh = freshSampleCount(1 / 60, 48000, 2048);
  expect(pcm.length).toBe(fresh);
  // The newest samples are the end of the window.
  expect(pcm[pcm.length - 1]).toBe(wave[2047]);
  expect(pcm[0]).toBe(wave[2048 - fresh]);
  expect(frame?.transfer).toEqual([pcm.buffer]);
  // The analyser's buffer was copied, not given away.
  expect(wave.length).toBe(2048);
  await session.dispose();
});

test("pushAudio(null) posts 128s", async () => {
  const { fake, session } = await started(false);
  session.pushAudio(null, 1 / 60);
  // Self-paced: the samples go at once, and the worker draws on its own clock.
  const pcm = fake.sent("frame")[0]?.data.pcm as Uint8Array;
  expect(pcm.length).toBe(freshSampleCount(1 / 60, 48000, 2048));
  expect([...new Set(pcm)]).toEqual([128]);
  await session.dispose();
});

test("each worker frame commits the canvas", async () => {
  const { renderer, canvas, fake, session } = await started();
  fake.emit({ type: "frame" });
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "worker-frame-committed" },
  });
  await session.dispose();
});

test("load and resize reach the worker", async () => {
  const { fake, session } = await started();
  session.load(2, "soft");
  session.load(3, "hard");
  expect(fake.sent("load").map((entry) => entry.data)).toEqual([
    { type: "load", index: 2, smooth: true },
    { type: "load", index: 3, smooth: false },
  ]);
  session.resize(200.2, 0);
  expect(fake.sent("resize")[0]?.data).toEqual({ type: "resize", width: 200, height: 1 });
  await session.dispose();
});

test("context restored reloads preset", async () => {
  const { fake, session } = await started();
  const loaded: number[] = [];
  session.onPresetLoaded((index) => loaded.push(index));
  fake.emit({ type: "preset-loaded", index: 3 });
  fake.emit({ type: "log", text: "context restored" });
  fake.emit({ type: "preset-loaded", index: 3 });
  expect(loaded).toEqual([3, 3]);
  await session.dispose();
});

test("preset failures and fatal errors reach their listeners, then nothing does", async () => {
  const { fake, session } = await started();
  const failed: Array<[number, string]> = [];
  const errors: string[] = [];
  const loaded: number[] = [];
  session.onPresetFailed((index, reason) => failed.push([index, reason]));
  session.onError((error) => errors.push(error.message));
  session.onPresetLoaded((index) => loaded.push(index));
  fake.emit({ type: "preset-failed", index: 1, reason: "rejected" });
  fake.emit({ type: "fatal", text: "context gone" });
  expect(failed).toEqual([[1, "rejected"]]);
  expect(errors).toEqual(["context gone"]);
  await session.dispose();
  fake.emit({ type: "preset-loaded", index: 0 });
  expect(loaded).toEqual([]);
  expect(fake.terminated).toBe(true);
});

test("dispose after start posts quit once and stops listeners", async () => {
  const { fake, session } = await started();
  const loaded: number[] = [];
  session.onPresetLoaded((index) => loaded.push(index));
  await Promise.all([session.dispose(), session.dispose()]);
  fake.emit({ type: "preset-loaded", index: 1 });
  expect(loaded).toEqual([]);
  expect(fake.sent("quit")).toHaveLength(1);
  session.load(1, "soft");
  session.pushAudio(null, 1 / 60);
  expect(fake.sent("load")).toHaveLength(0);
});

test("suspend reaches the worker, and a suspended session sends no audio", async () => {
  for (const displayPaced of [false, true]) {
    const { fake, session } = await started(displayPaced);
    session.suspend(true);
    session.suspend(true);
    expect(fake.sent("suspend").map((entry) => entry.data)).toEqual([
      { type: "suspend", on: true },
    ]);
    session.suspend(false);
    expect(fake.sent("suspend").map((entry) => entry.data)).toEqual([
      { type: "suspend", on: true },
      { type: "suspend", on: false },
    ]);
    await session.dispose();
    session.suspend(true);
    expect(fake.sent("suspend")).toHaveLength(2);
  }
});

test("self-paced and suspended, no audio reaches the worker", async () => {
  const { fake, session } = await started(false);
  session.suspend(true);
  session.pushAudio(null, 1 / 60);
  expect(fake.sent("frame")).toHaveLength(0);
  session.suspend(false);
  session.pushAudio(null, 1 / 60);
  expect(fake.sent("frame")).toHaveLength(1);
  await session.dispose();
});

test("display-paced and suspended, a frame callback is still the worker's cue to draw", async () => {
  // A minimized window can still be presented (a taskbar preview): its
  // callback must reach the worker, or the next commit, and with it every
  // later callback, never comes.
  const { renderer, canvas, fake, session } = await started(true);
  session.suspend(true);
  session.pushAudio(new Uint8Array(2048).fill(200), 1 / 60);
  renderer.emit({ type: "canvas-worker-frame", id: canvas.id });
  const frames = fake.sent("frame");
  expect(frames).toHaveLength(1);
  // The audio handed over while suspended was dropped: an empty cue.
  expect((frames[0].data.pcm as Uint8Array).length).toBe(0);
  // Resuming needs nothing further: the next callback carries audio again.
  session.suspend(false);
  session.pushAudio(new Uint8Array(2048).fill(200), 1 / 60);
  renderer.emit({ type: "canvas-worker-frame", id: canvas.id });
  expect((fake.sent("frame")[1].data.pcm as Uint8Array).length).toBeGreaterThan(0);
  await session.dispose();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("loading reports its progress", async () => {
  const { canvas } = mountedCanvas();
  const seen: Array<{ loaded: number; total: number | null }> = [];
  const starting = startMilkdrop(canvas, {
    signal: new AbortController().signal,
    onProgress: (progress) => seen.push(progress),
  });
  const fake = await worker();
  fake.emit({ type: "progress", loaded: 0, total: 100 });
  fake.emit({ type: "progress", loaded: 42, total: 100 });
  fake.emit({ type: "progress", loaded: 7, total: null });
  fake.emit({ type: "ready", presets: PRESETS });
  const session = await starting;
  // After ready, nothing more is reported.
  fake.emit({ type: "progress", loaded: 100, total: 100 });
  expect(seen).toEqual([
    { loaded: 0, total: 100 },
    { loaded: 42, total: 100 },
    { loaded: 7, total: null },
  ]);
  await session.dispose();
});

test("loading fails only after the stall timeout passes with no progress", async () => {
  const { canvas } = mountedCanvas();
  const starting = startMilkdrop(canvas, {
    signal: new AbortController().signal,
    stallTimeoutMs: 60,
  });
  const fake = await worker();
  let outcome: unknown = "pending";
  starting.then(
    () => (outcome = "started"),
    (error: unknown) => (outcome = error),
  );
  // Progress keeps it alive well past one timeout.
  for (let i = 0; i < 5; i++) {
    await wait(30);
    fake.emit({ type: "progress", loaded: i * 10, total: 100 });
  }
  expect(outcome).toBe("pending");
  await wait(150);
  expect(outcome).toBeInstanceOf(MilkdropUnavailableError);
  expect((outcome as Error).message).toContain("no progress");
  expect(fake.sent("quit")).toHaveLength(1);
});

test("a started session has no stall timeout", async () => {
  const { canvas } = mountedCanvas();
  const starting = startMilkdrop(canvas, {
    signal: new AbortController().signal,
    stallTimeoutMs: 30,
  });
  const fake = await worker();
  fake.emit({ type: "ready", presets: PRESETS });
  const session = await starting;
  const errors: string[] = [];
  session.onError((error) => errors.push(error.message));
  await wait(90);
  expect(errors).toEqual([]);
  expect(fake.sent("quit")).toHaveLength(0);
  await session.dispose();
});
