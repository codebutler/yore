// One NHPN vintage's links, read strictly: the shapes (degrees, consecutive
// duplicates removed) joined to their attributes. Every field each layout
// needs is asserted (sources.ts `NhpnLayout`); a missing field, a shape with
// no link row (or a row with no shape), a duplicate id, a cell of the wrong
// type or a geometry that is not one chain fails. The .prj must be geographic
// (WGS84, read as NAD83: the spec's Datum rule). Pure and headless.

import { assertFields, readDbf, type DbfTable, type DbfValue } from "../shp/dbf.ts";
import { readShapefile } from "../shp/shapefile.ts";
import type { NhpnLayout } from "./sources.ts";

export interface NhpnLink {
  /** The link's id in its vintage (LINKID, LINE_ID or RECID); unique. */
  id: number;
  /** State FIPS, two digits. */
  state: string;
  /** The non-blank SIGN1..3 values in that order ("I95", "U1", "S15"; 2004 "IPR2"). */
  signs: string[];
  /** 2004's local name (LNAME), else "". */
  name: string;
  /** HPMS functional class as filed (0 = unknown). */
  fclass: number;
  /** ACONTROL as filed (0 unknown, 1 full, 2 partial, 3 none), or null where the vintage has none (2004). */
  acontrol: number | null;
  /** TOLL 1, or null where the vintage has none. */
  toll: boolean | null;
  /** SURFACE 3 (ferry), or null where the vintage has none. */
  ferry: boolean | null;
  /** STATUS 1: open to traffic (0: proposed or under construction). */
  open: boolean;
  /** Degrees lon/lat. */
  line: [number, number][];
}

/** A vintage's files as read from its member zip. */
export interface NhpnFiles {
  shp: Uint8Array;
  dbf: Uint8Array;
  prj: string;
  /** The link table (T01 / TL1), for every layout but `lin`. */
  table: Uint8Array | null;
}

interface Spec {
  /** The shape table's key field, and the link table's (the same table for `lin`). */
  shapeKey: string;
  tableKey: string;
  state: string;
  fclass: string;
  /** Fields that must be present; null-valued below when the vintage lacks them. */
  acontrol: string | null;
  toll: string | null;
  surface: string | null;
  lname: string | null;
}

const SPECS: Record<NhpnLayout, Spec> = {
  t01: {
    shapeKey: "ID",
    tableKey: "LINKID",
    state: "STFIPS",
    fclass: "FCLASS",
    acontrol: "ACONTROL",
    toll: "TOLL",
    surface: "SURFACE",
    lname: null,
  },
  tl1: {
    shapeKey: "ID",
    tableKey: "LINKID",
    state: "STFIPS",
    fclass: "FCLASS",
    acontrol: "ACONTROL",
    toll: "TOLL",
    surface: "SURFACE",
    lname: null,
  },
  "tl1-line": {
    shapeKey: "ID",
    tableKey: "LINE_ID",
    state: "STFIPS",
    fclass: "FLCASS",
    acontrol: "ACONTROL",
    toll: "TOLL",
    surface: "SURFACE",
    lname: null,
  },
  lin: {
    shapeKey: "RECID",
    tableKey: "RECID",
    state: "FIPS",
    fclass: "FCLASS",
    acontrol: null,
    toll: null,
    surface: null,
    lname: "LNAME",
  },
};

const SIGNS = ["SIGN1", "SIGN2", "SIGN3"] as const;

function whole(v: DbfValue, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v))
    throw new Error(`${what} is ${String(v)}, not a whole number`);
  return v;
}

/** A state code filed as a number (1995, 1997) or as text (1998, 2004). */
function stateCode(v: DbfValue, what: string): string {
  if (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 100)
    return String(v).padStart(2, "0");
  if (typeof v === "string" && /^\d\d?$/.test(v) && Number(v) > 0) return v.padStart(2, "0");
  throw new Error(`${what} is ${JSON.stringify(v)}, not a state code`);
}

