// Flash catalog data, network policy and app state. Safe to import headless.
import { getAppValue } from "../../sdk/system/prefs.ts";
import { signal } from "../../sdk/std/signal.ts";

const COLLECTION = "softwarelibrary_flash_games";
const SEARCH_ENDPOINT = "https://archive.org/advancedsearch.php";
const METADATA_BASE = "https://archive.org/metadata";

// The pc preview Worker's IA proxy route. Overridable via app preferences for a
// local test proxy (the production Worker deploy is a manual step — see the
// disc-packages norm: CI never hits the live Worker).
const DEFAULT_PROXY = "https://pc-previews.eric-c6b.workers.dev/archive/";
export function proxyBase(): string {
  const value = getAppValue("flash", "catalogProxy");
  return typeof value === "string" && value ? value : DEFAULT_PROXY;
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
  params.set("page", String(Math.floor(start / rows) + 1));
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
    const title: unknown = Array.isArray(row.title) ? row.title[0] : row.title;
    const year: unknown = Array.isArray(row.year) ? row.year[0] : row.year;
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
  opts?: { rows?: number; start?: number; signal?: AbortSignal },
): Promise<SearchPage> {
  const res = await fetch(buildSearchUrl(query, opts?.rows, opts?.start), { signal: opts?.signal });
  if (!res.ok) throw new Error(`search failed: HTTP ${String(res.status)}`);
  const json: unknown = await res.json();
  return { games: parseSearchResults(json), total: parseNumFound(json) };
}

// Resolve a game's playable .swf: look up its file list, pick the movie, and
// return the proxied download URL + a display name. Throws if the item has no
// .swf.
export async function resolveSwf(
  id: string,
  signal?: AbortSignal,
): Promise<{ url: string; name: string }> {
  const res = await fetch(`${METADATA_BASE}/${encodeURIComponent(id)}/files`, { signal });
  if (!res.ok) throw new Error(`metadata failed: HTTP ${String(res.status)}`);
  const json = (await res.json()) as { result?: IaFile[]; files?: IaFile[] };
  const files = json.result ?? json.files ?? [];
  const swf = pickSwfFile(files);
  if (!swf) throw new Error("no Flash movie in this item");
  return { url: downloadUrl(id, swf.name), name: swf.name };
}

export interface FlashCatalogDependencies {
  search: typeof searchGames;
  resolve: typeof resolveSwf;
  fetch: typeof fetch;
}

export function createFlashStore(
  deps: FlashCatalogDependencies = { search: searchGames, resolve: resolveSwf, fetch },
) {
  const fetcher = deps.fetch;
  const games = signal<readonly CatalogGame[]>([]);
  const query = signal("");
  const catalogMessage = signal("Searching…");
  const message = signal("");
  const status = signal("Browsing catalog");
  const mode = signal<"catalog" | "loading" | "playing" | "error">("catalog");
  let total = 0;
  let nextStart = 0;
  let pageRequest: AbortController | null = null;
  let movieRequest: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  // Async responses must consult the current lifetime, which may have ended
  // while the request was pending.
  function isDisposed(): boolean {
    return disposed;
  }
  async function page(reset: boolean): Promise<void> {
    if (disposed || (!reset && (pageRequest || nextStart >= total))) return;
    pageRequest?.abort();
    const request = new AbortController();
    pageRequest = request;
    if (reset) {
      games.set([]);
      total = 0;
      nextStart = 0;
      catalogMessage.set("Searching…");
    }
    try {
      const result = await deps.search(query.get(), {
        rows: 60,
        start: nextStart,
        signal: request.signal,
      });
      if (request.signal.aborted || isDisposed()) return;
      const seen = new Set(games.get().map((game) => game.id));
      const additions = result.games.filter((game) => {
        if (seen.has(game.id)) return false;
        seen.add(game.id);
        return true;
      });
      nextStart += result.games.length;
      games.set([...games.get(), ...additions]);
      total = result.games.length ? result.total : nextStart;
      catalogMessage.set(games.get().length ? "" : "No games found.");
      const count = total.toLocaleString();
      status.set(
        total
          ? games.get().length < total
            ? `${String(games.get().length)} of ${count} Flash games`
            : `${count} Flash games`
          : "No games found",
      );
    } catch {
      if (!request.signal.aborted && !isDisposed())
        catalogMessage.set("Couldn’t reach the Internet Archive.");
    } finally {
      if (pageRequest === request) pageRequest = null;
    }
  }
  function cancelMovie(): void {
    movieRequest?.abort();
    movieRequest = null;
  }
  return {
    games,
    query,
    message,
    catalogMessage,
    mode,
    status,
    search(this: void, value: string): void {
      query.set(value);
      pageRequest?.abort();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void page(true);
      }, 250);
    },
    start: () => page(true),
    loadMore: () => page(false),
    async launch(game: CatalogGame): Promise<{ bytes: Uint8Array; name: string } | null> {
      cancelMovie();
      const request = new AbortController();
      movieRequest = request;
      mode.set("loading");
      message.set(`Loading ${game.title}…`);
      try {
        const resolved = await deps.resolve(game.id, request.signal);
        const response = await fetcher(resolved.url, { signal: request.signal });
        if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (disposed || request.signal.aborted) return null;
        return { bytes, name: game.title || resolved.name };
      } catch (error) {
        if (!disposed && !request.signal.aborted) {
          mode.set("error");
          message.set(
            `Couldn’t load “${game.title}”: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return null;
      }
    },
    playerState(this: void, state: { name: string | null; error?: string }): void {
      cancelMovie();
      if (state.error) {
        mode.set("error");
        message.set(state.error);
      } else if (state.name) mode.set("playing");
    },
    back(): void {
      cancelMovie();
      mode.set("catalog");
      message.set(games.get().length ? "" : "No games found.");
    },
    dispose(): void {
      disposed = true;
      pageRequest?.abort();
      cancelMovie();
      if (timer) clearTimeout(timer);
    },
  };
}
