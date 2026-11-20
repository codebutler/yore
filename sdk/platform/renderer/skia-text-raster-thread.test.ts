import { required as requireFixture } from "../../std/testing/required.ts";
import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { SkiaTextRasterThread } from "./skia-text-raster-thread.ts";
const input = {
  text: "word ".repeat(1000),
  style: { size: 14 },
  width: 180,
  color: [0, 0, 0, 1],
  colors: {},
  styled: null,
  wrap: null,
};
const tile = { left: 0, top: 0, width: 180, height: 128, scale: 1 };
function fixture(timeout = () => 1000, constructionFailures = 0) {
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
    if (constructionFailures-- > 0) throw new Error("worker construction failed");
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
  const thread = new SkiaTextRasterThread({ faces: {}, stacks: {} }, timeout);
  return {
    thread,
    workers,
    async dispose() {
      thread.dispose();
      await unbind();
    },
  };
}
test("raster transport initializes lazily and returns pixels by request ID", async () => {
  const f = fixture();
  try {
    expect(f.workers).toHaveLength(0);
    const pending = f.thread.raster(input, tile, null);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[0]).toMatchObject({
      type: "init",
    });
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[1]).toMatchObject({
      type: "raster",
      id: 1,
      input,
      tile,
    });
    const result = {
      pixels: new Uint8Array(4),
      width: 1,
      height: 1,
      metrics: {
        width: 1,
        height: 1,
        baseline: 1,
        minContentWidth: 1,
        maxContentWidth: 1,
        lines: 1,
      },
      icons: [],
      glyphs: [],
    };
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result } });
    expect(await pending).toEqual(result);
  } finally {
    await f.dispose();
  }
});
for (const failure of ["load", "messageerror", "timeout", "error"] as const)
  test(`raster ${failure} retires the worker; stale events cannot kill its replacement`, async () => {
    const f = fixture(failure === "timeout" ? () => 10 : undefined);
    try {
      const pending = f.thread.raster(input, tile, null);
      const rejected = pending.catch((error: unknown) => error);
      const staleError = requiredFixtureProperty(
        requireFixture(f.workers[0], "Expected worker fixture"),
        "onerror",
        "Missing test capability: onerror",
      ).onerror;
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
      if (failure === "error")
        requiredFixtureProperty(
          requireFixture(f.workers[0], "Expected worker fixture"),
          "onerror",
          "Missing test capability: onerror",
        ).onerror(new ErrorEvent("error", { message: "crashed" }));
      const error = await rejected;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(
        failure === "load"
          ? "CanvasKit load failed"
          : failure === "messageerror"
            ? "worker message could not be decoded"
            : failure === "error"
              ? "crashed"
              : "exceeded",
      );
      expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(true);
      const next = f.thread.raster(input, tile, null);
      staleError(new ErrorEvent("error", { message: "late" }));
      expect(f.workers[1].terminated).toBe(false);
      f.thread.dispose();
      {
        expect(next).rejects.toThrow("disposed");
        await Promise.resolve();
      }
    } finally {
      await f.dispose();
    }
  });

test("measure and paint use one worker, and drops are forwarded in order", async () => {
  const f = fixture();
  try {
    const request = {
      text: input.text,
      style: input.style,
      width: input.width,
      styled: input.styled,
      wrap: input.wrap,
    };
    const pending = f.thread.measure(request, input);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[1]).toMatchObject({
      type: "measure",
      request,
      input,
    });
    const metrics = {
      width: 180,
      height: 100,
      baseline: 14,
      minContentWidth: 10,
      maxContentWidth: 1000,
      lines: 6,
    };
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: metrics } });
    expect(await pending).toEqual(metrics);
    f.thread.drop(input);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[2]).toEqual({
      type: "drop",
      input,
    });
    expect(f.workers).toHaveLength(1);
  } finally {
    await f.dispose();
  }
});

test("malformed successful responses retire the worker before cache admission", async () => {
  const f = fixture();
  try {
    const pending = f.thread.raster(input, tile, null);
    const rejected = pending.catch((error: unknown) => error);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: { pixels: new Uint8Array(4) } } });
    expect(((await rejected) as Error).message).toBe("Invalid text raster worker response");
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(true);
  } finally {
    await f.dispose();
  }
});

test("editing geometry shares the raster worker, including null hit results and failure", async () => {
  const f = fixture();
  try {
    const request = { ...input, editing: true };
    const hit = f.thread.query(request, "hitRange", [999, 1]);
    expect(f.workers).toHaveLength(1);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[1]).toMatchObject({
      type: "editing-query",
      id: 1,
      calls: [{ method: "hitRange", args: [999, 1] }],
    });
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: [{ method: "hitRange", value: null }] } });
    expect(await hit).toBeNull();
    const caret = f.thread.query(request, "caret", [10000, -1, 0]);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({
      data: {
        id: 2,
        result: [{ method: "caret", value: { left: 50000, top: 0, width: 1, height: 20 } }],
      },
    });
    expect(await caret).toMatchObject({ left: 50000 });
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[2]).toMatchObject({
      layoutId: 1,
      input: undefined,
    });
    const bad = f.thread.query(request, "hit", [0, 0]);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 3 } });
    {
      expect(bad).rejects.toThrow("Invalid editing geometry response");
      await Promise.resolve();
    }
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(true);
  } finally {
    await f.dispose();
  }
});