/** Reads one vintage's links. `what` names it in errors ("NHPN 1997"). */
export function readNhpnLinks(files: NhpnFiles, layout: NhpnLayout, what: string): NhpnLink[] {
  const spec = SPECS[layout];
  const shapes = readShapefile(
    { shp: files.shp, dbf: files.dbf, prj: files.prj, cpg: null },
    { accept: [3], what },
  );
  if (shapes.crs.kind !== "geographic")
    throw new Error(`${what}: expected a geographic .prj, got ${shapes.crs.kind}`);
  assertFields(shapes.table, [spec.shapeKey], `${what} shapes`);

  let table: DbfTable;
  if (layout === "lin") {
    if (files.table) throw new Error(`${what}: the 2004 layout has no separate link table`);
    table = shapes.table;
  } else {
    if (!files.table) throw new Error(`${what}: no link table`);
    table = readDbf(files.table, { encoding: "latin1", what: `${what} link table` });
  }
  const need = [
    spec.tableKey,
    spec.state,
    spec.fclass,
    "STATUS",
    ...SIGNS,
    ...[spec.acontrol, spec.toll, spec.surface, spec.lname].filter((f): f is string => f !== null),
  ];
  assertFields(table, need, `${what} link table`);

  const rowOf = new Map<number, number>();
  for (let i = 0; i < table.count; i++) {
    const id = whole(
      table.row(i)[spec.tableKey] ?? null,
      `${what}: ${spec.tableKey} of row ${String(i + 1)}`,
    );
    if (rowOf.has(id)) throw new Error(`${what}: ${spec.tableKey} ${String(id)} appears twice`);
    rowOf.set(id, i);
  }

  const out: NhpnLink[] = [];
  const used = new Set<number>();
  for (let i = 0; i < shapes.table.count; i++) {
    const id = whole(
      shapes.table.row(i)[spec.shapeKey] ?? null,
      `${what}: shape ${String(i + 1)}'s ${spec.shapeKey}`,
    );
    const r = rowOf.get(id);
    if (r === undefined) throw new Error(`${what}: shape ${String(id)} has no link row`);
    if (used.has(id)) throw new Error(`${what}: shape id ${String(id)} appears twice`);
    used.add(id);
    const row = table.row(r);
    const at = `${what} link ${String(id)}`;
    const flag = (f: string | null, yes: number): boolean | null =>
      f === null ? null : whole(row[f] ?? null, `${at}: ${f}`) === yes;
    const status = whole(row.STATUS ?? null, `${at}: STATUS`);
    if (status !== 0 && status !== 1) throw new Error(`${at}: STATUS ${String(status)}`);
    const signs: string[] = [];
    for (const k of SIGNS) {
      const v = row[k];
      if (typeof v !== "string") throw new Error(`${at}: ${k} is not text`);
      if (v.trim() !== "") signs.push(v.trim());
    }
    const lname = spec.lname === null ? "" : row[spec.lname];
    if (typeof lname !== "string") throw new Error(`${at}: ${String(spec.lname)} is not text`);
    const parts = shapes.shapes[i]?.parts ?? [];
    if (parts.length !== 1)
      throw new Error(`${at}: ${String(parts.length)} parts, expected one chain`);
    const line: [number, number][] = [];
    const part = parts[0] ?? [];
    for (let k = 0; k + 1 < part.length; k += 2) {
      const p: [number, number] = [part[k] as number, part[k + 1] as number];
      const q = line[line.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) line.push(p);
    }
    if (line.length < 2) throw new Error(`${at}: fewer than two distinct points`);
    out.push({
      id,
      state: stateCode(row[spec.state] ?? null, `${at}: ${spec.state}`),
      signs,
      name: lname.trim(),
      fclass: whole(row[spec.fclass] ?? null, `${at}: ${spec.fclass}`),
      acontrol:
        spec.acontrol === null
          ? null
          : whole(row[spec.acontrol] ?? null, `${at}: ${spec.acontrol}`),
      toll: flag(spec.toll, 1),
      ferry: flag(spec.surface, 3),
      open: status === 1,
      line,
    });
  }
  if (used.size !== rowOf.size)
    throw new Error(
      `${what}: ${String(rowOf.size - used.size)} link rows have no shape (${String(rowOf.size)} rows, ${String(used.size)} shapes)`,
    );
  return out;
}
