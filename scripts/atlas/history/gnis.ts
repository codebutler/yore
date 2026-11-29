// USGS GNIS former places: the 2021 historical-features gazetteer (pipe
// delimited, with a BOM) joined to the feature-description history file. Rows
// without coordinates (PRIM_LAT_DEC 0 or blank) never plot and are counted.
// The header must be exactly the 2021 field list, so a changed layout fails
// the build instead of shifting columns. Pure and headless.

import type { FormerPlace } from "../../../apps/atlas/history/format.ts";

export interface GnisResult {
  places: FormerPlace[];
  /** Data rows read. */
  rows: number;
  /** Rows with no coordinates, skipped. */
  noCoords: number;
  /** Description rows with a description or history text. */
  described: number;
}

const HIST_HEADER = [
  "FEATURE_ID",
  "FEATURE_NAME",
  "FEATURE_CLASS",
  "STATE_ALPHA",
  "STATE_NUMERIC",
  "COUNTY_NAME",
  "COUNTY_NUMERIC",
  "PRIMARY_LAT_DMS",
  "PRIM_LONG_DMS",
  "PRIM_LAT_DEC",
  "PRIM_LONG_DEC",
  "SOURCE_LAT_DMS",
  "SOURCE_LONG_DMS",
  "SOURCE_LAT_DEC",
  "SOURCE_LONG_DEC",
  "ELEV_IN_M",
  "ELEV_IN_FT",
  "MAP_NAME",
  "DATE_CREATED",
  "DATE_EDITED",
];
const DESC_HEADER = ["feature_id", "description", "history"];

/**
 * Pipe-delimited rows. A field that opens with `"` is quoted, as in the
 * description file (a quoted description holds line breaks and `""`); a
 * quote anywhere else is plain text. Line breaks inside a quoted field
 * become single spaces. A row with the wrong field count is an error, as is
 * a quote that never closes.
 */
function table(text: string, header: readonly string[], what: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const n = src.length;
  const rows: string[][] = [];
  let row: string[] = [];
  let line = 1;
  let rowLine = 1;
  let i = 0;
  const bad = (msg: string) => new Error(`gnis: ${what} line ${String(rowLine)} ${msg}`);
  const endRow = () => {
    if (rows.length === 0) {
      if (row.length !== header.length || row.some((h, k) => h !== header[k]))
        throw new Error(`gnis: header of ${what} is not the 2021 list (${row.join("|")})`);
    } else if (row.length !== header.length)
      throw bad(`has ${String(row.length)} fields, expected ${String(header.length)}`);
    rows.push(row);
    row = [];
  };
  while (i < n) {
    rowLine = line;
    // One row.
    for (;;) {
      let field = "";
      if (src[i] === '"') {
        i++;
        for (;;) {
          if (i >= n) throw bad("has a quote that never closes");
          const c = src[i] as string;
          if (c === '"') {
            if (src[i + 1] === '"') {
              field += '"';
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            if (c === "\n") line++;
            field += c === "\r" || c === "\n" ? " " : c;
            i++;
          }
        }
        const c = src[i];
        if (c !== "|" && c !== "\n" && c !== "\r" && c !== undefined)
          throw bad("has text after a closing quote");
      } else {
        const e = src.slice(i).search(/[|\r\n]/);
        const stop = e < 0 ? n : i + e;
        field = src.slice(i, stop);
        i = stop;
      }
      row.push(field);
      if (src[i] === "|") {
        i++;
        continue;
      }
      break;
    }
    if (src[i] === "\r") i++;
    if (src[i] === "\n") {
      i++;
      line++;
    }
    if (row.length === 1 && row[0] === "") row = [];
    else endRow();
  }
  return rows.slice(1);
}

function id(v: string, what: string, line: number): number {
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n))
    throw new Error(`gnis: ${what} row ${String(line)} has feature id ${JSON.stringify(v)}`);
  return n;
}

function coord(v: string, what: string, line: number): number {
  if (v === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n))
    throw new Error(`gnis: ${what} row ${String(line)} has coordinate ${JSON.stringify(v)}`);
  return n;
}

export function formerPlaces(histText: string, descText: string | null): GnisResult {
  const hist = table(histText, HIST_HEADER, "historical features");
  const descs = new Map<number, string>();
  let described = 0;
  if (descText !== null)
    table(descText, DESC_HEADER, "feature descriptions").forEach((f, i) => {
      const text = [f[1], f[2]]
        .filter((t) => t !== undefined && t.trim() !== "")
        .map((t) => (t as string).trim());
      if (!text.length) return;
      described++;
      descs.set(id(f[0] as string, "descriptions", i + 2), text.join(" "));
    });
  const places: FormerPlace[] = [];
  let noCoords = 0;
  hist.forEach((f, i) => {
    const line = i + 2;
    const lat = coord(f[9] as string, "historical", line);
    const lon = coord(f[10] as string, "historical", line);
    if (lat === 0 || lon === 0) {
      noCoords++;
      return;
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180)
      throw new Error(
        `gnis: historical row ${String(line)} has coordinates ${String(lat)},${String(lon)}`,
      );
    const fid = id(f[0] as string, "historical", line);
    places.push({
      id: fid,
      name: f[1] as string,
      cls: f[2] as string,
      state: f[3] as string,
      county: f[5] as string,
      lon,
      lat,
      desc: descs.get(fid) ?? null,
    });
  });
  return { places, rows: hist.length, noCoords, described };
}
