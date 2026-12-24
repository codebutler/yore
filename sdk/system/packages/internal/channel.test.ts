import { fixturePromise } from "../../../std/testing/promise.ts";
import { beforeAll, afterAll, test, expect } from "bun:test";
import { askNobody, withinLimit } from "./ask-host.ts";
import { resolvePackageEntry } from "./channel.ts";
import { bindVfsFolders } from "../../testing/internal/folders.ts";

// Services here ask the bound filesystem for their folders.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

const ROW = {
  pkgId: "omnia",
  title: "Omnia Reference",
  isoName: "omnia.iso",
  url: "https://host/packages/omnia/1.iso",
  bytes: 100,
  sha256: "a".repeat(64),
  version: 1,
  volumeName: "Omnia Reference",
  channel: true,
};

const STATIC = { ...ROW, pkgId: "sample", channel: false };

function jsonResp(
  body: {
    version?: string | number;
    image?:
      | { url: string; bytes: number; sha256: string }
      | { url: string; bytes: number; sha256: string }
      | { url: string; bytes: number; sha256: string };
    nope?: boolean;
    minEngine?: number;
  },
  ok = true,
  status = 200,
): Response {
  // A fake Response — only `ok`/`status`/`json()` are exercised by
  // resolvePackageEntry, so the rest of the (large) Response interface is
  // deliberately unimplemented here.
  return { ok, status, json: () => fixturePromise(() => body) } as unknown as Response;
}

test("non-channel package returns the static row unchanged", async () => {
  const entry = await resolvePackageEntry("sample", {
    getPackage: () => STATIC,
    fetchImpl: () => {
      throw new Error("should not fetch");
    },
  });
  expect(entry).toEqual(STATIC);
});

test("channel package overlays live version/url/bytes/sha256 from latest.json", async () => {
  const latest = {
    version: 3,
    image: { url: "https://host/packages/omnia/3.iso", bytes: 999, sha256: "b".repeat(64) },
  };
  const entry = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: () => fixturePromise(() => jsonResp(latest)),
  });
  expect(entry.version).toBe(3);
  expect(entry.url).toBe("https://host/packages/omnia/3.iso");
  expect(entry.bytes).toBe(999);
  expect(entry.sha256).toBe("b".repeat(64));
  // static metadata preserved
  expect(entry.isoName).toBe("omnia.iso");
  expect(entry.volumeName).toBe("Omnia Reference");
});

test("offline with an installed disc reuses the installed version/sha", async () => {
  const entry = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: () => {
      return fixturePromise(() => {
        throw new Error("offline");
      });
    },
    stat: () => fixturePromise(() => ({ pkgVersion: 2, size: 555, sha256: "c".repeat(64) })),
  });
  expect(entry.version).toBe(2);
  expect(entry.bytes).toBe(555);
  expect(entry.sha256).toBe("c".repeat(64));
});

test("no pointer and nothing installed → seed from the static row", async () => {
  const entry = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: () => fixturePromise(() => jsonResp(null, false, 404)),
    stat: () => fixturePromise(() => null),
  });
  expect(entry).toEqual(ROW);
});

test("an empty seed with no pointer and nothing installed is unpublished", async () => {
  const EMPTY = { ...ROW, bytes: 0, sha256: "0".repeat(64) };
  // Only a real 404 says so (the host's 404 carries CORS, so it is read).
  const entry = await resolvePackageEntry("omnia", {
    getPackage: () => EMPTY,
    fetchImpl: () => fixturePromise(() => jsonResp(null, false, 404)),
    stat: () => fixturePromise(() => null),
  });
  expect(entry).toEqual({ ...EMPTY, unpublished: true });
  // A disc already installed for it is what resolves, never unpublished.
  const installed = await resolvePackageEntry("omnia", {
    getPackage: () => EMPTY,
    fetchImpl: () => fixturePromise(() => jsonResp(null, false, 404)),
    stat: () => fixturePromise(() => ({ pkgVersion: 1, size: 7, sha256: "d".repeat(64) })),
  });
  expect(installed.unpublished).toBeUndefined();
  expect(installed.version).toBe(1);
  // Published: the pointer's image, never unpublished.
  const live = await resolvePackageEntry("omnia", {
    getPackage: () => EMPTY,
    fetchImpl: () =>
      fixturePromise(() =>
        jsonResp({ version: 2, image: { url: "u", bytes: 9, sha256: "e".repeat(64) } }),
      ),
  });
  expect(live.unpublished).toBeUndefined();
});

