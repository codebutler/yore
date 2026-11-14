import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import {
  installFilesCore,
  filesStatus,
  removeFiles,
  readReceipt,
  RECEIPT_SCOPE,
  receiptKey,
  type FileStore,
  type FilesManifest,
  type FilesInstallDeps,
} from "./files-install.ts";
import { CancelError } from "./install.ts";
import type { PackageEntry } from "./registry.ts";
import { promiseFrom } from "../../../std/promise.ts";

const ENTRY: PackageEntry = {
  pkgId: "butler-test",
  title: "Butler Model — Test",
  kind: "files",
  bytes: 8,
  version: 2,
};

const MANIFEST: FilesManifest = {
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
};

// In-memory FileStore fake: Map<scope, Map<key, Blob>>.
interface FakeStore extends FileStore {
  scopes: Map<string, Map<string, Blob>>;
}

function fakeStore(seed: Record<string, Record<string, Blob>> = {}): FakeStore {
  const scopes: Map<string, Map<string, Blob>> = new Map();
  for (const [scope, entries] of Object.entries(seed)) {
    scopes.set(scope, new Map(Object.entries(entries)));
  }
  const scopeMap = (s: string) =>
    scopes.get(s) ??
    requireFixture(
      scopes.set(s, new Map()).get(s),
      "files-install.test.ts:62: expected scopes.set(s, new Map()).get(s)",
    );
  return {
    scopes,
    has(scope: string, key: string) {
      return fixturePromise(() => {
        return scopeMap(scope).has(key);
      });
    },
    put(scope: string, key: string, blob: Blob) {
      return fixturePromise(() => {
        scopeMap(scope).set(key, blob);
      });
    },
    read(scope: string, key: string) {
      return fixturePromise(() => {
        return scopeMap(scope).get(key) ?? null;
      });
    },
    delete(scope: string, key: string) {
      return fixturePromise(() => {
        return scopeMap(scope).delete(key);
      });
    },
  };
}

function fakeUi() {
  return {
    events: [] as [string, unknown?][],
    begin(o: { title: string; totalBytes: number; isUpdate?: boolean }) {
      return fixturePromise(() => {
        this.events.push(["begin", o.isUpdate]);
        return { signal: new AbortController().signal };
      });
    },
    progress(l: number) {
      this.events.push(["progress", l]);
    },
    beginInstalling() {
      this.events.push(["beginInstalling"]);
    },
    fail(m: string) {
      return fixturePromise(() => {
        this.events.push(["fail", m]);
      });
    },
    finish(o: { isUpdate?: boolean } = {}) {
      return promiseFrom(() => {
        this.events.push(["finish", o.isUpdate]);
      });
    },
  };
}

// fetch fake: serves each url with `bytes` matching the manifest row.
function fakeFetch(log: string[] = []) {
  return ((url: string) => {
    return fixturePromise(() => {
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
    });
  }) as unknown as typeof fetch;
}

// verify fake: accepts when the expected sha matches the manifest row's.
const verifyBySize = (blob: { size: number }, sha: string) =>
  fixturePromise(() => MANIFEST.files.some((f) => f.sha256 === sha && f.bytes === blob.size));

// No explicit FilesInstallDeps return annotation — tests read d.ui.events,
// a fakeUi()-only field not on the FilesInstallerUI interface, so this stays
// inferred (still assignable to FilesInstallDeps at every call site below).
function deps(store: FakeStore, over: Omit<Partial<FilesInstallDeps>, "ui"> = {}) {
  return {
    store,
    verify: verifyBySize,
    ui: fakeUi(),
    fetchImpl: fakeFetch(),
    ...over,
  };
}

test("fresh install: every file fetched, verified, stored; receipt written", async () => {
  const store = fakeStore();
  const fetched: string[] = [];
  const d = deps(store, { fetchImpl: fakeFetch(fetched) });
  await installFilesCore(ENTRY, MANIFEST, d);
  expect(fetched).toEqual(MANIFEST.files.map((f) => f.url));
  for (const f of MANIFEST.files) expect(await store.has(f.scope, f.key)).toBe(true);
  expect(await readReceipt(store, ENTRY.pkgId)).toEqual({ version: 2 });
  expect(d.ui.events[0]).toEqual(["begin", false]);
  expect(d.ui.events.some((e) => e[0] === "beginInstalling")).toBe(true);
  expect(d.ui.events.at(-1)).toEqual(["finish", false]);
});

test("interrupted install resumes: already-present keys are not re-fetched", async () => {
  const store = fakeStore({
    "webllm/model": { [MANIFEST.files[0].key]: new Blob([new Uint8Array(3)]) },
  });
  const fetched: string[] = [];
  await installFilesCore(ENTRY, MANIFEST, deps(store, { fetchImpl: fakeFetch(fetched) }));
  expect(fetched).toEqual([MANIFEST.files[1].url, MANIFEST.files[2].url]);
});

test("already current: no wizard, no fetch", async () => {
  const store = fakeStore();
  await installFilesCore(ENTRY, MANIFEST, deps(store)); // install once
  const fetched: string[] = [];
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
  const fetched: string[] = [];
  const d = deps(store, { fetchImpl: fakeFetch(fetched) });
  await installFilesCore(ENTRY, MANIFEST, d);
  expect(fetched).toEqual(MANIFEST.files.map((f) => f.url)); // no skip on update
  expect(d.ui.events[0]).toEqual(["begin", true]);
  expect(d.ui.events.at(-1)).toEqual(["finish", true]);
  expect(await readReceipt(store, ENTRY.pkgId)).toEqual({ version: 2 });
});

test("checksum mismatch fails the install and writes no receipt", async () => {
  const store = fakeStore();
  const d = deps(store, { verify: () => fixturePromise(() => false) });
  {
    expect(installFilesCore(ENTRY, MANIFEST, d)).rejects.toBeInstanceOf(CancelError);
    await Promise.resolve();
  }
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
