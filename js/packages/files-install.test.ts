import { test, expect } from "bun:test";
import {
  installFilesCore,
  filesStatus,
  removeFiles,
  readReceipt,
  RECEIPT_SCOPE,
  receiptKey,
} from "./files-install.ts";
import { CancelError } from "./install.ts";

const ENTRY = {
  pkgId: "butler-test",
  title: "Butler Model — Test",
  kind: "files",
  bytes: 8,
  version: 2,
} as any;

const MANIFEST = {
  pkgId: "butler-test",
  totalBytes: 8,
  files: [
    {
      key: "https://hf/m/resolve/main/a.bin",
      url: "https://hf/m/resolve/sha1/a.bin",
      scope: "webllm/model",
      bytes: 3,
      sha256: "sha-a",
    },
    {
      key: "https://hf/m/resolve/main/mlc-chat-config.json",
      url: "https://hf/m/resolve/sha1/mlc-chat-config.json",
      scope: "webllm/config",
      bytes: 2,
      sha256: "sha-c",
    },
    {
      key: "https://gh/lib.wasm",
      url: "https://gh/lib.wasm",
      scope: "webllm/wasm",
      bytes: 3,
      sha256: "sha-w",
    },
  ],
} as any;

// In-memory FileStore fake: Map<scope, Map<key, Blob>>.
function fakeStore(seed = {}) {
  /** @type {Map<string, Map<string, Blob>>} */
  const scopes: Map<string, Map<string, Blob>> = new Map();
  for (const [scope, entries] of Object.entries(seed)) {
    scopes.set(scope, new Map(Object.entries(entries)));
  }
  const scopeMap = (s: string) => scopes.get(s) ?? scopes.set(s, new Map()).get(s);
  return {
    scopes,
    async has(scope: string, key: string) {
      return scopeMap(scope).has(key);
    },
    async put(scope: string, key: string, blob: Blob) {
      scopeMap(scope).set(key, blob);
    },
    async read(scope: any, key: string) {
      return scopeMap(scope).get(key) ?? null;
    },
    async delete(scope: string, key: string) {
      return scopeMap(scope).delete(key);
    },
  };
}

function fakeUi() {
  return {
    events: [] as any[],
    begin(o: { isUpdate: any }) {
      this.events.push(["begin", o.isUpdate]);
      return { signal: new AbortController().signal };
    },
    progress(l: any) {
      this.events.push(["progress", l]);
    },
    async fail(m: any) {
      this.events.push(["fail", m]);
    },
    async finish(o: { isUpdate: any }) {
      this.events.push(["finish", o.isUpdate]);
    },
  };
}

// fetch fake: serves each url with `bytes` matching the manifest row.
function fakeFetch(log: string[] = []) {
  return (async (url: string) => {
    log.push(url);
    const row = MANIFEST.files.find((f) => f.url === url);
    const body = new Uint8Array(row ? row.bytes : 1);
    return {
      ok: true,
      status: 200,
      headers: { get: () => String(body.length) },
      body: new ReadableStream({
        start(c) {
          c.enqueue(body);
          c.close();
        },
      }),
    };
  }) as unknown as typeof fetch;
}

// verify fake: accepts when the expected sha matches the manifest row's.
const verifyBySize = async (blob: { size: number }, sha: string) =>
  MANIFEST.files.some((f) => f.sha256 === sha && f.bytes === blob.size);

function deps(
  store: {
    scopes: Map<string, Map<string, Blob>>;
    has: (scope: any, key: any) => Promise<boolean>;
    put: (scope: any, key: any, blob: any) => Promise<void>;
    read: (scope: any, key: any) => Promise<Blob>;
    delete: (scope: any, key: any) => Promise<boolean>;
  },
  over = {},
) {
  return {
    store,
    verify: verifyBySize,
    ui: fakeUi(),
    fetchImpl: fakeFetch(),
    ...over,
  } as any;
}

