import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  buildSearchUrl,
  parseSearchResults,
  parseNumFound,
  pickSwfFile,
  thumbUrl,
  downloadUrl,
} from "./store.ts";

test("buildSearchUrl: empty query browses the whole collection by downloads", () => {
  const url = new URL(buildSearchUrl(""));
  expect(url.pathname).toBe("/advancedsearch.php");
  expect(url.searchParams.get("q")).toBe("collection:softwarelibrary_flash_games");
  expect(url.searchParams.get("sort[]")).toBe("downloads desc");
  expect(url.searchParams.get("output")).toBe("json");
  expect(url.searchParams.getAll("fl[]")).toEqual(["identifier", "title", "year"]);
});

test("buildSearchUrl: a query is ANDed within the collection", () => {
  const url = new URL(buildSearchUrl("mario"));
  expect(url.searchParams.get("q")).toBe("collection:softwarelibrary_flash_games AND (mario)");
});

test("buildSearchUrl: converts row offsets to Archive.org page numbers", () => {
  const url = new URL(buildSearchUrl("", 12, 24));
  expect(url.searchParams.get("rows")).toBe("12");
  expect(url.searchParams.get("page")).toBe("3");
  expect(url.searchParams.has("start")).toBe(false);
});

test("buildSearchUrl: defaults to the first page", () => {
  expect(new URL(buildSearchUrl("")).searchParams.get("page")).toBe("1");
});

test("parseNumFound: reads response.numFound, 0 when absent", () => {
  expect(parseNumFound({ response: { numFound: 6501 } })).toBe(6501);
  expect(parseNumFound({ response: {} })).toBe(0);
  expect(parseNumFound(null)).toBe(0);
});

test("parseSearchResults: extracts id/title/year, skips rows without an id", () => {
  const games = parseSearchResults({
    response: {
      docs: [
        { identifier: "bloxors", title: "Bloxorz", year: 2007 },
        { title: "no id here" },
        { identifier: "swords", title: "Swords and Sandals 2" },
      ],
    },
  });
  expect(games).toEqual([
    { id: "bloxors", title: "Bloxorz", year: 2007 },
    { id: "swords", title: "Swords and Sandals 2" },
  ]);
});

test("parseSearchResults: normalizes array-valued title/year and defaults title to id", () => {
  const games = parseSearchResults({
    response: {
      docs: [{ identifier: "x", title: ["A", "B"], year: [2003, 2004] }, { identifier: "y" }],
    },
  });
  expect(games[0]).toEqual({ id: "x", title: "A", year: 2003 });
  expect(games[1]).toEqual({ id: "y", title: "y" });
});

test("parseSearchResults: tolerates malformed input", () => {
  expect(parseSearchResults(null)).toEqual([]);
  expect(parseSearchResults({})).toEqual([]);
  expect(parseSearchResults({ response: {} })).toEqual([]);
});

test("pickSwfFile: prefers Shockwave Flash format, largest wins", () => {
  const swf = pickSwfFile([
    { name: "preloader.swf", format: "Shockwave Flash", size: "1000" },
    { name: "game.swf", format: "Shockwave Flash", size: "5000000" },
    { name: "cover.jpg", format: "JPEG", size: "9999999" },
  ]);
  expect(swf?.name).toBe("game.swf");
});

test("pickSwfFile: falls back to a .swf extension when format is absent", () => {
  const swf = pickSwfFile([{ name: "thing.swf", size: "10" }]);
  expect(swf?.name).toBe("thing.swf");
});

test("pickSwfFile: null when no Flash movie present", () => {
  expect(pickSwfFile([{ name: "readme.txt", format: "Text" }])).toBeNull();
  expect(pickSwfFile([])).toBeNull();
});

test("thumbUrl / downloadUrl: hit the proxy and encode segments", () => {
  // No localStorage override in the bun env → the default production proxy.
  expect(thumbUrl("bloxors")).toBe("https://pc-previews.eric-c6b.workers.dev/archive/img/bloxors");
  expect(downloadUrl("swords", "Swords and Sandals 2 (v 2.1.0).swf")).toBe(
    "https://pc-previews.eric-c6b.workers.dev/archive/download/swords/Swords%20and%20Sandals%202%20(v%202.1.0).swf",
  );
});

import { createFlashStore, type SearchPage } from "./store.ts";

test("a superseded catalog search cannot append stale results", async () => {
  let resolveOld!: (page: SearchPage) => void;
  const requests: string[] = [];
  const store = createFlashStore({
    search: async (query) => {
      requests.push(query);
      if (!query)
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      return { games: [{ id: "new", title: "New" }], total: 1 };
    },
    resolve: () => fixturePromise(() => ({ url: "movie", name: "Movie" })),
    fetch: globalThis.fetch,
  });
  const pending = store.start();
  store.search("new");
  resolveOld({ games: [{ id: "old", title: "Old" }], total: 99 });
  await pending;
  expect(store.games.get()).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(requests).toEqual(["", "new"]);
  expect(store.games.get().map((game) => game.id)).toEqual(["new"]);
  store.dispose();
});

test("Back cancels a movie download even when the server completes it late", async () => {
  let finish!: (value: { url: string; name: string }) => void;
  const store = createFlashStore({
    search: () => fixturePromise(() => ({ games: [], total: 0 })),
    resolve: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    fetch: (() => fixturePromise(() => new Response(new Uint8Array([1])))) as typeof fetch,
  });
  const pending = store.launch({ id: "game", title: "Game" });
  expect(store.mode.get()).toBe("loading");
  store.back();
  finish({ url: "late.swf", name: "Late" });
  expect(await pending).toBeNull();
  expect(store.mode.get()).toBe("catalog");
  store.dispose();
});

test("pagination appends stable items and stops after an empty page", async () => {
  const starts: number[] = [];
  const game = { id: "first", title: "First" };
  const store = createFlashStore({
    search: (_query, options) => {
      return fixturePromise(() => {
        starts.push(options?.start ?? 0);
        return { games: starts.length === 1 ? [game] : [], total: 100 };
      });
    },
    resolve: () => fixturePromise(() => ({ url: "movie", name: "Movie" })),
    fetch: globalThis.fetch,
  });
  await store.start();
  await store.loadMore();
  await store.loadMore();
  expect(starts).toEqual([0, 1]);
  expect(store.games.get()[0]).toBe(game);
  store.dispose();
});

test("movie fetch does not receive the dependency object as its receiver", async () => {
  const store = createFlashStore({
    search: () => fixturePromise(() => ({ games: [], total: 0 })),
    resolve: () => fixturePromise(() => ({ url: "movie.swf", name: "Movie" })),
    fetch: function (this: unknown) {
      return fixturePromise(() => {
        if (this !== undefined) throw new TypeError("Illegal invocation");
        return new Response(new Uint8Array([1, 2, 3]));
      });
    } as typeof fetch,
  });
  expect(await store.launch({ id: "movie", title: "Movie" })).toEqual({
    bytes: new Uint8Array([1, 2, 3]),
    name: "Movie",
  });
  store.dispose();
});
