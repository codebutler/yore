import { describe, expect, test } from "bun:test";
import {
  acquireResourceLock,
  createMemoryLockManager,
  resourceLocksSupported,
} from "./resource-lock.ts";

describe("resourceLocksSupported", () => {
  test("false with no navigator.locks and no injection", () => {
    expect(resourceLocksSupported()).toBe(false);
  });

  test("true when a manager is injected", () => {
    expect(resourceLocksSupported(createMemoryLockManager())).toBe(true);
  });
});

describe("acquireResourceLock (no LockManager)", () => {
  test("fail-open: returns a no-op held lock", async () => {
    const lock = await acquireResourceLock("yore.test.a");
    expect(lock).not.toBeNull();
    expect(lock!.name).toBe("yore.test.a");
    expect(lock!.held).toBe(true);
    await lock!.release();
    expect(lock!.held).toBe(false);
    // second release is fine
    await lock!.release();
    expect(lock!.held).toBe(false);
  });

  test("rejects an empty name", async () => {
    expect(acquireResourceLock("")).rejects.toThrow(/name is required/);
  });
});

describe("acquireResourceLock (memory LockManager)", () => {
  test("first acquirer wins; second with ifAvailable gets null", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.machines.vm:1", { locks });
    expect(a?.held).toBe(true);

    const b = await acquireResourceLock("yore.machines.vm:1", { locks });
    expect(b).toBeNull();

    await a!.release();
    const c = await acquireResourceLock("yore.machines.vm:1", { locks });
    expect(c?.held).toBe(true);
    await c!.release();
  });

  test("different names do not contend", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.machines.vm:a", { locks });
    const b = await acquireResourceLock("yore.machines.vm:b", { locks });
    expect(a?.held).toBe(true);
    expect(b?.held).toBe(true);
    await a!.release();
    await b!.release();
  });

  test("release is idempotent and frees the name for the next acquirer", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.test.idem", { locks });
    await a!.release();
    await a!.release();
    const b = await acquireResourceLock("yore.test.idem", { locks });
    expect(b?.held).toBe(true);
    await b!.release();
  });

  test("ifAvailable:false waits until the holder releases", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.test.wait", { locks });
    expect(a?.held).toBe(true);

    let got: Awaited<ReturnType<typeof acquireResourceLock>> | undefined;
    const pending = acquireResourceLock("yore.test.wait", { locks, ifAvailable: false }).then(
      (l) => {
        got = l;
        return l;
      },
    );

    // Still held by `a` — waiter must not have resolved yet.
    await Promise.resolve();
    expect(got).toBeUndefined();

    await a!.release();
    const b = await pending;
    expect(b?.held).toBe(true);
    expect(b?.name).toBe("yore.test.wait");
    await b!.release();
  });
});
