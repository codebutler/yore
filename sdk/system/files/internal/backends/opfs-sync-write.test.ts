import { describe, expect, test } from "bun:test";
import { writeThrough, type SyncAccessHandle } from "./opfs-sync-write.ts";
import { APPEND_NOT_UNDONE } from "./tree-store.ts";

/** A sync access handle over bytes in memory, with room for `quota` bytes.
 *  Like Chrome's, a write fills what room is left and the next one throws
 *  QuotaExceededError, so a large append fails after earlier pieces land. */
function fakeHandle(
  initial: number[],
  quota: number,
  faults: { truncate?: boolean; getSize?: boolean } = {},
) {
  let bytes = Uint8Array.from(initial);
  const calls: string[] = [];
  let closed = false;
  const handle: SyncAccessHandle = {
    getSize() {
      if (faults.getSize)
        throw Object.assign(new Error("handle gone"), { name: "InvalidStateError" });
      return bytes.length;
    },
    truncate(size) {
      calls.push(`truncate ${String(size)}`);
      if (faults.truncate)
        throw Object.assign(new Error("cannot truncate"), { name: "InvalidStateError" });
      bytes = bytes.slice(0, size);
    },
    write(buffer, { at }) {
      const room = quota - at;
      if (room <= 0)
        throw Object.assign(new Error("No space available"), { name: "QuotaExceededError" });
      const n = Math.min(room, buffer.length);
      const next = new Uint8Array(Math.max(bytes.length, at + n));
      next.set(bytes);
      next.set(buffer.subarray(0, n), at);
      bytes = next;
      return n;
    },
    flush() {
      calls.push("flush");
    },
    close() {
      closed = true;
    },
  };
  return { handle, calls, bytes: () => Array.from(bytes), closed: () => closed };
}

const blob = (values: number[]) => new Blob([Uint8Array.from(values)]);
const failure = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => error as Error,
  );

describe("writing through a sync access handle", () => {
  test("an append that runs out of room part way leaves the file as it was", async () => {
    const fake = fakeHandle([1, 2], 5);
    const error = await failure(writeThrough(fake.handle, blob([3, 4, 5, 6, 7]), true));
    expect(error?.name).toBe("QuotaExceededError");
    expect(fake.bytes()).toEqual([1, 2]);
    expect(fake.calls).toContain("truncate 2");
    expect(fake.closed()).toBe(true);
  });

  test("an append that fits lands whole", async () => {
    const fake = fakeHandle([1, 2], 10);
    await writeThrough(fake.handle, blob([3, 4]), true);
    expect(fake.bytes()).toEqual([1, 2, 3, 4]);
    expect(fake.closed()).toBe(true);
  });

  test("an append it cannot take back says so", async () => {
    const fake = fakeHandle([1, 2], 5, { truncate: true });
    const error = await failure(writeThrough(fake.handle, blob([3, 4, 5, 6, 7]), true));
    expect(error?.name).toBe(APPEND_NOT_UNDONE);
    expect(error?.message).toContain("QuotaExceededError");
    expect(error?.message).toContain("could not be taken back");
    expect(fake.closed()).toBe(true);
  });

  test("a handle that cannot report its size is closed and nothing is cut", async () => {
    const fake = fakeHandle([1, 2], 10, { getSize: true });
    const error = await failure(writeThrough(fake.handle, blob([3]), true));
    expect(error?.name).toBe("InvalidStateError");
    expect(fake.calls).toEqual([]);
    expect(fake.bytes()).toEqual([1, 2]);
    expect(fake.closed()).toBe(true);
  });
});
