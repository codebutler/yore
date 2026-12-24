import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// open-write.test.ts — pure helpers + createWriter against an in-memory store.

import { describe, expect, test } from "bun:test";
import {
  asBlob,
  byteLengthOf,
  coalesceBlob,
  createWriter,
  liveWriteSize,
  liveWriteSizes,
  partsByteLength,
  recordParts,
  storedPartsPayload,
  truncateParts,
  type OpenWriteStore,
} from "./open-write.ts";

describe("recordParts / coalesce / truncate", () => {
  test("recordParts reads blobs[] or a single blob", () => {
    const a = new Blob(["aa"]);
    const b = new Blob(["bbb"]);
    expect(recordParts({ blobs: [a, b] })).toEqual([a, b]);
    expect(recordParts({ blob: a })).toEqual([a]);
    expect(recordParts({ blob: a, blobs: [b] })).toEqual([b]); // blobs wins
    expect(recordParts(null)).toEqual([]);
    expect(recordParts({})).toEqual([]);
  });

  test("partsByteLength sums sizes", () => {
    expect(partsByteLength([new Blob(["hi"]), new Blob(["there"])])).toBe(7);
  });

  test("coalesceBlob is a composite view", async () => {
    const blob = coalesceBlob([new Blob(["hel"]), new Blob(["lo"])]);
    expect(blob.size).toBe(5);
    expect(await blob.text()).toBe("hello");
  });

  test("storedPartsPayload keeps one IndexedDB representation", () => {
    const parts = [new Blob(["hel"]), new Blob(["lo"])];
    expect(storedPartsPayload(parts)).toEqual({ blobs: parts });
    expect(storedPartsPayload(parts)).not.toHaveProperty("blob");
    expect(storedPartsPayload([]).blob?.size).toBe(0);
  });

  test("truncateParts slices the last part", async () => {
    const parts = [new Blob(["abcd"]), new Blob(["efgh"])];
    expect(partsByteLength(truncateParts(parts, 0))).toBe(0);
    expect(partsByteLength(truncateParts(parts, 8))).toBe(8);
    const mid = truncateParts(parts, 6);
    expect(partsByteLength(mid)).toBe(6);
    expect(await coalesceBlob(mid).text()).toBe("abcdef");
  });

  test("truncateParts rejects out of range", () => {
    expect(() => truncateParts([new Blob(["x"])], 2)).toThrow(RangeError);
    expect(() => truncateParts([new Blob(["x"])], -1)).toThrow(RangeError);
  });

  test("byteLengthOf / asBlob accept BufferSource", () => {
    const u8 = new Uint8Array([1, 2, 3]);
    expect(byteLengthOf(u8)).toBe(3);
    expect(asBlob(u8).size).toBe(3);
    expect(byteLengthOf(new Blob(["ab"]))).toBe(2);
  });
});

