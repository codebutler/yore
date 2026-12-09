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

const REQUIRED_COLUMNS = [
  "scan_id",
  "map_name",
  "scale",
  "n_lat",
  "s_lat",
  "e_long",
  "w_long",
] as const;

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

  const missing = REQUIRED_COLUMNS.filter((col) => !colIndex.has(col));
  if (missing.length > 0) {
    throw new Error(`HTMC CSV missing required column(s): ${missing.join(", ")}`);
  }

  const get = (cells: readonly string[], key: string): string => {
    const idx = colIndex.get(key);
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
    const downloadUrl = get(cells, "download_url").trim() || get(cells, "product_url").trim();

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
