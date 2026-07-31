// Flash catalog store — browse + download plumbing for the Internet Archive's
// curated "Software Library: Flash Games" collection (~6,500 games, curated by
// jscott@archive.org). No widgets here (views-are-UI-only): the driver
// (flash-window.ts) consumes these functions to populate the catalog grid and
// resolve a game's .swf bytes.
//
// Two classes of endpoint (see infra/preview-worker /archive route):
//  - SEARCH + METADATA (advancedsearch.php, /metadata/<id>/files) send
//    Access-Control-Allow-Origin:* → fetched DIRECTLY, cross-origin, even under
//    COEP require-corp (a valid CORS response satisfies require-corp).
//  - The BINARY assets (the .swf download, the item thumbnail) send neither
//    CORS nor CORP, so they go through the pc preview Worker, which re-stamps
//    both. proxyBase() is that Worker route; overridable for tests/dev.
//
// The pure helpers (buildSearchUrl / parseSearchResults / pickSwfFile /
// downloadUrl / thumbUrl) are bun-tested in store.test.ts; the async wrappers
// just wire fetch + those parsers.

const COLLECTION = "softwarelibrary_flash_games";
const SEARCH_ENDPOINT = "https://archive.org/advancedsearch.php";
const METADATA_BASE = "https://archive.org/metadata";

// The pc preview Worker's IA proxy route. Overridable via localStorage for a
// local test proxy (the production Worker deploy is a manual step — see the
// disc-packages norm: CI never hits the live Worker).
const DEFAULT_PROXY = "https://pc-previews.eric-c6b.workers.dev/archive/";
const PROXY_OVERRIDE_KEY = "yore.flashGames.proxy";

export function proxyBase(): string {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(PROXY_OVERRIDE_KEY) || DEFAULT_PROXY;
  } catch {
    return DEFAULT_PROXY;
  }
}

export interface CatalogGame {
  id: string;
  title: string;
  year?: number;
}

// One file row of an IA /metadata/<id>/files response (subset we use).
export interface IaFile {
  name: string;
  format?: string;
  size?: string;
}

// Build the advancedsearch.php URL. Empty query → the whole collection sorted
// by downloads (most-played first, the default catalog). A non-empty query is
// ANDed as a fulltext filter within the collection. `start` is the 0-based row
// offset for pagination (infinite scroll fetches successive pages).
export function buildSearchUrl(query: string, rows = 60, start = 0): string {
  const q = query.trim()
    ? `collection:${COLLECTION} AND (${query.trim()})`
    : `collection:${COLLECTION}`;
  const params = new URLSearchParams();
  params.set("q", q);
  params.append("fl[]", "identifier");
  params.append("fl[]", "title");
  params.append("fl[]", "year");
  params.append("sort[]", "downloads desc");
  params.set("rows", String(rows));
  params.set("start", String(start));
  params.set("output", "json");
  return `${SEARCH_ENDPOINT}?${params.toString()}`;
}

// The total match count of an advancedsearch.php response (response.numFound) —
// how the catalog knows whether more pages remain. 0 if absent/malformed.
export function parseNumFound(json: unknown): number {
  const n = (json as { response?: { numFound?: unknown } } | null)?.response?.numFound;
  return typeof n === "number" ? n : 0;
}

// Extract the game rows from an advancedsearch.php JSON response. Tolerant of a
// missing/!malformed body (returns []).
export function parseSearchResults(json: unknown): CatalogGame[] {
  const docs = (json as { response?: { docs?: unknown[] } } | null)?.response?.docs;
  if (!Array.isArray(docs)) return [];
  const out: CatalogGame[] = [];
  for (const d of docs) {
    const row = d as { identifier?: unknown; title?: unknown; year?: unknown };
    if (typeof row.identifier !== "string") continue;
    // IA occasionally returns an array for title/year — normalize to a scalar.
    const title = Array.isArray(row.title) ? row.title[0] : row.title;
    const year = Array.isArray(row.year) ? row.year[0] : row.year;
    out.push({
      id: row.identifier,
      title: typeof title === "string" ? title : row.identifier,
      ...(typeof year === "number" ? { year } : {}),
    });
  }
  return out;
}

// Pick the playable .swf out of an item's file list: prefer an explicit
// "Shockwave Flash" format, else a .swf extension; among candidates take the
// largest (the main movie, not a preloader stub). Null if none.
export function pickSwfFile(files: IaFile[]): IaFile | null {
  const swfs = files.filter((f) => f.format === "Shockwave Flash" || /\.swf$/i.test(f.name || ""));
  if (!swfs.length) return null;
  return swfs.reduce((best, f) => (Number(f.size || 0) > Number(best.size || 0) ? f : best));
}

// The proxied thumbnail URL for an item (extensionless IA services/img route).
export function thumbUrl(id: string): string {
  return `${proxyBase()}img/${encodeURIComponent(id)}`;
}

// The proxied .swf download URL. `file` may contain spaces/parens; each path
// segment is encoded (the Worker re-encodes upstream, but keep the URL valid).
export function downloadUrl(id: string, file: string): string {
  return `${proxyBase()}download/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;
}

// ── Async wrappers (fetch + the pure parsers above) ─────────────────────────

export interface SearchPage {
  games: CatalogGame[];
  total: number; // response.numFound — total matches, for pagination
}

export async function searchGames(
  query: string,
  opts?: { rows?: number; start?: number },
): Promise<SearchPage> {
  const res = await fetch(buildSearchUrl(query, opts?.rows, opts?.start));
  if (!res.ok) throw new Error(`search failed: HTTP ${res.status}`);
  const json = await res.json();
  return { games: parseSearchResults(json), total: parseNumFound(json) };
}

// Resolve a game's playable .swf: look up its file list, pick the movie, and
// return the proxied download URL + a display name. Throws if the item has no
// .swf.
export async function resolveSwf(id: string): Promise<{ url: string; name: string }> {
  const res = await fetch(`${METADATA_BASE}/${encodeURIComponent(id)}/files`);
  if (!res.ok) throw new Error(`metadata failed: HTTP ${res.status}`);
  const json = (await res.json()) as { result?: IaFile[]; files?: IaFile[] };
  const files = json.result ?? json.files ?? [];
  const swf = pickSwfFile(files);
  if (!swf) throw new Error("no Flash movie in this item");
  return { url: downloadUrl(id, swf.name), name: swf.name };
}