test("aborting an editor query releases only that request and ignores its late failure", async () => {
  const f = fixture();
  try {
    const controller = new AbortController(),
      reason = { cancelled: true };
    const cancelled = f.thread.query(
      { ...input, editing: true },
      "caret",
      [0, 0, 0],
      controller.signal,
    );
    const active = f.thread.query({ ...input, editing: true }, "hit", [0, 0]);
    controller.abort(reason);
    try {
      await cancelled;
      throw new Error("accepted cancelled geometry");
    } catch (error) {
      expect(error).toBe(reason);
    }
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, error: "late obsolete job failure" } });
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(false);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 2, result: [{ method: "hit", value: 0 }] } });
    expect(await active).toBe(0);
    {
      expect(f.thread.query(input, "hit", [0, 0], controller.signal)).rejects.toBe(reason);
      await Promise.resolve();
    }
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages).toHaveLength(3);
  } finally {
    await f.dispose();
  }
});

test("one failed editing job leaves unrelated requests alive", async () => {
  const f = fixture();
  try {
    const bad = f.thread.query(input, "hit", [1, 0]);
    const good = f.thread.query({ ...input, text: "other" }, "hit", [2, 0]);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, error: "bad paragraph" } });
    {
      expect(bad).rejects.toThrow("bad paragraph");
      await Promise.resolve();
    }
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(false);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 2, result: [{ method: "hit", value: 2 }] } });
    expect(await good).toBe(2);
  } finally {
    await f.dispose();
  }
});

test("cancelled unanswered jobs release their timers as well as their promises", async () => {
  const f = fixture(() => 10),
    controller = new AbortController();
  try {
    const job = f.thread.query(input, "hit", [0, 0], controller.signal);
    controller.abort(new Error("cancelled"));
    {
      expect(job).rejects.toThrow("cancelled");
      await Promise.resolve();
    }
    await Bun.sleep(25);
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(false);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: [{ method: "hit", value: 0 }] } });
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(false);
  } finally {
    await f.dispose();
  }
});

test("registration survives failed creation and is resent after worker replacement", async () => {
  const f = fixture(undefined, 1);
  try {
    {
      expect(f.thread.query(input, "hit", [0, 0])).rejects.toThrow("construction failed");
      await Promise.resolve();
    }
    const retry = f.thread.query(input, "hit", [0, 0]);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[1]).toMatchObject({
      input,
    });
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 2, result: [{ method: "hit", value: 0 }] } });
    expect(await retry).toBe(0);
    const next = f.thread.query(input, "hit", [1, 0]);
    expect(requireFixture(f.workers[0], "Expected worker fixture").messages[2]).toMatchObject({
      input: undefined,
    });
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onerror",
      "Missing test capability: onerror",
    ).onerror(new ErrorEvent("error", { message: "transport failed" }));
    {
      expect(next).rejects.toThrow("transport failed");
      await Promise.resolve();
    }
    const replacement = f.thread.query(input, "hit", [2, 0]);
    const replacementWorker = requireFixture(f.workers[1], "Expected replacement worker");
    expect(replacementWorker.messages[1]).toMatchObject({ input });
    requiredFixtureProperty(
      replacementWorker,
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 4, result: [{ method: "hit", value: 2 }] } });
    expect(await replacement).toBe(2);
  } finally {
    await f.dispose();
  }
});

test("a failed measurement does not restart the worker or reject unrelated work", async () => {
  const f = fixture();
  try {
    const failed = f.thread.measure(input, input);
    const active = f.thread.query({ ...input, text: "unrelated" }, "hit", [0, 0]);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, error: "bad paragraph" } });
    {
      expect(failed).rejects.toThrow("bad paragraph");
      await Promise.resolve();
    }
    expect(requireFixture(f.workers[0], "Expected worker fixture").terminated).toBe(false);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 2, result: [{ method: "hit", value: 0 }] } });
    expect(await active).toBe(0);
    expect(f.workers).toHaveLength(1);
  } finally {
    await f.dispose();
  }
});

test("single geometry queries reject a reply for another method", async () => {
  const f = fixture();
  try {
    const job = f.thread.query(input, "hit", [0, 0]);
    const rejected = job.catch((error: unknown) => error);
    requiredFixtureProperty(
      requireFixture(f.workers[0], "Expected worker fixture"),
      "onmessage",
      "Missing test capability: onmessage",
    ).onmessage({ data: { id: 1, result: [{ method: "hitRange", value: null }] } });
    expect(await rejected).toBeInstanceOf(Error);
    expect(((await rejected) as Error).message).toBe("Mismatched editor geometry answer");
  } finally {
    await f.dispose();
  }
});
