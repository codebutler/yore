// atlas: links — `atlas:route?from=…&to=…[&via=…]…` plans a trip and
// `atlas:find?q=…` fills Find. Pure and headless (bun-tested); the
// `atlas:join?…` invite is the Trips kind's own and never reaches here.

import { must } from "./must.ts";
import type { StopSource } from "./stops.ts";
import { MAX_STOPS, MAX_STRING } from "./trip-file.ts";

/** A link longer than this is refused: links come from anywhere. */
export const MAX_LINK = 8192;

export type AtlasLink = { kind: "route"; stops: StopSource[] } | { kind: "find"; query: string };

const POINT = /^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/;

/** One `<q>`: `lat,lon` is a map point, anything else a place query. A
 *  coordinate outside ±90 / ±180 makes the whole link malformed (null), and a
 *  query longer than MAX_STRING is refused rather than cut. */
function sourceOf(q: string): StopSource | null {
  const text = q.trim();
  if (!text || text.length > MAX_STRING) return null;
  const m = POINT.exec(text);
  if (!m) return { kind: "place", query: text };
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { kind: "point", lon, lat, label: `${String(lat)}, ${String(lon)}` };
}

/**
 * The link's meaning, or null: not route/find, malformed, or over the caps
 * (MAX_LINK characters, MAX_STOPS stops, MAX_STRING per query). The query is
 * form-encoded, so `+` and `%20` both mean a space. A repeated `from`, `to`
 * or `q` is ignored after the first (first wins); `via` repeats.
 */
export function parseAtlasLink(url: string): AtlasLink | null {
  if (url.length > MAX_LINK) return null;
  const m = /^atlas:([a-z]+)\?(.*)$/is.exec(url.trim());
  if (!m) return null;
  const verb = must(m[1], "m[1]").toLowerCase();
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(must(m[2], "m[2]").replace(/#.*$/, ""));
  } catch {
    return null;
  }
  if (verb === "find") {
    const q = params.get("q")?.trim();
    return q && q.length <= MAX_STRING ? { kind: "find", query: q } : null;
  }
  if (verb !== "route") return null;
  const vias = params.getAll("via");
  if (vias.length + 2 > MAX_STOPS) return null;
  const raw = [params.get("from"), ...vias, params.get("to")];
  const stops: StopSource[] = [];
  for (const q of raw) {
    const s = q === null ? null : sourceOf(q);
    if (!s) return null;
    stops.push(s);
  }
  return { kind: "route", stops };
}

/**
 * A link that plans these stops (the first is `from`, the last `to`), or null
 * when none could be parsed back: fewer than two stops, or over a cap. A map
 * point is written with 5 decimals and reads back labelled "<lat>, <lon>"
 * (its own label is not carried); a place keeps its query, trimmed.
 */
export function routeLink(stops: readonly StopSource[]): string | null {
  if (stops.length < 2) return null;
  const q = (s: StopSource): string =>
    encodeURIComponent(
      s.kind === "point" ? `${s.lat.toFixed(5)},${s.lon.toFixed(5)}` : s.query.trim(),
    );
  const parts = stops.map(
    (s, i) => `${i === 0 ? "from" : i === stops.length - 1 ? "to" : "via"}=${q(s)}`,
  );
  const link = `atlas:route?${parts.join("&")}`;
  return parseAtlasLink(link) ? link : null;
}
