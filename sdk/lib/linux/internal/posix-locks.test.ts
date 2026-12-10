import { describe, expect, test } from "bun:test";
import { createPosixLockTable } from "./posix-locks.ts";
import { P9_LOCK_STATUS, P9_LOCK_TYPE } from "./ninep-protocol.ts";

describe("POSIX advisory lock table", () => {
  test("allows shared read locks and blocks conflicting write locks across owners", () => {
    const table = createPosixLockTable();

    expect(
      table.lock("ino-1", {
        locktype: P9_LOCK_TYPE.RDLCK,
        start: 0,
        length: 100,
        procId: 10,
        clientId: "guest",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    // Another process can also take a shared read lock on overlapping bytes
    expect(
      table.lock("ino-1", {
        locktype: P9_LOCK_TYPE.RDLCK,
        start: 50,
        length: 100,
        procId: 20,
        clientId: "guest",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    // A third process requesting an exclusive write lock is blocked
    expect(
      table.lock("ino-1", {
        locktype: P9_LOCK_TYPE.WRLCK,
        start: 75,
        length: 10,
        procId: 30,
        clientId: "guest",
      }),
    ).toBe(P9_LOCK_STATUS.BLOCKED);

    // Tgetlock reports the conflicting lock
    const conflict = table.getlock("ino-1", {
      locktype: P9_LOCK_TYPE.WRLCK,
      start: 75,
      length: 10,
      procId: 30,
      clientId: "guest",
    });
    expect(conflict.locktype).toBe(P9_LOCK_TYPE.RDLCK);
    expect(conflict.procId).toBe(10);
    expect(conflict.start).toBe(0);
    expect(conflict.length).toBe(100);

    // Non-overlapping write lock succeeds
    expect(
      table.lock("ino-1", {
        locktype: P9_LOCK_TYPE.WRLCK,
        start: 150,
        length: 0, // to EOF
        procId: 30,
        clientId: "guest",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);
  });

  test("handles partial unlock splitting, coalescing, and same-owner upgrade/downgrade", () => {
    const table = createPosixLockTable();

    // Whole-file write lock (length = 0 → infinity)
    expect(
      table.lock("ino-2", {
        locktype: P9_LOCK_TYPE.WRLCK,
        start: 0,
        length: 0,
        procId: 1,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    // Unlock a hole [100, 200) inside [0, Infinity)
    expect(
      table.lock("ino-2", {
        locktype: P9_LOCK_TYPE.UNLCK,
        start: 100,
        length: 100,
        procId: 1,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    expect(table.locksForInode("ino-2").map((r) => [r.start, r.end, r.locktype])).toEqual([
      [0, 100, P9_LOCK_TYPE.WRLCK],
      [200, Number.POSITIVE_INFINITY, P9_LOCK_TYPE.WRLCK],
    ]);

    // Another process can lock the unlocked hole [100, 200)
    expect(
      table.lock("ino-2", {
        locktype: P9_LOCK_TYPE.WRLCK,
        start: 100,
        length: 100,
        procId: 2,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    // Downgrade [0, 50) for proc 1 to RDLCK
    expect(
      table.lock("ino-2", {
        locktype: P9_LOCK_TYPE.RDLCK,
        start: 0,
        length: 50,
        procId: 1,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    // Proc 2 can now read-lock [0, 50)
    expect(
      table.lock("ino-2", {
        locktype: P9_LOCK_TYPE.RDLCK,
        start: 0,
        length: 50,
        procId: 2,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.SUCCESS);

    // Release proc 1's locks
    table.releaseOwner("c1", 1);
    const probe = table.getlock("ino-2", {
      locktype: P9_LOCK_TYPE.WRLCK,
      start: 200,
      length: 50,
      procId: 2,
      clientId: "c1",
    });
    expect(probe.locktype).toBe(P9_LOCK_TYPE.UNLCK);
  });

  test("rejects negative offsets and invalid lock types with P9_LOCK_STATUS.ERROR", () => {
    const table = createPosixLockTable();
    expect(
      table.lock("ino-3", {
        locktype: 99,
        start: 0,
        length: 10,
        procId: 1,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.ERROR);
    expect(
      table.lock("ino-3", {
        locktype: P9_LOCK_TYPE.WRLCK,
        start: -1,
        length: 10,
        procId: 1,
        clientId: "c1",
      }),
    ).toBe(P9_LOCK_STATUS.ERROR);
  });
});
