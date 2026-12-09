/** USGS Historical Topographic Map Collection (HTMC) CSV catalog parser. */

export const HTMC_250K_SCALE = 250_000;

export interface HtmcSheet {
  readonly scanId: string;
  readonly mapName: string;
  readonly scale: number;
  readonly dateOnMap: number;
  readonly imprintYear: number;
  readonly year: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly state: string;
  readonly downloadUrl: string;
}

export interface HtmcFilter {
  readonly scale?: number;
  readonly states?: readonly string[];
  readonly minYear?: number;
  readonly maxYear?: number;
}

export interface OverviewCell {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly year: number;
  readonly sheets: readonly HtmcSheet[];
}

const REQUIRED_GROUPS: readonly { label: string; aliases: readonly string[] }[] = [
  { label: "scan_id", aliases: ["scan_id"] },
  { label: "map_name", aliases: ["map_name"] },
  { label: "scale", aliases: ["map_scale", "scale"] },
  { label: "n_lat", aliases: ["northbc", "n_lat"] },
  { label: "s_lat", aliases: ["southbc", "s_lat"] },
  { label: "e_long", aliases: ["eastbc", "e_long"] },
  { label: "w_long", aliases: ["westbc", "w_long"] },
];

function parseCsvRows(input: string): string[][] {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length !== 0) {
        throw new Error("Unexpected quote in unquoted CSV field");
      }
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text.charAt(i + 1) === "\n") {
        i += 1;
      }
      row.push(field);
      field = "";
      if (!(row.length === 1 && row[0] === "")) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("Unterminated quoted CSV field");
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (!(row.length === 1 && row[0] === "")) {
      rows.push(row);
    }
  }
  return rows;
}

function parseFinite(raw: string, label: string, rowNum: number): number {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error(`Row ${String(rowNum)}: missing numeric value for ${label}`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new Error(`Row ${String(rowNum)}: invalid ${label} "${raw}"`);
  }
  return value;
}

function parseYear(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  const value = Number(trimmed);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * Parse a USGS HTMC metadata CSV export into normalized sheet records.
 */
export function parseHtmcCsv(csv: string): HtmcSheet[] {
  const rows = parseCsvRows(csv);
  const header = rows[0];
  if (!header) {
    throw new Error("HTMC CSV is empty: missing header row");
  }

  const colIndex = new Map<string, number>();
  for (let i = 0; i < header.length; i += 1) {
    const key = (header[i] ?? "").trim().toLowerCase();
    if (key && !colIndex.has(key)) {
      colIndex.set(key, i);
    }
  }

  const resolved = new Map<string, number>();
  const resolveCol = (aliases: readonly string[]): number | undefined => {
    for (const a of aliases) {
      const idx = colIndex.get(a);
      if (idx !== undefined) return idx;
    }
    return undefined;
  };

  const missing: string[] = [];
  for (const grp of REQUIRED_GROUPS) {
    const idx = resolveCol(grp.aliases);
    if (idx === undefined) missing.push(grp.label);
    else resolved.set(grp.label, idx);
  }
  if (missing.length > 0) {
    throw new Error(`HTMC CSV missing required column(s): ${missing.join(", ")}`);
  }

  const get = (cells: readonly string[], key: string): string => {
    const idx = resolved.get(key) ?? colIndex.get(key);
    return idx === undefined ? "" : (cells[idx] ?? "");
  };

  const out: HtmcSheet[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r];
    if (!cells) continue;
    const rowNum = r + 1;
    const scanId = get(cells, "scan_id").trim();
    if (!scanId) {
      throw new Error(`Row ${String(rowNum)}: missing scan_id`);
    }
    const mapName = get(cells, "map_name").trim();
    const scale = parseFinite(get(cells, "scale"), "scale", rowNum);
    if (scale <= 0) {
      throw new Error(`Row ${String(rowNum)}: scale must be positive (got ${String(scale)})`);
    }

    const north = parseFinite(get(cells, "n_lat"), "n_lat", rowNum);
    const south = parseFinite(get(cells, "s_lat"), "s_lat", rowNum);
    const east = parseFinite(get(cells, "e_long"), "e_long", rowNum);
    const west = parseFinite(get(cells, "w_long"), "w_long", rowNum);
    if (west >= east || south >= north) {
      throw new Error(
        `Row ${String(rowNum)} (${scanId}): invalid bounds w=${String(west)}, s=${String(south)}, e=${String(east)}, n=${String(north)}`,
      );
    }

    const dateOnMap = parseYear(get(cells, "date_on_map"));
    const imprintYear = parseYear(get(cells, "imprint_year"));
    const year = dateOnMap > 0 ? dateOnMap : imprintYear;
    const state = get(cells, "primary_state").trim();
    const downloadUrl =
      get(cells, "geotiff_url").trim() ||
      get(cells, "download_url").trim() ||
      get(cells, "product_url").trim();

    out.push({
      scanId,
      mapName,
      scale,
      dateOnMap,
      imprintYear,
      year,
      west,
      south,
      east,
      north,
      state,
      downloadUrl,
    });
  }

  return out;
}

/**
 * Filter parsed HTMC sheets by scale, state code, and/or inclusive year range.
 */
