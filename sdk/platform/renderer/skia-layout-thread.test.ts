import { required as requireFixture } from "../../std/testing/required.ts";
import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import {
  attachLayoutThread,
  endLayoutThreads,
  layoutThreadCount,
  preloadLayoutThread,
  type LayoutFonts,
  type LayoutFromWorker,
  type LayoutToWorker,
} from "./skia-layout-thread.ts";

const fonts: LayoutFonts = { faces: {}, stacks: {} };

function fixture() {
  endLayoutThreads();
  const workers: ReturnType<typeof makeWorker>[] = [];
  function makeWorker() {
    return {
      onmessage: null as ((event: { data: LayoutFromWorker }) => void) | null,
      onerror: null as ((event: ErrorEvent) => void) | null,
      onmessageerror: null as (() => void) | null,
      messages: [] as LayoutToWorker[],
      terminated: false,
      postMessage(message: LayoutToWorker) {
        this.messages.push(message);
      },
      terminate() {
        this.terminated = true;
      },
      receive(data: LayoutFromWorker) {
        requiredFixtureProperty(this, "onmessage", "Missing test capability: onmessage").onmessage({
          data,
        });
      },
    };
  }
  const unbind = bindModuleWorkerFactory(() => {
    const worker = makeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const attach = () => {
    const box = new Box();
    return attachLayoutThread(
      box.id,
      { id: box.id, kind: "box", state: box.state, children: [] },
      fonts,
      0,
      { delta() {}, failed() {} },
    );
  };
  return {
    workers,
    attach,
    async dispose() {
      endLayoutThreads();
      await unbind();
    },
  };
}

test("preload queues init before loaded, mounts nothing and has no idle expiry until first use", async () => {
  const f = fixture();
  const timer = spyOn(globalThis, "setTimeout");
  try {
    const release = preloadLayoutThread(fonts, 0);
    expect(layoutThreadCount()).toBe(1);
    expect(f.workers).toHaveLength(1);
    const worker = requireFixture(f.workers[0], "Expected worker fixture");
    expect(worker.messages).toEqual([]);
    expect(timer).not.toHaveBeenCalled();
    worker.receive({ type: "loaded" });
    expect(worker.messages.map((m) => m.type)).toEqual(["init"]);
    worker.receive({ type: "ready", kitMs: 1, fontsMs: 1 });
    const channel = f.attach();
    expect(f.workers).toHaveLength(1);
    expect(worker.messages.map((m) => m.type)).toEqual(["init", "mount"]);
    release(); // The live window now owns the worker, not the preload host.
    expect(worker.terminated).toBe(false);
    channel.dispose();
    expect(timer.mock.calls.at(-1)?.[1]).toBe(30_000);
  } finally {
    await f.dispose();
    timer.mockRestore();
  }
});

test("font changes before first use reach the preloaded worker before layout", async () => {
  const f = fixture();
  try {
    preloadLayoutThread(fonts, 0);
    const channel = f.attach(); // Even an attach before loaded is ordered.
    const changed: LayoutFonts = { faces: { mono: new ArrayBuffer(4) }, stacks: {} };
    channel.fonts(changed, 1);
    channel.fonts(changed, 1);
    requireFixture(f.workers[0], "Expected worker fixture").receive({ type: "loaded" });
    expect(
      requireFixture(f.workers[0], "Expected worker fixture").messages.map((m) => m.type),
    ).toEqual(["init", "mount", "fonts"]);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[2]).toEqual({
      type: "fonts",
      fonts: changed,
      fontRevision: 1,
    });
    expect(channel.fontRevision).toBe(1);
    channel.dispose();
  } finally {
    await f.dispose();
  }
});

test("releasing an unused preload terminates it and ordinary attach can start again", async () => {
  const f = fixture();
  try {
    const release = preloadLayoutThread(fonts, 0);
    release();
    release();
    await Promise.resolve();
    expect(f.workers.at(0)?.terminated).toBe(true);
    expect(layoutThreadCount()).toBe(0);
    f.attach();
    expect(f.workers).toHaveLength(2);
  } finally {
    await f.dispose();
  }
});

test("preload never grows a live pool and failed speculative startup is retried on attach", async () => {
  const f = fixture();
  try {
    preloadLayoutThread(fonts, 0);
    preloadLayoutThread(fonts, 0)();
    expect(f.workers).toHaveLength(1);
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(false);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onerror",
      "Missing test capability: onerror",
    ).onerror(new ErrorEvent("error", { message: "startup failed" }));
    expect(layoutThreadCount()).toBe(0);
    const first = f.attach();
    preloadLayoutThread(fonts, 0)();
    expect(f.workers).toHaveLength(2);
    const second = f.attach();
    expect(f.workers).toHaveLength(3); // One dead worker plus the two-worker pool.
    first.dispose();
    second.dispose();
  } finally {
    await f.dispose();
  }
});

test("preload requires a host worker factory", () => {
  expect(() => preloadLayoutThread(fonts, 0)).toThrow("requires a worker factory");
});
