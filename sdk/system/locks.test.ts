import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { acquireResourceLock, createMemoryLockManager, resourceLocksSupported } from "./locks.ts";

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
    expect(requireFixture(lock, "locks.test.ts:18: expected lock").name).toBe("yore.test.a");
    expect(requireFixture(lock, "locks.test.ts:19: expected lock").held).toBe(true);
    await requireFixture(lock, "locks.test.ts:20: expected lock").release();
    expect(requireFixture(lock, "locks.test.ts:21: expected lock").held).toBe(false);
    // second release is fine
    await requireFixture(lock, "locks.test.ts:23: expected lock").release();
    expect(requireFixture(lock, "locks.test.ts:24: expected lock").held).toBe(false);
  });

  test("rejects an empty name", () => {
    return fixturePromise(() => {
      expect(acquireResourceLock("")).rejects.toThrow(/name is required/);
    });
  });
});

describe("acquireResourceLock (memory LockManager)", () => {
  test("first acquirer wins; second with ifAvailable gets null", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.machines.vm:1", { locks });
    expect(a?.held).toBe(true);

    const b = await acquireResourceLock("yore.machines.vm:1", { locks });
    expect(b).toBeNull();

    await requireFixture(a, "locks.test.ts:41: expected a").release();
    const c = await acquireResourceLock("yore.machines.vm:1", { locks });
    expect(c?.held).toBe(true);
    await requireFixture(c, "locks.test.ts:44: expected c").release();
  });

  test("different names do not contend", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.machines.vm:a", { locks });
    const b = await acquireResourceLock("yore.machines.vm:b", { locks });
    expect(a?.held).toBe(true);
    expect(b?.held).toBe(true);
    await requireFixture(a, "locks.test.ts:53: expected a").release();
    await requireFixture(b, "locks.test.ts:54: expected b").release();
  });

  test("release is idempotent and frees the name for the next acquirer", async () => {
    const locks = createMemoryLockManager();
    const a = await acquireResourceLock("yore.test.idem", { locks });
    await requireFixture(a, "locks.test.ts:60: expected a").release();
    await requireFixture(a, "locks.test.ts:61: expected a").release();
    const b = await acquireResourceLock("yore.test.idem", { locks });
    expect(b?.held).toBe(true);
    await requireFixture(b, "locks.test.ts:64: expected b").release();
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

    await requireFixture(a, "locks.test.ts:84: expected a").release();
    const b = await pending;
    expect(b?.held).toBe(true);
    expect(b?.name).toBe("yore.test.wait");
    await requireFixture(b, "locks.test.ts:88: expected b").release();
  });
});