export function filterHtmcSeries(sheets: readonly HtmcSheet[], opts: HtmcFilter = {}): HtmcSheet[] {
  const allowedStates =
    opts.states && opts.states.length > 0
      ? new Set(opts.states.map((s) => s.trim().toUpperCase()).filter(Boolean))
      : null;

  return sheets.filter((sheet) => {
    if (opts.scale !== undefined && sheet.scale !== opts.scale) return false;
    if (allowedStates && !allowedStates.has(sheet.state.trim().toUpperCase())) {
      return false;
    }
    if (opts.minYear !== undefined && sheet.year < opts.minYear) return false;
    if (opts.maxYear !== undefined && (sheet.year <= 0 || sheet.year > opts.maxYear)) {
      return false;
    }
    return true;
  });
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const quadKey = (s: HtmcSheet): string =>
  `${String(Math.round(s.west * 1e4))},${String(Math.round(s.south * 1e4))},${String(Math.round(s.east * 1e4))},${String(Math.round(s.north * 1e4))}`;

/**
 * Deduplicate HTMC sheets sharing the same `(west, south, east, north, year)`,
 * keeping the newest `imprintYear` (tie-breaking on ascending `scanId`).
 */
export function dedupeHtmcByQuadYear(sheets: readonly HtmcSheet[]): HtmcSheet[] {
  const picked = new Map<string, HtmcSheet>();
  for (const sheet of sheets) {
    const key = `${quadKey(sheet)},${String(sheet.year)}`;
    const prev = picked.get(key);
    if (
      !prev ||
      sheet.imprintYear > prev.imprintYear ||
      (sheet.imprintYear === prev.imprintYear && byText(sheet.scanId, prev.scanId) < 0)
    ) {
      picked.set(key, sheet);
    }
  }
  return [...picked.values()].sort(
    (a, b) =>
      a.west - b.west ||
      a.south - b.south ||
      a.east - b.east ||
      a.north - b.north ||
      a.year - b.year ||
      byText(a.scanId, b.scanId),
  );
}

/**
 * Compute output JPEG pixel dimensions `[width, height]` rounded to multiples of 8
 * with cos(midLat) aspect compensation and `[64, 1024]` bounds.
 */
export function topoTilePixelSize(
  west: number,
  south: number,
  east: number,
  north: number,
  pxPerLatDeg = 400,
): [number, number] {
  const midLat = (south + north) / 2;
  const cosLat = Math.max(0.25, Math.cos((midLat * Math.PI) / 180));
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const roundTo8 = (v: number): number => Math.max(64, Math.round(v / 8) * 8);
  const w = roundTo8(clamp((east - west) * cosLat * pxPerLatDeg, 64, 1024));
  const h = roundTo8(clamp((north - south) * pxPerLatDeg, 64, 1024));
  return [w, h];
}

/**
 * Pick the newest edition per unique quad and group overlapping quads into
 * coarse `(cellLon x cellLat)` grid cells for z=4 overview stitching.
 */
export function overviewCellsForSheets(
  sheets: readonly HtmcSheet[],
  cellLon = 8,
  cellLat = 4,
): OverviewCell[] {
  const latestByQuad = new Map<string, HtmcSheet>();
  for (const sheet of sheets) {
    const key = quadKey(sheet);
    const prev = latestByQuad.get(key);
    if (
      !prev ||
      sheet.year > prev.year ||
      (sheet.year === prev.year &&
        (sheet.imprintYear > prev.imprintYear ||
          (sheet.imprintYear === prev.imprintYear && byText(sheet.scanId, prev.scanId) < 0)))
    ) {
      latestByQuad.set(key, sheet);
    }
  }

  const cells = new Map<
    string,
    { west: number; south: number; east: number; north: number; sheets: HtmcSheet[] }
  >();
  for (const sheet of latestByQuad.values()) {
    const lonStart = Math.floor(sheet.west / cellLon) * cellLon;
    const lonEnd = Math.ceil(sheet.east / cellLon) * cellLon;
    const latStart = Math.floor(sheet.south / cellLat) * cellLat;
    const latEnd = Math.ceil(sheet.north / cellLat) * cellLat;
    for (let cw = lonStart; cw < lonEnd; cw += cellLon) {
      for (let cs = latStart; cs < latEnd; cs += cellLat) {
        const key = `${String(cw)},${String(cs)}`;
        let cell = cells.get(key);
        if (!cell) {
          cell = { west: cw, south: cs, east: cw + cellLon, north: cs + cellLat, sheets: [] };
          cells.set(key, cell);
        }
        cell.sheets.push(sheet);
      }
    }
  }

  const out: OverviewCell[] = [];
  for (const cell of cells.values()) {
    cell.sheets.sort((a, b) => a.west - b.west || a.south - b.south || byText(a.scanId, b.scanId));
    let maxYear = 0;
    for (const s of cell.sheets) {
      if (s.year > maxYear) maxYear = s.year;
    }
    out.push({
      west: cell.west,
      south: cell.south,
      east: cell.east,
      north: cell.north,
      year: maxYear,
      sheets: cell.sheets,
    });
  }
  return out.sort((a, b) => a.west - b.west || a.south - b.south);
}
