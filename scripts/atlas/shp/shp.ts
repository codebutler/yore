// Strict ESRI shapefile (.shp) reader: Point (1), PointZ (11), PolyLine (3), PolyLineZ (13) and Polygon (5) records,
// plus null records. The .shx is ignored; records are walked in order and
// must be numbered 1, 2, 3 … (the same numbers the DBF's messages use for its
// rows, row i being record i+1). The whole file is one Uint8Array (see dbf.ts's
// scale note: TIGER 2007+ shapefiles are per county). Headers are big-endian, contents little-endian.
// Each caller names the shape types it accepts, so a file of another kind
// fails the build with its source named. Pure and headless.

export type ShapeType = 1 | 3 | 5 | 11 | 13;
/** Each part is flat x,y pairs in the file's units; a null record has no parts. */
export interface ShpRecord {
  readonly parts: readonly Float64Array[];
}
export interface ShpFile {
  type: ShapeType;
  bbox: [number, number, number, number];
  records: ShpRecord[];
}

export function readShp(
  bytes: Uint8Array,
  opts: { accept: readonly ShapeType[]; what: string },
): ShpFile {
  const { what, accept } = opts;
  if (bytes.length < 100) throw new Error(`${what}: shp truncated (${String(bytes.length)} bytes)`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const code = dv.getInt32(0, false);
  if (code !== 9994) throw new Error(`${what}: shp file code ${String(code)}, expected 9994`);
  const version = dv.getInt32(28, true);
  if (version !== 1000) throw new Error(`${what}: shp version ${String(version)}, expected 1000`);
  const type = dv.getInt32(32, true);
  if (!(accept as readonly number[]).includes(type))
    throw new Error(
      `${what}: shape type ${String(type)} not accepted (accepts ${accept.join(", ")})`,
    );
  const end = dv.getInt32(24, false) * 2;
  if (end < 100 || end > bytes.length)
    throw new Error(
      `${what}: shp truncated (header says ${String(end)} bytes, have ${String(bytes.length)})`,
    );
  const bbox: [number, number, number, number] = [
    dv.getFloat64(36, true),
    dv.getFloat64(44, true),
    dv.getFloat64(52, true),
    dv.getFloat64(60, true),
  ];

  const records: ShpRecord[] = [];
  let at = 100;
  while (at < end) {
    const n = records.length + 1;
    if (at + 8 > end) throw new Error(`${what}: record ${String(n)} truncated (header)`);
    const number = dv.getInt32(at, false);
    if (number !== n)
      throw new Error(
        `${what}: record ${String(number)} out of order, expected record ${String(n)}`,
      );
    const length = dv.getInt32(at + 4, false) * 2;
    const start = at + 8;
    if (length < 4 || start + length > end)
      throw new Error(
        `${what}: record ${String(n)} truncated (length ${String(length)}, ${String(end - start)} left)`,
      );
    const rtype = dv.getInt32(start, true);
    if (rtype === 0) {
      records.push({ parts: [] });
    } else if ((type === 1 || type === 11) && rtype === type) {
      if (type === 1 ? length !== 20 : length !== 28 && length !== 36)
        throw new Error(`${what}: invalid point length at record ${String(n)}`);
      records.push({
        parts: [Float64Array.of(dv.getFloat64(start + 4, true), dv.getFloat64(start + 12, true))],
      });
    } else {
      if (rtype !== type)
        throw new Error(
          `${what}: record ${String(n)} has shape type ${String(rtype)}, file is ${String(type)}`,
        );
      if (length < 44)
        throw new Error(`${what}: record ${String(n)} truncated (${String(length)} bytes)`);
      const numParts = dv.getInt32(start + 36, true);
      const numPoints = dv.getInt32(start + 40, true);
      if (numParts < 0 || numPoints < 0 || 44 + numParts * 4 + numPoints * 16 > length)
        throw new Error(
          `${what}: record ${String(n)} truncated (${String(numParts)} parts, ${String(numPoints)} points in ${String(length)} bytes)`,
        );
      if (type === 13) {
        // PolyLineZ has a required Z range and array and an optional M section.
        const section = 16 + numPoints * 8;
        const withZ = 44 + numParts * 4 + numPoints * 16 + section;
        if (length !== withZ && length !== withZ + section)
          throw new Error(`${what}: invalid PolyLineZ length at record ${String(n)}`);
      }
      const idx: number[] = [];
      for (let p = 0; p < numParts; p++) idx.push(dv.getInt32(start + 44 + p * 4, true));
      if (numParts > 0 && idx[0] !== 0)
        throw new Error(
          `${what}: record ${String(n)} first part starts at ${String(idx[0])}, not 0`,
        );
      idx.push(numPoints);
      const pts = start + 44 + numParts * 4;
      const parts: Float64Array[] = [];
      for (let p = 0; p < numParts; p++) {
        const a = idx[p] ?? 0;
        const b = idx[p + 1] ?? 0;
        if (a < 0 || b < a || b > numPoints)
          throw new Error(
            `${what}: record ${String(n)} part ${String(p)} indexes ${String(a)}..${String(b)} of ${String(numPoints)}`,
          );
        const out = new Float64Array((b - a) * 2);
        for (let k = a; k < b; k++) {
          out[(k - a) * 2] = dv.getFloat64(pts + k * 16, true);
          out[(k - a) * 2 + 1] = dv.getFloat64(pts + k * 16 + 8, true);
        }
        parts.push(out);
      }
      records.push({ parts });
    }
    at = start + length;
  }
  return { type: type as ShapeType, bbox, records };
}
