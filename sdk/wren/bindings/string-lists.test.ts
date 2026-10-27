import { expect, test } from "bun:test";
import { decodeStringLists } from "./string-lists.ts";

const encoder = new TextEncoder();

function frame(header: object, lists: (string[] | null)[], raw = new Uint8Array(0)): Uint8Array {
  const out: number[] = [87, 76, 83, 49];
  const u32 = (n: number) => out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
  const json = encoder.encode(JSON.stringify(header));
  u32(json.length);
  out.push(...json);
  const texts: Uint8Array[] = [];
  for (const list of lists) {
    u32(list === null ? 0xffffffff : list.length);
    for (const item of list ?? []) {
      const bytes = encoder.encode(item);
      texts.push(bytes);
      u32(bytes.length);
    }
  }
  u32(texts.reduce((sum, part) => sum + part.length, 0));
  for (const part of texts) out.push(...part);
  out.push(...raw);
  return new Uint8Array(out);
}

test("bulk lists preserve Unicode, embedded separators, empties, null and raw bytes", () => {
  const raw = new Uint8Array([0, 10, 128, 255]);
  expect(
    decodeStringLists(frame({ self: "h1", tag: "x" }, [["a:\n🎵\0", ""], null], raw), 2, true),
  ).toEqual({ header: { self: "h1", tag: "x" }, lists: [["a:\n🎵\0", ""], null], bytes: raw });
});

test("bulk lists preserve a leading BOM in the first non-empty item", () => {
  for (const values of [
    ["\uFEFFx", "y"],
    ["", "\uFEFFx"],
  ]) {
    expect(decodeStringLists(frame({}, [values]), 1, false).lists).toEqual([values]);
  }
});

test("bulk lists reject malformed lengths and split code points", () => {
  const valid = frame({}, [["🎵"]]);
  const broken = valid.slice();
  broken[0] = 0;
  expect(() => decodeStringLists(broken, 1, false)).toThrow("malformed");
  expect(() => decodeStringLists(valid.subarray(0, 10), 1, false)).toThrow("malformed");
  const split = valid.slice();
  // The first item's length follows magic, header length, header and count.
  const itemLengthAt = 8 + encoder.encode("{}").length + 4;
  split[itemLengthAt] = 1;
  const blobLengthAt = itemLengthAt + 4;
  split[blobLengthAt] = 1;
  expect(() => decodeStringLists(split, 1, true)).toThrow("malformed");
  expect(() => decodeStringLists(new Uint8Array([...valid, 0]), 1, false)).toThrow("malformed");
});
