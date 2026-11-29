import { defined } from "../invariants.ts";
// Binary envelope for top-level List(of String) binding parameters. The Wren
// embedder writes the small JSON header and lengths, then concatenates UTF-8
// string bytes. Decode the whole string region once, regardless of list size.

const MAGIC = [87, 76, 83, 49]; // WLS1
const NULL_LIST = 0xffffffff;

export function decodeStringLists(
  data: Uint8Array,
  listCount: number,
  withBytes: boolean,
): { header: Record<string, unknown>; lists: (string[] | null)[]; bytes: Uint8Array } {
  const bad = () => new Error("wren bindings: malformed string-list frame");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 0;
  const u32 = () => {
    if (at + 4 > data.length) throw bad();
    const value = view.getUint32(at, true);
    at += 4;
    return value;
  };
  if (data.length < 8 || MAGIC.some((byte, i) => data[i] !== byte)) throw bad();
  at = 4;
  const headerLength = u32();
  if (headerLength > data.length - at) throw bad();
  // Wren strings preserve U+FEFF at the start of the first non-empty item.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(data.subarray(at, at + headerLength)));
  } catch {
    throw bad();
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw bad();
  at += headerLength;

  const lengths: (number[] | null)[] = [];
  let textLength = 0;
  for (let i = 0; i < listCount; i++) {
    const count = u32();
    if (count === NULL_LIST) {
      lengths.push(null);
      continue;
    }
    if (count > Math.floor((data.length - at) / 4)) throw bad();
    const items: number[] = [];
    for (let j = 0; j < count; j++) {
      const length = u32();
      textLength += length;
      if (!Number.isSafeInteger(textLength)) throw bad();
      items.push(length);
    }
    lengths.push(items);
  }
  const blobLength = u32();
  if (blobLength !== textLength || blobLength > data.length - at) throw bad();
  let decoded: string;
  try {
    decoded = decoder.decode(data.subarray(at, at + blobLength));
  } catch {
    throw bad();
  }
  at += blobLength;
  if (!withBytes && at !== data.length) throw bad();

  let index = 0;
  const lists = lengths.map((items) => {
    if (items === null) return null;
    return items.map((length) => {
      const start = index;
      let bytes = 0;
      while (bytes < length && index < decoded.length) {
        const point = defined(decoded.codePointAt(index), "decoded.codePointAt(index) must exist");
        bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
        index += point > 0xffff ? 2 : 1;
      }
      if (bytes !== length) throw bad();
      return decoded.slice(start, index);
    });
  });
  if (index !== decoded.length) throw bad();
  return {
    header: parsed as Record<string, unknown>,
    lists,
    bytes: withBytes ? data.slice(at) : new Uint8Array(0),
  };
}
