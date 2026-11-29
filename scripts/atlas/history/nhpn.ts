// NHPN v1995 (the FHWA National Highway Planning Network, 1995 vintage) as
// links: each shape of NHPN_1996.shp with its attributes from the sidecar
// table NHPN_T01.DBF, joined on the shape table's ID = T01's LINKID (the
// shapefile's own table holds no signs or states). The .prj says WGS84; it is
// read as NAD83 (the spec's Datum rule: the two differ by about a metre).
// Every shape must find its T01 row and every row its shape; a missing field,
// a duplicate id or an unmatched id throws. Pure and headless.

import { assertFields, type DbfTable } from "../shp/dbf.ts";
import type { Shapefile } from "../shp/shapefile.ts";

export interface NhpnLink {
  linkId: number;
  state: number;
  /** The non-blank SIGN1..3 values, in that order ("I95", "U1", "S15"). */
  signs: string[];
  miles: number;
  /** Degrees lon/lat, consecutive duplicates removed. */
  line: [number, number][];
}

const SIGNS = ["SIGN1", "SIGN2", "SIGN3"] as const;

function whole(v: unknown, what: string, field: string, id: number | string): number {
  if (typeof v !== "number" || !Number.isInteger(v))
    throw new Error(`${what}: ${field} of ${String(id)} is ${String(v)}, not a whole number`);
  return v;
}

export function nhpnLinks(shapes: Shapefile, t01: DbfTable): NhpnLink[] {
  if (shapes.crs.kind !== "geographic")
    throw new Error(`nhpn: expected a geographic .prj, got ${shapes.crs.kind}`);
  assertFields(shapes.table, ["ID"], "NHPN_1996.dbf");
  assertFields(t01, ["LINKID", "STFIPS", "MILES", ...SIGNS], "NHPN_T01.DBF");

  const byId = new Map<number, number>();
  for (let i = 0; i < t01.count; i++) {
    const id = whole(t01.row(i).LINKID, "NHPN_T01.DBF", "LINKID", `row ${String(i + 1)}`);
    if (byId.has(id)) throw new Error(`NHPN_T01.DBF: LINKID ${String(id)} appears twice`);
    byId.set(id, i);
  }

  const out: NhpnLink[] = [];
  const used = new Set<number>();
  for (let i = 0; i < shapes.table.count; i++) {
    const id = whole(shapes.table.row(i).ID, "NHPN_1996.dbf", "ID", `record ${String(i + 1)}`);
    const t = byId.get(id);
    if (t === undefined) throw new Error(`nhpn: shape ID ${String(id)} has no NHPN_T01 row`);
    if (used.has(id)) throw new Error(`NHPN_1996.dbf: ID ${String(id)} appears twice`);
    used.add(id);
    const row = t01.row(t);
    const state = whole(row.STFIPS, "NHPN_T01.DBF", "STFIPS", id);
    const miles = row.MILES;
    if (typeof miles !== "number" || !Number.isFinite(miles))
      throw new Error(`NHPN_T01.DBF: MILES of ${String(id)} is ${String(miles)}`);
    const signs: string[] = [];
    for (const k of SIGNS) {
      const v = row[k];
      if (typeof v === "string" && v.trim() !== "") signs.push(v.trim());
    }
    // Parts are joined in file order; a NHPN link is one chain, and a second
    // part (when there is one) continues it.
    const line: [number, number][] = [];
    for (const part of shapes.shapes[i]?.parts ?? [])
      for (let k = 0; k + 1 < part.length; k += 2) {
        const p: [number, number] = [part[k] as number, part[k + 1] as number];
        const q = line[line.length - 1];
        if (!q || q[0] !== p[0] || q[1] !== p[1]) line.push(p);
      }
    out.push({ linkId: id, state, signs, miles, line });
  }
  if (used.size !== byId.size)
    throw new Error(
      `nhpn: ${String(byId.size - used.size)} NHPN_T01 rows have no shape (${String(byId.size)} rows, ${String(used.size)} shapes)`,
    );
  return out;
}
