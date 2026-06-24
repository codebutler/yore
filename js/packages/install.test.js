import { test, expect } from "bun:test";
import { downloadStream, CancelError } from "./install.js";

/** @param {any[]} chunks @param {{ ok?: boolean, status?: number, total?: number }} [opts] */
function fakeResponse(chunks, { ok = true, status = 200, total } = /** @type {any} */ ({})) {
  const stream = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  const headers = new Map();
  if (total != null) headers.set("content-length", String(total));
  return /** @type {any} */ ({
    ok,
    status,
    body: stream,
    headers: { get: (k) => headers.get(k) ?? null },
  });
}

test("downloadStream concatenates chunks and reports progress", async () => {
  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const progress = [];
  const fetchImpl = /** @type {any} */ (async () => fakeResponse(chunks, { total: 5 }));
  const out = await downloadStream(fetchImpl, "x", { onProgress: (l, t) => progress.push([l, t]) });
  expect([...out]).toEqual([1, 2, 3, 4, 5]);
  expect(progress).toEqual([
    [3, 5],
    [5, 5],
  ]);
});

test("downloadStream throws on a non-ok response", async () => {
  const fetchImpl = /** @type {any} */ (async () => fakeResponse([], { ok: false, status: 404 }));
  await expect(downloadStream(fetchImpl, "x")).rejects.toThrow("HTTP 404");
});

test("CancelError is an Error subclass", () => {
  expect(new CancelError("sample")).toBeInstanceOf(Error);
});

// installCore tests
import { installCore } from "./install.js";

const ENTRY = {
  pkgId: "sample",
  title: "Sample Disc",
  isoName: "sample.iso",
  url: "/fixture.iso",
  bytes: 3,
  sha256: "good",
  version: 2,
  volumeName: "Sample Disc",
};

function bytesResponse(arr) {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(arr));
      c.close();
    },
  });
  return { ok: true, status: 200, body: stream, headers: { get: () => String(arr.length) } };
}

function fakeUi() {
  return {
    events: [],
    begin(o) {
      this.events.push(["begin", o.title]);
      return { signal: new AbortController().signal };
    },
    progress(l) {
      this.events.push(["progress", l]);
    },
    async fail(m) {
      this.events.push(["fail", m]);
      return "cancel";
    },
    async confirmUpdate() {
      this.events.push(["confirmUpdate"]);
      return "update";
    },
    async finish() {
      this.events.push(["finish"]);
    },
  };
}

function baseDeps(over = {}) {
  return /** @type {any} */ ({
    stat: async () => null,
    mkdirp: async () => {},
    write: async (path, rec) => ({ ...rec, id: "id1", path }),
    mountIso: async (rec, { base }) => `${base}/${ENTRY.volumeName}`,
    verify: async () => true,
    fetchImpl: async () => bytesResponse([1, 2, 3]),
    ui: fakeUi(),
    ...over,
  });
}

test("fresh install: fetch → verify → write → mount", async () => {
  const deps = baseDeps();
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(deps.ui.events.map((e) => e[0])).toEqual(["begin", "progress", "finish"]);
});

test("already installed, same version: mounts without fetching", async () => {
  let fetched = false;
  const deps = baseDeps({
    stat: async () => ({ id: "id1", path: "/Home/Library/Discs/sample.iso", pkgVersion: 2 }),
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
  });
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(fetched).toBe(false);
  expect(deps.ui.events).toEqual([]);
});

test("stale version, user keeps current: mounts existing without fetching", async () => {
  let fetched = false;
  const deps = baseDeps({
    stat: async () => ({ id: "id1", path: "/Home/Library/Discs/sample.iso", pkgVersion: 1 }),
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
    ui: {
      ...fakeUi(),
      async confirmUpdate() {
        return "keep";
      },
    },
  });
  expect(await installCore(ENTRY, deps)).toBe("/Discs/Sample Disc");
  expect(fetched).toBe(false);
});

test("checksum mismatch then cancel: rejects with CancelError, nothing written", async () => {
  let wrote = false;
  const deps = baseDeps({
    verify: async () => false,
    write: async (p, r) => {
      wrote = true;
      return { ...r, id: "x", path: p };
    },
  });
  await expect(installCore(ENTRY, deps)).rejects.toBeInstanceOf(CancelError);
  expect(wrote).toBe(false);
});

test("stale version, user updates: unmountExisting called, fetch + write + mount performed", async () => {
  let unmountCalledWith = null;
  let fetched = false;
  let wrote = false;
  const deps = baseDeps({
    stat: async () => ({ id: "id1", path: "/Home/Library/Discs/sample.iso", pkgVersion: 1 }),
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
    write: async (p, r) => {
      wrote = true;
      return { ...r, id: "id1", path: p };
    },
    ui: {
      ...fakeUi(),
      async confirmUpdate() {
        return "update";
      },
    },
    unmountExisting: (id) => {
      unmountCalledWith = id;
      return true;
    },
  });
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(unmountCalledWith).toBe("id1");
  expect(fetched).toBe(true);
  expect(wrote).toBe(true);
});
