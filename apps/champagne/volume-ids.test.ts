import { describe, expect, test } from "bun:test";
import { FIRST_ID, SESSION_FIRST, createIdMap, type IdStore } from "./volume-ids.ts";

function store(initial: string | null, failRead = false) {
  let text = initial;
  const writes: string[] = [];
  const s: IdStore = {
    read: () => (failRead ? Promise.reject(new Error("EIO: disk")) : Promise.resolve(text)),
    write: (next) => {
      text = next;
      writes.push(next);
      return Promise.resolve();
    },
  };
  return { s, writes, text: () => text };
}

describe("the volume's id map", () => {
  test("starts empty only when nothing is saved, and saves what it gives out", async () => {
    const { s, writes, text } = store(null);
    const ids = createIdMap(s, 0);
    const map = await ids.ready();
    expect(map.persistent).toBe(true);
    expect(map.idFor("i:a")).toBe(FIRST_ID);
    expect(map.idFor("i:b")).toBe(FIRST_ID + 1);
    expect(map.idFor("i:a")).toBe(FIRST_ID);
    await ids.flush();
    expect(writes).toHaveLength(1);
    const again = await createIdMap(store(text()).s).ready();
    expect(again.idFor("i:b")).toBe(FIRST_ID + 1);
    expect(again.keyOf(FIRST_ID)).toBe("i:a");
  });

  test("a map that can't be read is never written over; the session's ids are its own", async () => {
    for (const { s, writes } of [
      store('{"ids": {"i:a": 16}, "next": 17}', true),
      store("{not json"),
    ]) {
      const ids = createIdMap(s, 0);
      const map = await ids.ready();
      expect(map.persistent).toBe(false);
      expect(map.idFor("i:x")).toBeGreaterThanOrEqual(SESSION_FIRST);
      await ids.flush();
      expect(writes).toEqual([]);
    }
  });

  test("a forgotten number is never given out again", async () => {
    const { s, text } = store(null);
    const ids = createIdMap(s, 0);
    const map = await ids.ready();
    const gone = map.idFor("i:gone");
    map.forget("i:gone");
    expect(map.keyOf(gone)).toBeNull();
    expect(map.idFor("i:new")).not.toBe(gone);
    await ids.flush();
    const again = await createIdMap(store(text()).s).ready();
    expect(again.idFor("i:newer")).toBeGreaterThan(gone + 1);
  });

  test("changes are saved together, after the delay or on flush", async () => {
    const { s, writes } = store(null);
    const ids = createIdMap(s, 60_000);
    const map = await ids.ready();
    for (let i = 0; i < 50; i++) map.idFor("i:" + String(i));
    expect(writes).toHaveLength(0);
    await ids.flush();
    expect(writes).toHaveLength(1);
    await ids.flush();
    expect(writes).toHaveLength(1);
  });
});