test("fresh install: every file fetched, verified, stored; receipt written", async () => {
  const store = fakeStore();
  const fetched: any[] = [];
  const d = deps(store, { fetchImpl: fakeFetch(fetched) });
  await installFilesCore(ENTRY, MANIFEST, d);
  expect(fetched).toEqual(MANIFEST.files.map((f) => f.url));
  for (const f of MANIFEST.files) expect(await store.has(f.scope, f.key)).toBe(true);
  expect(await readReceipt(store, ENTRY.pkgId)).toEqual({ version: 2 });
  expect(d.ui.events[0]).toEqual(["begin", false]);
  expect(d.ui.events.at(-1)).toEqual(["finish", false]);
});

test("interrupted install resumes: already-present keys are not re-fetched", async () => {
  const store = fakeStore({
    "webllm/model": { [MANIFEST.files[0].key]: new Blob([new Uint8Array(3)]) },
  });
  const fetched: any[] = [];
  await installFilesCore(ENTRY, MANIFEST, deps(store, { fetchImpl: fakeFetch(fetched) }));
  expect(fetched).toEqual([MANIFEST.files[1].url, MANIFEST.files[2].url]);
});

test("already current: no wizard, no fetch", async () => {
  const store = fakeStore();
  await installFilesCore(ENTRY, MANIFEST, deps(store)); // install once
  const fetched: any[] = [];
  const d = deps(store, { fetchImpl: fakeFetch(fetched) });
  await installFilesCore(ENTRY, MANIFEST, d);
  expect(fetched).toEqual([]);
  expect(d.ui.events).toEqual([]);
});

test("pre-package cache is adopted: keys present, no receipt → receipt written silently", async () => {
  const store = fakeStore();
  await installFilesCore(ENTRY, MANIFEST, deps(store));
  await store.delete(RECEIPT_SCOPE, receiptKey(ENTRY.pkgId));
  const d = deps(store);
  await installFilesCore(ENTRY, MANIFEST, d);
  expect(d.ui.events).toEqual([]); // no wizard
  expect(await readReceipt(store, ENTRY.pkgId)).toEqual({ version: 2 });
});

test("stale receipt: update flow re-fetches everything", async () => {
  const store = fakeStore();
  await installFilesCore(ENTRY, MANIFEST, deps(store));
  await store.put(
    RECEIPT_SCOPE,
    receiptKey(ENTRY.pkgId),
    new Blob([JSON.stringify({ version: 1 })]),
  );
  const fetched: any[] = [];
  const d = deps(store, { fetchImpl: fakeFetch(fetched) });
  await installFilesCore(ENTRY, MANIFEST, d);
  expect(fetched).toEqual(MANIFEST.files.map((f) => f.url)); // no skip on update
  expect(d.ui.events[0]).toEqual(["begin", true]);
  expect(d.ui.events.at(-1)).toEqual(["finish", true]);
  expect(await readReceipt(store, ENTRY.pkgId)).toEqual({ version: 2 });
});

test("checksum mismatch fails the install and writes no receipt", async () => {
  const store = fakeStore();
  const d = deps(store, { verify: async () => false });
  await expect(installFilesCore(ENTRY, MANIFEST, d)).rejects.toBeInstanceOf(CancelError);
  expect(d.ui.events.some((e) => e[0] === "fail")).toBe(true);
  expect(await readReceipt(store, ENTRY.pkgId)).toBe(null);
});

test("filesStatus reports missing / current / stale", async () => {
  const store = fakeStore();
  expect((await filesStatus(ENTRY, MANIFEST, store)).state).toBe("missing");
  await installFilesCore(ENTRY, MANIFEST, deps(store));
  expect((await filesStatus(ENTRY, MANIFEST, store)).state).toBe("current");
  expect((await filesStatus({ ...ENTRY, version: 3 }, MANIFEST, store)).state).toBe("stale");
});

test("removeFiles drops every key and the receipt", async () => {
  const store = fakeStore();
  await installFilesCore(ENTRY, MANIFEST, deps(store));
  await removeFiles(ENTRY, MANIFEST, store);
  for (const f of MANIFEST.files) expect(await store.has(f.scope, f.key)).toBe(false);
  expect(await readReceipt(store, ENTRY.pkgId)).toBe(null);
  expect((await filesStatus(ENTRY, MANIFEST, store)).state).toBe("missing");
});
