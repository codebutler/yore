import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  WindowMountCache,
  WindowMountCacheDisposedError,
  WindowMountCacheStaleError,
} from "./window-mount-cache.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

interface Value {
  readonly id: number;
  live: boolean;
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const currentTimer = () => timer;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("promise did not settle"));
        }, 250);
      }),
    ]);
  } finally {
    const pendingTimer = currentTimer();
    if (pendingTimer !== null) clearTimeout(pendingTimer);
  }
}

test("concurrent callers share one pending mount and retain its live value", async () => {
  let creates = 0;
  const gate = deferred<Value>();
  const cache = new WindowMountCache<string, Value>(
    (value) => value.live,
    () => {},
    () => {},
  );
  const create = () => {
    creates++;
    return gate.promise;
  };

  const first = cache.mount("calc", create);
  const second = cache.mount("calc", create);
  const value = { id: 1, live: true };
  gate.resolve(value);

  expect(await first).toBe(value);
  expect(await second).toBe(value);
  expect(creates).toBe(1);
  expect(cache.get("calc")).toBe(value);
});

test("a cleared pending mount rejects promptly and cannot replace or leak past a reentrant mount", async () => {
  const oldGate = deferred<Value>();
  const disposed: number[] = [];
  const replacement = { id: 2, live: true };
  const cache = new WindowMountCache<string, Value>(
    (value) => value.live,
    (value) => disposed.push(value.id),
    () => {},
  );

  const oldMount = cache.mount("calc", () => oldGate.promise);
  cache.clear("calc");
  {
    expect(oldMount).rejects.toBeInstanceOf(WindowMountCacheStaleError);
    await Promise.resolve();
  }

  const newMount = cache.mount("calc", () => fixturePromise(() => replacement));
  expect(await newMount).toBe(replacement);

  oldGate.resolve({ id: 1, live: true });
  await Promise.resolve();
  await Promise.resolve();
  expect(cache.get("calc")).toBe(replacement);
  expect(disposed).toEqual([1]);
});

test("dispose rejects every pending caller promptly and retires late values", async () => {
  const gate = deferred<Value>();
  const disposed: number[] = [];
  const cache = new WindowMountCache<string, Value>(
    (value) => value.live,
    (value) => disposed.push(value.id),
    () => {},
  );
  const pending = cache.mount("calc", () => gate.promise);

  cache.dispose();
  {
    expect(pending).rejects.toBeInstanceOf(WindowMountCacheDisposedError);
    await Promise.resolve();
  }

  gate.resolve({ id: 3, live: true });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(disposed).toEqual([3]);
  {
    expect(
      cache.mount("calc", () => fixturePromise(() => ({ id: 4, live: true }))),
    ).rejects.toBeInstanceOf(WindowMountCacheDisposedError);
    await Promise.resolve();
  }
});

test("dispose attempts every retained value even when one cleanup throws", async () => {
  const disposed: number[] = [];
  const cache = new WindowMountCache<string, Value>(
    (value) => value.live,
    (value) => {
      disposed.push(value.id);
      if (value.id === 1) throw new Error("first cleanup failed");
    },
    () => {},
  );
  await cache.mount("first", () => fixturePromise(() => ({ id: 1, live: true })));
  await cache.mount("second", () => fixturePromise(() => ({ id: 2, live: true })));

  expect(() => {
    cache.dispose();
  }).toThrow("first cleanup failed");
  expect(disposed).toEqual([1, 2]);
  expect(cache.disposed).toBe(true);
});

test("a throwing liveness check rejects the caller, removes its exact entry, and cleans its value", async () => {
  const disposed: number[] = [];
  const cache = new WindowMountCache<string, Value>(
    () => {
      throw new Error("liveness failed");
    },
    (value) => disposed.push(value.id),
    () => {},
  );

  {
    expect(
      bounded(cache.mount("calc", () => fixturePromise(() => ({ id: 5, live: true })))),
    ).rejects.toThrow("liveness failed");
    await Promise.resolve();
  }
  expect(disposed).toEqual([5]);
  expect(cache.get("calc")).toBeNull();
});

test("throwing cleanup after stale settlement is reported without delaying either generation", async () => {
  const oldGate = deferred<Value>();
  const reports: unknown[] = [];
  const replacement = { id: 7, live: true };
  const cache = new WindowMountCache<string, Value>(
    (value) => value.live,
    (value) => {
      if (value.id === 6) throw new Error("stale cleanup failed");
    },
    (error) => reports.push(error),
  );

  const oldMount = cache.mount("calc", () => oldGate.promise);
  cache.clear("calc");
  {
    expect(bounded(oldMount)).rejects.toBeInstanceOf(WindowMountCacheStaleError);
    await Promise.resolve();
  }
  expect(await bounded(cache.mount("calc", () => fixturePromise(() => replacement)))).toBe(
    replacement,
  );

  oldGate.resolve({ id: 6, live: true });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(cache.get("calc")).toBe(replacement);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toBeInstanceOf(AggregateError);
  expect((reports[0] as AggregateError).errors[1]).toHaveProperty(
    "message",
    "stale cleanup failed",
  );
});

test("throwing cleanup after disposal is reported while the caller rejects promptly", async () => {
  const gate = deferred<Value>();
  const reports: unknown[] = [];
  const cache = new WindowMountCache<string, Value>(
    (value) => value.live,
    () => {
      throw new Error("disposed cleanup failed");
    },
    (error) => reports.push(error),
  );
  const pending = cache.mount("calc", () => gate.promise);

  cache.dispose();
  {
    expect(bounded(pending)).rejects.toBeInstanceOf(WindowMountCacheDisposedError);
    await Promise.resolve();
  }
  gate.resolve({ id: 8, live: true });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(reports).toHaveLength(1);
  expect(reports[0]).toBeInstanceOf(AggregateError);
  expect((reports[0] as AggregateError).errors[1]).toHaveProperty(
    "message",
    "disposed cleanup failed",
  );
});
