import { required as requireFixture } from "../../std/testing/required.ts";
import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { measureTimeoutMs } from "./skia-measure-thread.ts";
import { SkiaTextRasterThread as SkiaMeasureThread } from "./skia-text-raster-thread.ts";

function fixture(timeout = measureTimeoutMs) {
  const workers: {
    onmessage: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onmessageerror: (() => void) | null;
    messages: unknown[];
    terminated: boolean;
    postMessage(value: unknown): void;
    terminate(): void;
  }[] = [];
  const unbind = bindModuleWorkerFactory(() => {
    const worker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      messages: [] as unknown[],
      terminated: false,
      postMessage(value: unknown) {
        this.messages.push(value);
      },
      terminate() {
        this.terminated = true;
      },
    };
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const thread = new SkiaMeasureThread({ faces: {}, stacks: {} }, timeout);
  return {
    workers,
    thread,
    async dispose() {
      thread.dispose();
      await unbind();
    },
  };
}
const request = { text: "large", style: { size: 14 }, width: 100, styled: null, wrap: null };

test("measurement worker starts lazily and returns metrics by request id", async () => {
  const f = fixture();
  try {
    expect(f.workers).toHaveLength(0);
    const pending = f.thread.measure(request);
    expect(f.workers).toHaveLength(1);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[0]).toMatchObject({
      type: "init",
      fonts: { faces: {}, stacks: {} },
    });
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[1]).toMatchObject({
      type: "measure",
      request,
      id: 1,
    });
    const metrics = {
      width: 42,
      height: 20,
      baseline: 15,
      minContentWidth: 10,
      maxContentWidth: 42,
      lines: 1,
    };
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: metrics } });
    expect(await pending).toEqual(metrics);
  } finally {
    await f.dispose();
  }
  expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(true);
});

test("worker death rejects pending work and the next request respawns; disposal rejects everything", async () => {
  const f = fixture();
  try {
    const first = f.thread.measure(request);
    const staleError = requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onerror",
      "Missing test capability: onerror",
    ).onerror;
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onerror",
      "Missing test capability: onerror",
    ).onerror(new ErrorEvent("error", { message: "crashed" }));
    {
      expect(first).rejects.toThrow("crashed");
      await Promise.resolve();
    }
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(true);
    const second = f.thread.measure(request);
    expect(f.workers).toHaveLength(2);
    staleError(new ErrorEvent("error", { message: "late error from retired worker" }));
    expect(f.workers[1].terminated).toBe(false);
    f.thread.dispose();
    {
      expect(second).rejects.toThrow("disposed");
      await Promise.resolve();
    }
    {
      expect(f.thread.measure(request)).rejects.toThrow("disposed");
      await Promise.resolve();
    }
    await Promise.resolve();
    expect(f.workers[1].terminated).toBe(true);
  } finally {
    await f.dispose();
  }
});

for (const failure of ["load", "messageerror", "timeout"] as const) {
  test(`${failure} retires the worker and allows a fresh initialization`, async () => {
    const f = fixture(() => 10);
    try {
      const pending = f.thread.measure(request);
      const rejected = pending.catch((error: unknown) => error);
      if (failure === "load")
        requiredFixtureProperty(
          requireFixture(f.workers[0], "Expected worker fixture"),
          "onmessage",
          "Missing test capability: onmessage",
        ).onmessage({ data: { id: 1, error: "CanvasKit load failed", fatal: true } });
      if (failure === "messageerror")
        requiredFixtureProperty(
          requireFixture(f.workers[0], "Expected worker fixture"),
          "onmessageerror",
          "Missing test capability: onmessageerror",
        ).onmessageerror();
      const error = await rejected;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(
        failure === "load"
          ? "CanvasKit load failed"
          : failure === "messageerror"
            ? "worker message could not be decoded"
            : "exceeded",
      );
      expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(true);
      const next = f.thread.measure(request);
      expect(f.workers).toHaveLength(2);
      expect(f.workers[1].messages[0]).toMatchObject({ type: "init" });
      f.thread.dispose();
      {
        expect(next).rejects.toThrow("disposed");
        await Promise.resolve();
      }
    } finally {
      await f.dispose();
    }
  });
}

test("watchdog scales with input instead of killing long warm shapes at sixty seconds", () => {
  expect(measureTimeoutMs(118_503)).toBe(178_503);
  expect(measureTimeoutMs(3_200_000)).toBe(3_260_000);
});