test("malformed latest.json falls back (does not crash), published unknown", async () => {
  const entry = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: () => fixturePromise(() => jsonResp({ nope: true })),
    stat: () => fixturePromise(() => null),
  });
  expect(entry).toEqual({ ...ROW, unreachable: true });
});

test("a host that cannot be reached is unreachable, never unpublished", async () => {
  const EMPTY = { ...ROW, bytes: 0, sha256: "0".repeat(64) };
  for (const fetchImpl of [
    // Offline, or a cross-origin answer the page may not read.
    () => fixturePromise<Response>(() => Promise.reject(new TypeError("Failed to fetch"))),
    // The host answered, but not with a pointer or a 404.
    () => fixturePromise(() => jsonResp(null, false, 503)),
  ]) {
    for (const seed of [EMPTY, ROW]) {
      const entry = await resolvePackageEntry("omnia", {
        getPackage: () => seed,
        fetchImpl,
        stat: () => fixturePromise(() => null),
      });
      expect(entry).toEqual({ ...seed, unreachable: true });
    }
  }
  // An installed disc resolves as itself, whatever the host does.
  const installed = await resolvePackageEntry("omnia", {
    getPackage: () => EMPTY,
    fetchImpl: () => fixturePromise<Response>(() => Promise.reject(new TypeError("offline"))),
    stat: () => fixturePromise(() => ({ pkgVersion: 1, size: 7, sha256: "d".repeat(64) })),
  });
  expect(installed.unreachable).toBeUndefined();
  expect(installed.unpublished).toBeUndefined();
});

test("channel latest.json minEngine is carried onto the resolved entry (#401)", async () => {
  const latest = {
    version: "abc123",
    minEngine: 9,
    image: {
      url: "https://host/packages/linux/abc123/linux.iso",
      bytes: 5,
      sha256: "d".repeat(64),
    },
  };
  const entry = await resolvePackageEntry("linux", {
    getPackage: () => ({ ...ROW, pkgId: "linux" }),
    fetchImpl: () => fixturePromise(() => jsonResp(latest)),
  });
  expect(entry.minEngine).toBe(9);
  // Channels that don't publish minEngine stay untouched.
  const plain = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: () =>
      fixturePromise(() =>
        jsonResp({ version: 3, image: { url: "u", bytes: 1, sha256: "e".repeat(64) } }),
      ),
  });
  expect("minEngine" in plain).toBe(false);
});

test("a host that never answers does not hold the caller up", async () => {
  const signals: Array<AbortSignal | null | undefined> = [];
  const silent = ((_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    // (Not even the end of its signal ends it.)
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  const failed: unknown = await withinLimit(
    silent,
    1,
  )("https://host/latest.json").catch((error: unknown) => error);
  expect(String(failed)).toContain("did not answer in time");
  expect(signals[0]?.aborted).toBe(true);
});

test("asked of nobody, an installed disc is known and another is not reachable", async () => {
  const known = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: askNobody,
    stat: () => fixturePromise(() => ({ pkgVersion: 2, size: 5, sha256: "c".repeat(64) })),
  });
  expect(known).toMatchObject({ version: 2, bytes: 5 });
  const absent = await resolvePackageEntry("omnia", {
    getPackage: () => ROW,
    fetchImpl: askNobody,
    stat: () => fixturePromise(() => null),
  });
  expect(absent.unreachable).toBe(true);
});
