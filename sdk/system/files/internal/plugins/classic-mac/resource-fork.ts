// Classic Mac resource fork — the resource map format ('Inside
// Macintosh: More Macintosh Toolbox', ch. 1). Read-only parser plus a
// minimal deterministic builder (test fixtures + synthetic forks; no
// name list, no attributes). Pure leaf module — bun-tested.
//
// Layout:
//   header:  dataOffset(4) mapOffset(4) dataLength(4) mapLength(4)
//   data:    per resource: length(4) then bytes
//   map:     16-byte header copy, next-handle(4), file-ref(2), attrs(2),
//            typeListOffset(2, from map start), nameListOffset(2)
//   types:   count-1(2), then per type: type(4) count-1(2)
//            refListOffset(2, from TYPE LIST start)
//   refs:    per resource: id(2) nameOffset(2) attrs(1) dataOffset(3,
//            from data section start) handle(4)
// All integers big-endian; ids are signed 16-bit (custom icons live at
// id −16455).

export interface ResourceRef {
  type: string;
  id: number;
  offset: number; // absolute offset of the resource's length word
  length: number;
}

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined) throw new RangeError(`Resource fork byte ${String(offset)} is missing`);
  return byte;
}

function u16(b: Uint8Array, o: number): number {
  return (byteAt(b, o) << 8) | byteAt(b, o + 1);
}
function i16(b: Uint8Array, o: number): number {
  const v = u16(b, o);
  return v & 0x8000 ? v - 0x10000 : v;
}
function u24(b: Uint8Array, o: number): number {
  return (byteAt(b, o) << 16) | (byteAt(b, o + 1) << 8) | byteAt(b, o + 2);
}
function u32(b: Uint8Array, o: number): number {
  return (
    ((byteAt(b, o) << 24) |
      (byteAt(b, o + 1) << 16) |
      (byteAt(b, o + 2) << 8) |
      byteAt(b, o + 3)) >>>
    0
  );
}
function fourCC(b: Uint8Array, o: number): string {
  return String.fromCharCode(byteAt(b, o), byteAt(b, o + 1), byteAt(b, o + 2), byteAt(b, o + 3));
}

/**
 * Enumerate every resource in a fork. Returns null when the bytes don't
 * look like a resource fork (bad header extents). Malformed inner
 * structures are skipped rather than thrown — forks in the wild carry
 * junk and an icon lookup should degrade, not crash.
 */
export function listResources(fork: Uint8Array): ResourceRef[] | null {
  if (fork.length < 16) return null;
  const dataOffset = u32(fork, 0);
  const mapOffset = u32(fork, 4);
  const mapLength = u32(fork, 12);
  if (mapOffset + mapLength > fork.length || mapOffset < 16) return null;
  if (dataOffset > fork.length) return null;
  const out: ResourceRef[] = [];
  try {
    const typeListOffset = mapOffset + u16(fork, mapOffset + 24);
    const typeCount = (u16(fork, typeListOffset) + 1) & 0xffff;
    if (typeCount > 2048) return null; // implausible — not a real map
    for (let t = 0; t < typeCount; t++) {
      const to = typeListOffset + 2 + t * 8;
      const type = fourCC(fork, to);
      const count = u16(fork, to + 4) + 1;
      const refList = typeListOffset + u16(fork, to + 6);
      for (let r = 0; r < count; r++) {
        const ro = refList + r * 12;
        const id = i16(fork, ro);
        const off = dataOffset + u24(fork, ro + 5);
        if (off + 4 > fork.length) continue;
        const length = u32(fork, off);
        if (off + 4 + length > fork.length) continue;
        out.push({ type, id, offset: off, length });
      }
    }
  } catch {
    return out.length ? out : null;
  }
  return out;
}

/** Bytes of one resource, or null. */
export function getResource(fork: Uint8Array, type: string, id: number): Uint8Array | null {
  const refs = listResources(fork);
  if (!refs) return null;
  const ref = refs.find((r) => r.type === type && r.id === id);
  if (!ref) return null;
  return fork.subarray(ref.offset + 4, ref.offset + 4 + ref.length);
}

/**
 * Build a minimal valid resource fork (deterministic; empty name list,
 * zero attributes). Fixture builder for tests and synthetic forks.
 */
export function buildResourceFork(
  resources: { type: string; id: number; bytes: Uint8Array }[],
): Uint8Array<ArrayBuffer> {
  // Group by type, preserving first-seen type order.
  const byType = new Map<string, { id: number; bytes: Uint8Array }[]>();
  for (const r of resources) {
    const list = byType.get(r.type) || [];
    list.push(r);
    byType.set(r.type, list);
  }
  const dataSize = resources.reduce((n, r) => n + 4 + r.bytes.length, 0);
  const typeList = 2 + byType.size * 8;
  const refList = resources.length * 12;
  const mapLength = 28 + typeList + refList + 0; // +0: empty name list
  const dataOffset = 256; // classic default header padding
  const mapOffset = dataOffset + dataSize;
  const out = new Uint8Array(mapOffset + mapLength);

  const putU16 = (o: number, v: number) => {
    out[o] = (v >> 8) & 0xff;
    out[o + 1] = v & 0xff;
  };
  const putU24 = (o: number, v: number) => {
    out[o] = (v >> 16) & 0xff;
    out[o + 1] = (v >> 8) & 0xff;
    out[o + 2] = v & 0xff;
  };
  const putU32 = (o: number, v: number) => {
    out[o] = (v >>> 24) & 0xff;
    out[o + 1] = (v >>> 16) & 0xff;
    out[o + 2] = (v >>> 8) & 0xff;
    out[o + 3] = v & 0xff;
  };
  const putCC = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i) & 0xff;
  };

  putU32(0, dataOffset);
  putU32(4, mapOffset);
  putU32(8, dataSize);
  putU32(12, mapLength);

  // Data section (+ record each resource's data offset).
  const dataOffsets = new Map<{ id: number; bytes: Uint8Array }, number>();
  let d = dataOffset;
  for (const list of byType.values()) {
    for (const r of list) {
      dataOffsets.set(r, d - dataOffset);
      putU32(d, r.bytes.length);
      out.set(r.bytes, d + 4);
      d += 4 + r.bytes.length;
    }
  }

  // Map header: copy of file header + zeros; type list offset @24,
  // name list offset @26 (points past the refs — empty).
  out.set(out.subarray(0, 16), mapOffset);
  putU16(mapOffset + 24, 28);
  putU16(mapOffset + 26, 28 + typeList + refList);

  const typeListOffset = mapOffset + 28;
  putU16(typeListOffset, byType.size - 1);
  let to = typeListOffset + 2;
  let refOff = typeList; // ref-list offsets are relative to the type list
  const refBase = typeListOffset;
  let ro = refBase + typeList;
  for (const [type, list] of byType) {
    putCC(to, type);
    putU16(to + 4, list.length - 1);
    putU16(to + 6, refOff);
    to += 8;
    for (const r of list) {
      putU16(ro, r.id & 0xffff);
      putU16(ro + 2, 0xffff); // no name
      out[ro + 4] = 0; // attrs
      const offset = dataOffsets.get(r);
      if (offset === undefined) throw new Error("Resource has no data offset");
      putU24(ro + 5, offset);
      putU32(ro + 8, 0);
      ro += 12;
      refOff += 12;
    }
  }
  return out;
}
