import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  editingProxy,
  EditingGeometryPending,
  awaitEditingGeometry,
  awaitRichEditingGeometry,
  prefetchEditingGeometry,
  EditingUnavailable,
  EditingCapacity,
} from "./skia-editing-proxy.ts";

test("geometry waits preserve cancellation during a read and bounded retry failure", async () => {
  const controller = new AbortController();
  const reason = { closed: true };
  {
    expect(
      awaitEditingGeometry(() => {
        controller.abort(reason);
        // Exercise the pending-token retry protocol without changing its non-Error identity.
        // oxlint-disable-next-line typescript/only-throw-error
        throw new EditingGeometryPending(new Promise(() => {}));
      }, controller.signal),
    ).rejects.toBe(reason);
    await Promise.resolve();
  }
  let reads = 0;
  {
    expect(
      awaitEditingGeometry(
        () => {
          reads++;
          // Exercise the pending-token retry protocol without changing its non-Error identity.
          // oxlint-disable-next-line typescript/only-throw-error
          throw new EditingGeometryPending(Promise.resolve());
        },
        undefined,
        2,
      ),
    ).rejects.toBeInstanceOf(EditingUnavailable);
    await Promise.resolve();
  }
  expect(reads).toBe(3);
});

test("pending exact geometry coalesces, caches affinity, and releases its owner once", async () => {
  const calls: unknown[] = [];
  let disposed = 0;
  const shape = editingProxy(
    { width: 100000, height: 20 },
    (batch) =>
      fixturePromise(() =>
        batch.map(({ method, args }) => {
          calls.push([method, args]);
          return {
            left:
              requireFixture(args[0], "expected caret argument x") +
              requireFixture(args[1], "expected caret argument y"),
            top: 0,
            width: 1,
            height: 20,
          };
        }),
      ),
    () => {},
    () => {
      disposed++;
    },
  );
  expect(() => shape.caret(50000, -1)).toThrow(EditingGeometryPending);
  expect(() => shape.caret(50000, -1)).toThrow(EditingGeometryPending);
  expect(await awaitEditingGeometry(() => shape.caret(50000, -1))).toMatchObject({ left: 49999 });
  expect(shape.caret(50000, -1).left).toBe(49999);
  expect(await awaitEditingGeometry(() => shape.caret(50000, 1))).toMatchObject({ left: 50001 });
  expect(calls).toHaveLength(2);
  shape.dispose();
  shape.dispose();
  expect(disposed).toBe(1);
  expect(() => shape.caret(0)).toThrow("disposed");
});

test("failed answers expire with backoff and recover without throwing out of paint", async () => {
  for (const failure of [new Error("worker died"), undefined]) {
    let attempts = 0;
    const shape = editingProxy(
      { width: 1, height: 20 },
      () => {
        return fixturePromise(() => {
          // Preserve the deliberately non-Error failure identity asserted by this oracle.
          // oxlint-disable-next-line typescript/only-throw-error
          if (++attempts === 1) throw failure;
          return [7];
        });
      },
      () => {},
      () => {},
    );
    expect(() => shape.hit(1, 1)).toThrow(EditingGeometryPending);
    await Bun.sleep(10);
    for (let i = 0; i < 20; i++) expect(() => shape.hit(1, 1)).toThrow(EditingGeometryPending);
    expect(attempts).toBe(1);
    expect(await awaitEditingGeometry(() => shape.hit(1, 1))).toBe(7);
    expect(attempts).toBe(2);
    shape.dispose();
  }
});

test("all frame queries share a batch and disposing failed work releases waiters", async () => {
  const batches: unknown[] = [];
  const shape = editingProxy(
    { width: 1, height: 20 },
    (calls) => {
      return fixturePromise(() => {
        batches.push(calls);
        throw new Error("offline");
      });
    },
    () => {},
    () => {},
  );
  let pending: EditingGeometryPending | undefined;
  for (let i = 0; i < 3; i++)
    try {
      shape.caret(i);
    } catch (error) {
      pending = error as EditingGeometryPending;
    }
  await Bun.sleep(1);
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(3);
  shape.dispose();
  await requireFixture(pending, "skia-editing-proxy.test.ts:106: expected pending").ready;
});

test("geometry LRU bounds retained answers during sustained pointer movement", async () => {
  let queries = 0;
  const shape = editingProxy(
    { width: 1000, height: 20 },
    () => fixturePromise(() => [++queries]),
    () => {},
    () => {},
  );
  for (let x = 0; x < 600; x++) await awaitEditingGeometry(() => shape.hit(x, 0));
  expect(shape.hit(599, 0)).toBe(600);
  expect(await awaitEditingGeometry(() => shape.hit(0, 0))).toBe(601);
  shape.dispose();
});

test("rich geometry capacity never retries and an unresponsive query has bounded attempts", async () => {
  for (const permanent of [true, false]) {
    let queries = 0;
    const shape = editingProxy(
      { width: 100, height: 20 },
      () => {
        queries++;
        if (permanent) return Promise.reject(new EditingCapacity("capacity"));
        return new Promise(() => {});
      },
      () => {},
      () => {},
      () => true,
      3,
    );
    try {
      {
        expect(awaitEditingGeometry(() => shape.ranges(0, 100))).rejects.toBeInstanceOf(
          EditingUnavailable,
        );
        await Promise.resolve();
      }
      const count = queries;
      await Bun.sleep(60);
      expect(queries).toBe(count);
      expect(queries).toBe(permanent ? 1 : 3);
    } finally {
      shape.dispose();
    }
  }
});

test("plain editor keeps waiting past eight yields while rich waits are bounded", async () => {
  let reads = 0;
  const read = () => {
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (++reads <= 20) throw new EditingGeometryPending(Promise.resolve());
    return 42;
  };
  expect(await awaitEditingGeometry(read)).toBe(42);
  reads = 0;
  {
    expect(awaitRichEditingGeometry(read)).rejects.toBeInstanceOf(EditingUnavailable);
    await Promise.resolve();
  }
});

for (const size of [520, 1000, 1500, 4000])
  test(`geometry batch pins ${String(size)} unread replies then resumes bounded retention`, async () => {
    let batches = 0;
    const shape = editingProxy(
      { width: 1000, height: 20 },
      (calls) => {
        return fixturePromise(() => {
          batches++;
          return calls.map((call) => call.args[0]);
        });
      },
      () => {},
      () => {},
    );
    try {
      const results = await Promise.all(
        Array.from({ length: size }, (_, i) => awaitEditingGeometry(() => shape.hit(i, 0))),
      );
      expect(results).toEqual(Array.from({ length: size }, (_, i) => i));
      expect(batches).toBe(1);
      expect(await awaitEditingGeometry(() => shape.hit(0, 0))).toBe(0);
      expect(batches).toBe(2);
    } finally {
      shape.dispose();
    }
  });

test("abandoned paint prefetches release their unread pins after the reply task", async () => {
  let batches = 0;
  const shape = editingProxy(
    { width: 1000, height: 20 },
    (calls) => {
      return fixturePromise(() => {
        batches++;
        return calls.map((call) => call.args[0]);
      });
    },
    () => {},
    () => {},
  );
  try {
    prefetchEditingGeometry(
      shape,
      Array.from({ length: 1000 }, (_, i) => ({ method: "hit", args: [i, 0] })),
    );
    await Bun.sleep(10);
    expect(batches).toBe(1);
    expect(await awaitEditingGeometry(() => shape.hit(0, 0))).toBe(0);
    expect(batches).toBe(2);
  } finally {
    shape.dispose();
  }
});
