import { requiredValue as checkedInvariant } from "../required-value.ts";
// Save states need access to a cartridge's mutable globals as well as its
// imported linear memory. Export otherwise-private globals before compiling.
// This is a small WASM section rewrite, not an engine-specific patch to bytes.
function readUnsigned(bytes: Uint8Array, offset: number): [number, number] {
  let value = 0;
  let shift = 0;
  for (;;) {
    if (offset >= bytes.length || shift > 28) throw new Error("Invalid WASM section length");
    const byte = bytes[offset++];
    if (byte === undefined) throw new Error("Truncated WASM-4 LEB integer");
    value |= (byte & 127) << shift;
    if ((byte & 128) === 0) return [value >>> 0, offset];
    shift += 7;
  }
}

function unsigned(value: number): number[] {
  const result: number[] = [];
  do {
    const byte = value & 127;
    value >>>= 7;
    result.push(value ? byte | 128 : byte);
  } while (value);
  return result;
}

function skipName(bytes: Uint8Array, offset: number): number {
  const [length, next] = readUnsigned(bytes, offset);
  if (next + length > bytes.length) throw new Error("Invalid WASM name");
  return next + length;
}

function skipLimits(bytes: Uint8Array, offset: number): number {
  const [flags, next] = readUnsigned(bytes, offset);
  const [, minimumEnd] = readUnsigned(bytes, next);
  return flags & 1 ? readUnsigned(bytes, minimumEnd)[1] : minimumEnd;
}

function importedGlobals(payload: Uint8Array): number {
  let [count, offset] = readUnsigned(payload, 0);
  let globals = 0;
  while (count-- > 0) {
    offset = skipName(payload, skipName(payload, offset));
    const kind = payload[offset++];
    if (kind === 0) offset = readUnsigned(payload, offset)[1];
    else if (kind === 1) offset = skipLimits(payload, offset + 1);
    else if (kind === 2) offset = skipLimits(payload, offset);
    else if (kind === 3) {
      globals++;
      offset += 2;
    } else throw new Error("Unsupported WASM import kind");
  }
  return globals;
}

interface Section {
  id: number;
  payload: Uint8Array;
}

function section(id: number, payload: Uint8Array): number[] {
  return [id, ...unsigned(payload.length), ...payload];
}

export function exportWasm4Globals(bytes: Uint8Array): Uint8Array {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0 ||
    bytes[1] !== 97 ||
    bytes[2] !== 115 ||
    bytes[3] !== 109 ||
    bytes[4] !== 1 ||
    bytes[5] !== 0 ||
    bytes[6] !== 0 ||
    bytes[7] !== 0
  )
    throw new Error("Invalid WASM-4 cartridge binary");
  const sections: Section[] = [];
  let imported = 0;
  let defined = 0;
  let exportIndex = -1;
  let offset = 8;
  while (offset < bytes.length) {
    const id = checkedInvariant(bytes[offset++], "required bytes[offset++]");
    const [length, next] = readUnsigned(bytes, offset);
    const end = next + length;
    if (end > bytes.length) throw new Error("Invalid WASM section boundary");
    const payload = bytes.subarray(next, end);
    if (id === 2) imported = importedGlobals(payload);
    if (id === 6) defined = readUnsigned(payload, 0)[0];
    if (id === 7) exportIndex = sections.length;
    sections.push({ id, payload });
    offset = end;
  }
  if (!defined) return bytes;

  const existing =
    exportIndex < 0
      ? null
      : checkedInvariant(sections[exportIndex], "required sections[exportIndex]").payload;
  const [existingCount, existingStart] = existing ? readUnsigned(existing, 0) : [0, 0];
  const names = new Set<string>();
  const exported = new Set<number>();
  if (existing) {
    let cursor = existingStart;
    for (let index = 0; index < existingCount; index++) {
      const nameStart = cursor;
      cursor = skipName(existing, cursor);
      names.add(
        new TextDecoder().decode(existing.subarray(readUnsigned(existing, nameStart)[1], cursor)),
      );
      const kind = checkedInvariant(existing[cursor++], "required existing[cursor++]");
      const [item, next] = readUnsigned(existing, cursor);
      cursor = next;
      if (kind === 3) exported.add(item);
    }
  }
  const added: number[] = [];
  let addedCount = 0;
  for (let index = imported; index < imported + defined; index++) {
    if (exported.has(index)) continue;
    let name = `__wasm4_global_${String(index)}`;
    while (names.has(name)) name += "_";
    names.add(name);
    const encoded = new TextEncoder().encode(name);
    added.push(...unsigned(encoded.length), ...encoded, 3, ...unsigned(index));
    addedCount++;
  }
  if (!addedCount) return bytes;
  const payload = Uint8Array.from([
    ...unsigned(existingCount + addedCount),
    ...(existing ? existing.subarray(existingStart) : []),
    ...added,
  ]);
  if (exportIndex >= 0) sections[exportIndex] = { id: 7, payload };
  else {
    const before = sections.findIndex((item) => item.id > 7);
    sections.splice(before < 0 ? sections.length : before, 0, { id: 7, payload });
  }
  return Uint8Array.from([
    ...bytes.subarray(0, 8),
    ...sections.flatMap((item) => section(item.id, item.payload)),
  ]);
}