describe("createWriter", () => {
  function memStore(): OpenWriteStore & {
    saved: { parts: Blob[]; size: number } | null;
    saveCount: number;
  } {
    const state: { saved: { parts: Blob[]; size: number; mime?: string } | null } = {
      saved: null,
    };
    let saveCount = 0;
    return {
      get saved() {
        return state.saved;
      },
      get saveCount() {
        return saveCount;
      },
      load() {
        return fixturePromise(() => {
          if (!state.saved) return null;
          return { parts: state.saved.parts.slice(), mime: state.saved.mime };
        });
      },
      save(parts, meta) {
        return fixturePromise(() => {
          saveCount += 1;
          state.saved = { parts: parts.slice(), size: meta.size, mime: meta.mime };
        });
      },
    };
  }

  test("truncate/create starts empty and grows with write", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    expect(w.size).toBe(0);
    expect(store.saved?.size).toBe(0);
    await w.write(new Blob(["hello"]));
    expect(w.size).toBe(5);
    await w.write(new Uint8Array([32, 119, 111])); // " wo"
    expect(w.size).toBe(8);
    await w.close();
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts:105: expected store.saved").parts,
      ).text(),
    ).toBe("hello wo");
  });

  test("append resumes from durable bytes", async () => {
    const store = memStore();
    const w1 = await createWriter("/Home/x.bin", store, { append: false });
    await w1.write(new Blob(["abc"]));
    await w1.abort(); // leave partial

    const w2 = await createWriter("/Home/x.bin", store, { append: true });
    expect(w2.size).toBe(3);
    await w2.write(new Blob(["def"]));
    await w2.close();
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts:118: expected store.saved").parts,
      ).text(),
    ).toBe("abcdef");
  });

  test("close does not re-persist an already-durable write", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    expect(store.saveCount).toBe(1); // create/truncate
    await w.write(new Blob(["abc"]));
    expect(store.saveCount).toBe(2);
    await w.close();
    await w.close();
    expect(store.saveCount).toBe(2);
  });

  test("deferred writes persist once at flush or close", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, {
      append: false,
      deferPersistence: true,
    });
    expect(store.saveCount).toBe(1); // create/truncate remains immediately visible
    await w.write(new Blob(["abc"]));
    await w.write(new Blob(["def"]));
    expect(w.size).toBe(6);
    expect(store.saved?.size).toBe(0);
    await w.flush();
    expect(store.saveCount).toBe(2);
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts:145: expected store.saved").parts,
      ).text(),
    ).toBe("abcdef");
    await w.write(new Blob(["ghi"]));
    await w.close();
    expect(store.saveCount).toBe(3);
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts:149: expected store.saved").parts,
      ).text(),
    ).toBe("abcdefghi");
  });

  test("deferred writes expose live size before they are persisted", async () => {
    const store = memStore();
    const w = await createWriter("/Home/live.bin", store, {
      append: false,
      deferPersistence: true,
    });
    await w.write(new Blob(["abcdefg"]));
    expect(store.saved?.size).toBe(0);
    expect(liveWriteSize("/Home/live.bin")).toBe(7);
    expect(liveWriteSizes()).toContainEqual({ path: "/Home/live.bin", size: 7 });
    await w.close();
    expect(liveWriteSize("/Home/live.bin")).toBeUndefined();
    expect(liveWriteSizes()).not.toContainEqual({ path: "/Home/live.bin", size: 7 });
  });

  test("truncate shrinks durable bytes", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    await w.write(new Blob(["0123456789"]));
    await w.truncate(4);
    expect(w.size).toBe(4);
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts:173: expected store.saved").parts,
      ).text(),
    ).toBe("0123");
  });

  test("writeAt goes over what is there and keeps the parts it does not touch", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    const parts = ["0123", "4567", "89"].map((text) => new Blob([text]));
    for (const part of parts) await w.write(part);
    const text = () => coalesceBlob(store.saved?.parts ?? []).text();
    await w.writeAt(5, new Blob(["ab"]));
    expect(await text()).toBe("01234ab789");
    expect(store.saved?.parts[0]).toBe(requireFixture(parts[0], "the first part"));
    expect(store.saved?.parts.at(-1)).toBe(requireFixture(parts[2], "the last part"));
    await w.writeAt(9, new Blob(["cd"]));
    expect([w.size, store.saved?.size]).toEqual([11, 11]);
    await w.writeAt(13, new Blob(["e"]));
    expect(await text()).toBe("01234ab78cd\0\0e");
    expect(await w.writeAt(-1, new Blob(["x"])).catch((e: unknown) => e)).toBeInstanceOf(
      RangeError,
    );
    await w.close();
  });

  test("size and the stored size agree after write, truncate and a rejected truncate", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    await w.write(new Blob(["0123456789"]));
    expect([w.size, store.saved?.size]).toEqual([10, 10]);
    await w.truncate(3);
    expect([w.size, store.saved?.size]).toEqual([3, 3]);
    expect(await w.truncate(5).catch((e: unknown) => e)).toBeInstanceOf(RangeError);
    expect([w.size, store.saved?.size]).toEqual([3, 3]);
    await w.write(new Uint8Array([65, 66]));
    expect([w.size, store.saved?.size]).toEqual([5, 5]);
    await w.close();
  });

  test("size and stored size stay in agreement when truncate persistence fails or deferred writes truncate and flush", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    await w.write(new Blob(["0123456789"]));
    const save = store.save.bind(store);
    store.save = () => Promise.reject(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
    expect(await w.truncate(4).catch((e: unknown) => e)).toMatchObject({ code: "ENOSPC" });
    expect([w.size, store.saved?.size]).toEqual([10, 10]);
    store.save = save;
    await w.close();

    const deferred = await createWriter("/Home/y.bin", store, {
      append: false,
      deferPersistence: true,
    });
    await deferred.write(new Blob(["abcdef"]));
    expect(deferred.size).toBe(6);
    await deferred.truncate(2);
    expect(deferred.size).toBe(2);
    await deferred.flush();
    expect([deferred.size, store.saved?.size]).toEqual([2, 2]);
    await deferred.close();
  });

  test("a write that cannot be stored is forgotten, and a retry stores it once", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    await w.write(new Blob(["abc"]));
    const save = store.save.bind(store);
    let full = true;
    store.save = (parts, meta) => {
      if (full)
        return Promise.reject(Object.assign(new Error("Not enough storage"), { code: "ENOSPC" }));
      return save(parts, meta);
    };
    const failed = await w.write(new Blob(["def"])).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failed).toMatchObject({ code: "ENOSPC" });
    expect(w.size).toBe(3);
    full = false;
    await w.write(new Blob(["def"]));
    await w.close();
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts: expected store.saved").parts,
      ).text(),
    ).toBe("abcdef");
  });

  test("a write issued while a failing one persists never saves the failed chunk", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    const save = store.save.bind(store);
    let releaseA = () => {};
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let calls = 0;
    const order: string[] = [];
    store.save = async (parts, meta) => {
      calls += 1;
      if (calls === 1) {
        await gateA;
        order.push("A rejected");
        throw Object.assign(new Error("Not enough storage"), { code: "ENOSPC" });
      }
      await save(parts, meta);
      order.push(`saved ${await coalesceBlob(parts).text()}`);
    };
    // A's persist is in flight when B is written.
    const a = w.write(new Blob(["A"])).then(
      () => null,
      (error: unknown) => error,
    );
    const b = w.write(new Blob(["B"]));
    await Promise.resolve();
    releaseA();
    expect(await a).toMatchObject({ code: "ENOSPC" });
    await b;
    expect(order).toEqual(["A rejected", "saved B"]);
    expect(w.size).toBe(1);
    // A retry stores A once, after B.
    await w.write(new Blob(["A"]));
    await w.close();
    expect(
      await coalesceBlob(
        requireFixture(store.saved, "open-write.test.ts: expected store.saved").parts,
      ).text(),
    ).toBe("BA");
  });

  test("write after close rejects", async () => {
    const store = memStore();
    const w = await createWriter("/Home/x.bin", store, { append: false });
    await w.close();
    {
      expect(w.write(new Blob(["x"]))).rejects.toThrow(/EBADF/);
      await Promise.resolve();
    }
  });
});

test("a file that is made once is saved whole, when it is closed", async () => {
  const saved: string[] = [];
  const store: OpenWriteStore = {
    load: () => Promise.resolve(null),
    async save(parts) {
      saved.push(await new Blob(parts).text());
    },
  };
  const write = (path: string) => createWriter(path, store, {}, new Map(), true);
  const writer = await write("/a");
  await writer.write(new Blob(["one "]));
  await writer.flush();
  await writer.write(new Blob(["two"]));
  expect(saved).toEqual([]);
  await writer.close();
  await (await write("/b")).close(); // an empty one is a file too
  expect(saved).toEqual(["one two", ""]);
  // Given up, it is not sent: a part would be taken for the file.
  const given = await write("/c");
  await given.write(new Blob(["part"]));
  await given.abort();
  expect(saved).toHaveLength(2);
});
