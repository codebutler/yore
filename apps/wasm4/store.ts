// App-owned catalog, cartridge downloads and thumbnail lifetimes.
import { computed, signal } from "../../sdk/std/signal.ts";
const CATALOG = new URL("../../vendor/wasm4/catalog.json", import.meta.url).href;

export interface CatalogGame {
  readonly label: string;
  readonly slug: string;
}
export function createWasm4Store(fetcher: typeof fetch = fetch) {
  const games = signal<readonly CatalogGame[]>([]);
  const query = signal("");
  const mode = signal<"catalog" | "loading" | "playing" | "error">("catalog");
  const message = signal("Loading catalog…");
  const visible = computed(() =>
    games
      .get()
      .filter((game) => game.label.toLowerCase().includes(query.get().trim().toLowerCase())),
  );
  const lifetime = new AbortController();
  let launch: AbortController | null = null;
  const thumbnails = new Map<string, Promise<string | null>>();
  const urls: string[] = [];
  function cancel(): void {
    launch?.abort();
    launch = null;
  }
  return {
    games,
    query,
    visible,
    mode,
    message,
    async start(): Promise<void> {
      try {
        const response = await fetcher(CATALOG, { signal: lifetime.signal });
        if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
        const data = (await response.json()) as CatalogGame[];
        if (lifetime.signal.aborted) return;
        games.set(data);
        message.set(data.length ? "" : "No games found.");
      } catch {
        if (!lifetime.signal.aborted) message.set("Couldn’t load the cartridge catalog.");
      }
    },
    async launch(game: CatalogGame): Promise<{ bytes: Uint8Array; name: string } | null> {
      cancel();
      const request = new AbortController();
      launch = request;
      mode.set("loading");
      message.set(`Downloading ${game.label}…`);
      try {
        const response = await fetcher(
          `https://wasm4.org/carts/${encodeURIComponent(game.slug)}.wasm`,
          { signal: request.signal },
        );
        if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return request.signal.aborted || lifetime.signal.aborted
          ? null
          : { bytes, name: `wasm4-${game.slug}` };
      } catch (error) {
        if (!request.signal.aborted && !lifetime.signal.aborted) {
          mode.set("error");
          message.set(
            `Could not load “${game.label}”: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return null;
      }
    },
    thumbnail(game: CatalogGame): Promise<string | null> {
      let pending = thumbnails.get(game.slug);
      if (!pending) {
        pending = (async () => {
          try {
            // Fetch in CORS mode: wasm4.org supplies ACAO but not CORP.
            const response = await fetcher(
              `https://wasm4.org/carts/${encodeURIComponent(game.slug)}.png`,
              { signal: lifetime.signal },
            );
            if (!response.ok) return null;
            const blob = await response.blob();
            if (lifetime.signal.aborted) return null;
            const url = URL.createObjectURL(blob);
            urls.push(url);
            return url;
          } catch {
            return null;
          }
        })();
        thumbnails.set(game.slug, pending);
      }
      return pending;
    },
    playerState(
      this: void,
      state: {
        phase: "idle" | "loading" | "playing" | "error";
        message?: string;
      },
    ): void {
      if (state.phase === "idle") return;
      cancel();
      mode.set(state.phase);
      message.set(state.message ?? (state.phase === "loading" ? "Loading…" : ""));
    },
    showError(this: void, text: string): void {
      cancel();
      mode.set("error");
      message.set(text);
    },
    back(): void {
      cancel();
      mode.set("catalog");
      message.set("");
    },
    dispose(): void {
      lifetime.abort();
      cancel();
      for (const url of urls) URL.revokeObjectURL(url);
      thumbnails.clear();
    },
  };
}
