// atlas: links — `atlas:route?from=…&to=…[&via=…]…` plans a trip and
// `atlas:find?q=…` fills Find. Pure and headless (bun-tested); the
// `atlas:join?…` invite is the Trips kind's own and never reaches here.

import type { StopSource } from "./stops.ts";

export type AtlasLink = { kind: "route"; stops: StopSource[] } | { kind: "find"; query: string };

const POINT = /^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/;

/** One `<q>`: `lat,lon` is a map point, anything else a place query. */
function sourceOf(q: string): StopSource | null {
  const text = q.trim();
  if (!text) return null;
  const m = POINT.exec(text);
  if (!m) return { kind: "place", query: text };
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { kind: "point", lon, lat, label: `${lat}, ${lon}` };
}

/** The link's meaning, or null: not route/find, or malformed. */
export function parseAtlasLink(url: string): AtlasLink | null {
  const m = /^atlas:([a-z]+)\?(.*)$/is.exec(String(url).trim());
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(m[2]!.replace(/#.*$/, ""));
  } catch {
    return null;
  }
  if (verb === "find") {
    const q = params.get("q")?.trim();
    return q ? { kind: "find", query: q } : null;
  }
  if (verb !== "route") return null;
  const raw = [params.get("from"), ...params.getAll("via"), params.get("to")];
  const stops: StopSource[] = [];
  for (const q of raw) {
    const s = q === null ? null : sourceOf(q);
    if (!s) return null;
    stops.push(s);
  }
  return { kind: "route", stops };
}

/** A link that plans these stops (the first is `from`, the last `to`). */
export function routeLink(stops: readonly StopSource[]): string {
  const q = (s: StopSource): string =>
    encodeURIComponent(
      s.kind === "point" ? `${s.lat.toFixed(5)},${s.lon.toFixed(5)}` : s.query.trim(),
    );
  const parts = stops.map(
    (s, i) => `${i === 0 ? "from" : i === stops.length - 1 ? "to" : "via"}=${q(s)}`,
  );
  return `atlas:route?${parts.join("&")}`;
}
