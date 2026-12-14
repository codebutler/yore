/**
 * Minimal reader for Norwegian SOSI vector files (v3.x and v4.x, e.g.
 * Kartverket N50 Historical and Norwegian Polar Institute Svalbard S100).
 * Reads .HODE (TEGNSETT, KOORDSYS, ENHET, ORIGO-NØ) and streams KURVE,
 * PUNKT and TEKST features projected directly to WGS84 [lon, lat].
 */
import { tmercInverse } from "./shp/tmerc.ts";

export interface SosiHeader {
  charset: string;
  koordsys: number;
  enhet: number;
  origoN: number;
  origoE: number;
}

export interface SosiFeature {
  kind: "KURVE" | "PUNKT" | "TEKST";
  attrs: Record<string, string>;
  /** WGS84 [lon, lat] pairs. */
  coords: [number, number][];
}

/** EUREF89/ETRS89 UTM zone (KOORDSYS 21..26 -> UTM 31N..36N) inverse projector. */
export function sosiProjector(
  koordsys: number,
  what: string,
): (n: number, e: number) => [number, number] {
  const zone = koordsys >= 21 && koordsys <= 26 ? koordsys + 10 : null;
  if (zone === null) {
    throw new Error(`${what}: unsupported SOSI KOORDSYS ${String(koordsys)}`);
  }
  const lon0 = (zone - 1) * 6 - 180 + 3;
  const inv = tmercInverse({
    kind: "tmerc",
    datum: "WGS84",
    a: 6378137.0,
    invF: 298.257222101,
    lon0,
    lat0: 0,
    k0: 0.9996,
    x0: 500000,
    y0: 0,
  });
  return (north: number, east: number) => inv(east, north);
}

function decoderFor(tegnsett: string): TextDecoder {
  const norm = tegnsett.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (norm === "UTF8") return new TextDecoder("utf-8");
  if (norm === "ISO885910") return new TextDecoder("iso-8859-10");
  return new TextDecoder("iso-8859-1");
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** Extract the canonical place name and optional numeric ID from a SOSI `..SSR` attribute. */
export function parseSosiSsr(raw: string): { name: string; id: string | null } {
  const star = raw.lastIndexOf("*");
  const left = (star >= 0 ? raw.slice(0, star) : raw).trim();
  const id = star >= 0 ? raw.slice(star + 1).trim() || null : null;
  return { name: unquote(left), id };
}

export function decodeSosi(bytes: Uint8Array): string {
  const head = new TextDecoder("iso-8859-1").decode(
    bytes.subarray(0, Math.min(bytes.length, 4096)),
  );
  const m = head.match(/^\.\.TEGNSETT\s+(\S+)/m);
  return decoderFor(m?.[1] ?? "ISO8859-1").decode(bytes);
}

export function* parseSosi(bytes: Uint8Array, what: string): Generator<SosiFeature> {
  const text = decodeSosi(bytes);
  const lines = text.split(/\r?\n/);

  let koordsys = 0;
  let enhet = 1;
  let origoN = 0;
  let origoE = 0;
  let inHead = false;
  let project: ((n: number, e: number) => [number, number]) | null = null;

  let kind: SosiFeature["kind"] | null = null;
  let attrs: Record<string, string> = {};
  let coords: [number, number][] = [];
  let inCoords = false;

  const flush = (): SosiFeature | null => {
    if (!kind) return null;
    const out: SosiFeature = { kind, attrs, coords };
    kind = null;
    attrs = {};
    coords = [];
    inCoords = false;
    return out;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("!")) continue;

    if (line.startsWith(".") && !line.startsWith("..")) {
      const prev = flush();
      if (prev) yield prev;
      inHead = false;
      inCoords = false;

      if (line.startsWith(".HODE")) {
        inHead = true;
      } else if (line.startsWith(".KURVE")) {
        kind = "KURVE";
      } else if (line.startsWith(".PUNKT")) {
        kind = "PUNKT";
      } else if (line.startsWith(".TEKST")) {
        kind = "TEKST";
      }
      continue;
    }

    if (inHead) {
      if (line.startsWith("...KOORDSYS ")) {
        koordsys = Number(line.slice(12).trim());
      } else if (line.startsWith("...ENHET ")) {
        enhet = Number(line.slice(9).trim());
      } else if (line.startsWith("...ORIGO-N")) {
        const parts = line.split(/\s+/);
        origoN = Number(parts[1] ?? 0);
        origoE = Number(parts[2] ?? 0);
      }
      continue;
    }

    if (!kind) continue;

    if (line.startsWith("..")) {
      if (line.startsWith("...")) continue;
      if (
        /^\.\.N[^\s]*$/i.test(line) &&
        (line === "..NØ" || line === "..NØH" || line.startsWith("..N"))
      ) {
        // Distinguish ..NØ / ..NØH coordinate header from attributes like ..NAVN / ..NAVNTYPE.
        const key = line.slice(2);
        if (key === "NØ" || key === "NØH" || key === "NE" || key === "NEH") {
          inCoords = true;
          if (!project) project = sosiProjector(koordsys, what);
          continue;
        }
      }
      inCoords = false;
      const space = line.indexOf(" ");
      if (space > 2) {
        const key = line.slice(2, space);
        const val = line.slice(space + 1).trim();
        attrs[key] = unquote(val);
      }
      continue;
    }

    if (inCoords && project) {
      const parts = line.split(/\s+/);
      const rawN = Number(parts[0]);
      const rawE = Number(parts[1]);
      if (Number.isFinite(rawN) && Number.isFinite(rawE)) {
        coords.push(project(origoN + rawN * enhet, origoE + rawE * enhet));
      }
    }
  }

  const last = flush();
  if (last) yield last;
}
