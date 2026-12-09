import { expect, test, mock } from "bun:test";
import { HttpBase } from "../../../../vendor/unkernel/dist/web.mjs";
import { hasDebianImagePieces, openImageCache, pruneDebianImagePieces } from "./image-cache.ts";

const piece = 1024 * 1024,
  size = piece + 5,
  url = "https://example.test/dir/debian.erofs";
function fixture() {
  const entries = new Map<string, Response>();
  const cache = {
    match: (key: string) => Promise.resolve(entries.get(key)?.clone()),
    put: (key: string, r: Response) => {
      entries.set(key, r);
      return Promise.resolve();
    },
  };
  const openCache = mock(() => Promise.resolve(cache));
  const payload = new Uint8Array(size);
  payload.set([1, 2, 3, 4, 5, 6, 7], piece - 2);
  const network = mock((_input: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range");
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range ?? "") ?? [];
    if (!start || !end) throw Error("Unexpected fetch");
    return Promise.resolve(
      new Response(payload.slice(Number(start), Number(end) + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${String(size)}` },
      }),
    );
  });
  const options = {
    baseURL: "https://example.test/dir/worker.ts",
    network,
    openCache,
    storage: { getDirectory: () => Promise.reject(new DOMException("disabled", "SecurityError")) },
  };
  return {
    options,
    openCache,
    network,
    open: () => openImageCache(url, size, "linux-debian-v", options),
  };
}
test("OPFS denial falls back to Cache API; cross-piece and open-ended reads share the short last piece", async () => {
  const f = fixture(),
    cache = await f.open();
  expect(f.openCache).toHaveBeenCalledWith("linux-debian-v");
  const r = await cache.fetch(
    new Request(url, { headers: { range: `bytes=${String(piece - 2)}-` } }),
  );
  expect(r.headers.get("content-range")).toBe(
    `bytes ${String(piece - 2)}-${String(size - 1)}/${String(size)}`,
  );
  expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(f.network).toHaveBeenCalledTimes(2);
  const offline = await f.open();
  for (const variant of ["./debian.erofs", new URL(url + "#disk"), url]) {
    const hit = await offline.fetch(variant, {
      headers: { range: `bytes=${String(piece)}-${String(size - 1)}` },
    });
    expect([...new Uint8Array(await hit.arrayBuffer())]).toEqual([3, 4, 5, 6, 7]);
  }
  expect(f.network).toHaveBeenCalledTimes(2);
});
test("the vendored HttpBase reopens and reads the image while offline", async () => {
  const f = fixture();
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (await f.open()).fetch;
    const online = await HttpBase.open(url, { strict: true, readAhead: 0 });
    expect([...(await online.read(piece - 2, 7))]).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(f.network).toHaveBeenCalledTimes(2);
    f.network.mockImplementation(() => Promise.reject(new Error("offline")));
    globalThis.fetch = (await f.open()).fetch;
    const offline = await HttpBase.open(url, { strict: true, readAhead: 0 });
    expect([...(await offline.read(piece - 2, 7))]).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(f.network).toHaveBeenCalledTimes(2);
  } finally {
    globalThis.fetch = original;
  }
});
test("concurrent overlapping reads fetch a piece once", async () => {
  const f = fixture(),
    cache = await f.open();
  await Promise.all(
    ["bytes=0-7", "bytes=3-9"].map(async (range) => {
      const r = await cache.fetch(url, { headers: { range } });
      await r.arrayBuffer();
    }),
  );
  expect(f.network).toHaveBeenCalledTimes(1);
});
for (const [label, status, header] of [
  ["full response", 200, ""],
  ["wrong range", 206, "bytes 1-2/3"],
  ["short body", 206, `bytes 0-${String(piece - 1)}/${String(size)}`],
] as const) {
  test("rejects " + label + " before caching", async () => {
    const f = fixture();
    f.network.mockImplementationOnce(() =>
      Promise.resolve(new Response("x", { status, headers: { "content-range": header } })),
    );
    const cache = await f.open();
    const read = await cache.fetch(url, { headers: { range: "bytes=0-1" } });
    expect(
      await read.arrayBuffer().then(
        () => false,
        () => true,
      ),
    ).toBe(true);
    const retry = await cache.fetch(url, { headers: { range: "bytes=0-1" } });
    expect((await retry.arrayBuffer()).byteLength).toBe(2);
    expect(f.network).toHaveBeenCalledTimes(2);
  });
}
test("prunes old versions from both stores and preserves current and unrelated entries", async () => {
  const names = ["linux-debian-1", "linux-debian-2", "linux-debian-3", "other"];
  const opfs = new Set(names),
    cache = new Set(names);
  await pruneDebianImagePieces("2", {
    root: {
      keys: () => opfs.values(),
      removeEntry: (n: string) => Promise.resolve(opfs.delete(n)),
    },
    cache: {
      keys: () => Promise.resolve([...cache]),
      delete: (n: string) => Promise.resolve(cache.delete(n)),
    },
  });
  expect([...opfs]).toEqual(["linux-debian-2", "other"]);
  expect([...cache]).toEqual([...opfs]);
});

test("hasDebianImagePieces ignores empty OPFS directories and empty caches", async () => {
  const emptyRoot = {
    keys: () => ["linux-debian-1"].values(),
    getDirectoryHandle: () => Promise.resolve({ keys: () => [].values() }),
  };
  const emptyCache = {
    keys: () => Promise.resolve(["linux-debian-1"]),
    open: () => Promise.resolve({ keys: () => Promise.resolve([]) }),
  };
  expect(await hasDebianImagePieces({ root: null, cache: undefined })).toBe(false);
  expect(await hasDebianImagePieces({ root: emptyRoot, cache: emptyCache })).toBe(false);

  const nonEmptyRoot = {
    keys: () => ["linux-debian-1"].values(),
    getDirectoryHandle: () => Promise.resolve({ keys: () => ["0"].values() }),
  };
  expect(await hasDebianImagePieces({ root: nonEmptyRoot, cache: emptyCache })).toBe(true);

  const nonEmptyCache = {
    keys: () => Promise.resolve(["linux-debian-1"]),
    open: () => Promise.resolve({ keys: () => Promise.resolve([{}]) }),
  };
  expect(await hasDebianImagePieces({ root: emptyRoot, cache: nonEmptyCache })).toBe(true);
});

test("onFetchError fires when a piece fetch fails", async () => {
  const f = fixture();
  const errors: Array<{ start: number; message: string }> = [];
  f.network.mockImplementationOnce(() => Promise.reject(new Error("offline")));
  const cache = await openImageCache(url, size, "linux-debian-v", {
    ...f.options,
    onFetchError(err, start) {
      errors.push({ start, message: err instanceof Error ? err.message : String(err) });
    },
  });
  const res = await cache.fetch(url, { headers: { range: "bytes=0-1" } });
  expect(
    await res.arrayBuffer().then(
      () => "",
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    ),
  ).toBe("offline");
  expect(errors).toEqual([{ start: 0, message: "offline" }]);
});
