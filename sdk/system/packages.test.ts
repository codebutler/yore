import { test, expect } from "bun:test";
import {
  downloadStream,
  CancelError,
  type ComponentSpec,
  type DiscRecord,
  type DiscWriteRecord,
  type InstallDeps,
} from "./packages.ts";
import type { PackageEntry } from "./packages/internal/registry.ts";

/** @param {Uint8Array[]} chunks @param {{ ok?: boolean, status?: number, total?: number }} [opts] */
function fakeResponse(
  chunks: Uint8Array[],
  { ok = true, status = 200, total }: { ok?: boolean; status?: number; total?: number } = {},
): Response {
  const stream = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  const headers = new Map<string, string>();
  if (total != null) headers.set("content-length", String(total));
  // A fake Response — downloadStream only reads ok/status/body/headers.get().
  return {
    ok,
    status,
    body: stream,
    headers: { get: (k: string) => headers.get(k) ?? null },
  } as unknown as Response;
}

test("downloadStream concatenates chunks into a Blob and reports progress", async () => {
  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const progress: number[][] = [];
  const fetchImpl = async () => fakeResponse(chunks, { total: 5 });
  const out = await downloadStream(fetchImpl, "x", { onProgress: (l, t) => progress.push([l, t]) });
  // Returns a Blob (disk-backed, no >2GB single-ArrayBuffer cap), not a Uint8Array.
  expect(out).toBeInstanceOf(Blob);
  expect(out.size).toBe(5);
  expect([...new Uint8Array(await out.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
  expect(progress).toEqual([
    [3, 5],
    [5, 5],
  ]);
});

test("downloadStream throws on a non-ok response", async () => {
  const fetchImpl = async () => fakeResponse([], { ok: false, status: 404 });
  await expect(downloadStream(fetchImpl, "x")).rejects.toThrow("HTTP 404");
});

test("CancelError is an Error subclass", () => {
  expect(new CancelError("sample")).toBeInstanceOf(Error);
});

// installCore tests
import { installCore } from "./packages.ts";

const ENTRY: PackageEntry = {
  pkgId: "sample",
  title: "Sample Disc",
  isoName: "sample.iso",
  url: "/fixture.iso",
  bytes: 3,
  sha256: "good",
  version: 2,
  volumeName: "Sample Disc",
};

function bytesResponse(arr: number[]): Response {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(arr));
      c.close();
    },
  });
  return {
    ok: true,
    status: 200,
    body: stream,
    headers: { get: () => String(arr.length) },
  } as unknown as Response;
}

function fakeUi() {
  return {
    events: [] as unknown[][],
    // installCore now always shows a single-row Choose Components page; the
    // lone component is required, so simulate Next with it checked.
    async chooseComponents(o: {
      appTitle: string;
      components: ComponentSpec[];
    }): Promise<string[] | null> {
      this.events.push(["chooseComponents", o.components.map((c) => c.pkgId)]);
      return o.components.map((c) => c.pkgId);
    },
    async begin(o: { title: string; totalBytes: number; isUpdate?: boolean }) {
      this.events.push(["begin", o.title]);
      return { signal: new AbortController().signal };
    },
    progress(l: number) {
      this.events.push(["progress", l]);
    },
    beginInstalling() {
      this.events.push(["beginInstalling"]);
    },
    async fail(m: string) {
      this.events.push(["fail", m]);
      return "cancel";
    },
    async finish() {
      this.events.push(["finish"]);
    },
  };
}

// No explicit InstallDeps return annotation — tests read deps.ui.events, a
// fakeUi()-only field not on the InstallerUI interface, so this stays
// inferred (still assignable to InstallDeps at every installCore/
// installAppCore call site below).
function baseDeps(over: Partial<InstallDeps> = {}) {
  return {
    stat: async () => null,
    mkdirp: async () => {},
    write: async (path: string, rec: DiscWriteRecord): Promise<DiscRecord> => ({
      ...rec,
      id: "id1",
      path,
    }),
    mountIso: async (rec: DiscRecord, { base }: { base: string }) => `${base}/${ENTRY.volumeName}`,
    verify: async () => true,
    fetchImpl: async () => bytesResponse([1, 2, 3]),
    ui: fakeUi(),
    ...over,
  };
}

test("fresh install: fetch → verify → write → mount", async () => {
  const deps = baseDeps();
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(deps.ui.events.map((e) => e[0])).toEqual([
    "chooseComponents",
    "begin",
    "progress",
    "beginInstalling",
    "finish",
  ]);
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

test("checksum mismatch then cancel: rejects with CancelError, nothing written", async () => {
  let wrote = false;
  const deps = baseDeps({
    verify: async () => false,
    write: async (p: string, r: DiscWriteRecord) => {
      wrote = true;
      return { ...r, id: "x", path: p };
    },
  });
  await expect(installCore(ENTRY, deps)).rejects.toBeInstanceOf(CancelError);
  expect(wrote).toBe(false);
});

test("stale version: goes straight to update (no confirm screen), unmount + fetch + write + mount", async () => {
  let unmountCalledWith: string | null = null;
  let fetched = false;
  let wrote = false;
  const deps = baseDeps({
    stat: async () => ({ id: "id1", path: "/Home/Library/Discs/sample.iso", pkgVersion: 1 }),
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
    write: async (p: string, r: DiscWriteRecord) => {
      wrote = true;
      return { ...r, id: "id1", path: p };
    },
    unmountExisting: (id: string) => {
      unmountCalledWith = id;
      return true;
    },
  });
  const path = await installCore(ENTRY, deps);
  expect(path).toBe("/Discs/Sample Disc");
  expect(unmountCalledWith).toBe("id1");
  expect(fetched).toBe(true);
  expect(wrote).toBe(true);
  // No confirmUpdate step — Choose Components → progress → install → finish.
  expect(deps.ui.events.map((e) => e[0])).toEqual([
    "chooseComponents",
    "begin",
    "progress",
    "beginInstalling",
    "finish",
  ]);
});

test("cancel on the Choose Components page rejects with CancelError, nothing fetched", async () => {
  let fetched = false;
  const ui = fakeUi();
  ui.chooseComponents = async function () {
    this.events.push(["chooseComponents"]);
    return null; // user hit Cancel
  };
  const deps = baseDeps({
    ui,
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
  });
  await expect(installCore(ENTRY, deps)).rejects.toBeInstanceOf(CancelError);
  expect(fetched).toBe(false);
  expect(ui.events.map((e) => e[0])).toEqual(["chooseComponents"]);
});

// ── Multi-package component flow ─────────────────────────────────────────
import { planComponents, installAppCore } from "./packages.ts";

const CORE = { ...ENTRY, pkgId: "core", isoName: "core.iso", title: "Core", version: 1 };
const EXTRA = { ...ENTRY, pkgId: "extra", isoName: "extra.iso", title: "Extra", version: 1 };

test("planComponents classifies missing / current / stale", async () => {
  const installed: Record<string, DiscRecord> = {
    "/Home/Library/Discs/core.iso": {
      id: "c",
      path: "/Home/Library/Discs/core.iso",
      pkgVersion: 1,
    },
    "/Home/Library/Discs/extra.iso": {
      id: "e",
      path: "/Home/Library/Discs/extra.iso",
      pkgVersion: 0,
    }, // older → stale
  };
  const plans = await planComponents(
    [CORE, EXTRA, { ...ENTRY, pkgId: "more", isoName: "more.iso" }],
    [{ optional: false }, { optional: true }, { optional: true }],
    async (p) => installed[p] ?? null,
  );
  expect(plans.map((p) => p.state)).toEqual(["current", "stale", "missing"]);
  expect(plans.map((p) => p.optional)).toEqual([false, true, true]);
});

// selected is null to simulate the user hitting Cancel on the Choose
// Components page (see the last test in this section).
function fakeAppUi(selected: string[] | null) {
  return {
    events: [] as unknown[][],
    async chooseComponents(o: {
      appTitle: string;
      components: ComponentSpec[];
    }): Promise<string[] | null> {
      this.events.push(["chooseComponents", o.components.map((c) => c.pkgId)]);
      return selected;
    },
    async begin(o: { title: string; totalBytes: number; isUpdate?: boolean }) {
      this.events.push(["begin", o.title, o.isUpdate]);
      return { signal: new AbortController().signal };
    },
    progress() {},
    async fail() {
      return "cancel";
    },
    async finish() {
      this.events.push(["finish"]);
    },
    close() {
      this.events.push(["close"]);
    },
  };
}

test("installAppCore: installs picked missing components, single finish", async () => {
  const ui = fakeAppUi(["core", "extra"]);
  const components = await planComponents(
    [CORE, EXTRA],
    [{ optional: false }, { optional: true }],
    async () => null,
  );
  const deps = baseDeps({ ui });
  const out = await installAppCore({ appTitle: "App", appId: "app", components }, deps);
  expect(Object.keys(out).sort()).toEqual(["core", "extra"]);
  // begin runs per installed component; finish runs exactly once.
  expect(ui.events.filter((e) => e[0] === "begin").length).toBe(2);
  expect(ui.events.filter((e) => e[0] === "finish").length).toBe(1);
});

test("installAppCore: deselected optional component is skipped", async () => {
  const ui = fakeAppUi(["core"]); // user unchecks 'extra'
  const components = await planComponents(
    [CORE, EXTRA],
    [{ optional: false }, { optional: true }],
    async () => null,
  );
  const out = await installAppCore({ appTitle: "App", appId: "app", components }, baseDeps({ ui }));
  expect(Object.keys(out)).toEqual(["core"]);
  expect(ui.events.filter((e) => e[0] === "begin").length).toBe(1);
});

test("installAppCore: all-current selection mounts without fetching, no finish", async () => {
  let fetched = false;
  const ui = fakeAppUi(["core"]);
  const components = await planComponents([CORE], [{ optional: false }], async () => ({
    id: "c",
    path: "/Home/Library/Discs/core.iso",
    pkgVersion: 1,
  }));
  const deps = baseDeps({
    ui,
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
  });
  const out = await installAppCore({ appTitle: "App", appId: "app", components }, deps);
  expect(out).toEqual({ core: "/Discs/Sample Disc" });
  expect(fetched).toBe(false);
  expect(ui.events.some((e) => e[0] === "close")).toBe(true);
  expect(ui.events.some((e) => e[0] === "finish")).toBe(false);
});

test("installAppCore: stale picked component updates (begin isUpdate, unmount called)", async () => {
  let unmounted: string | null = null;
  const ui = fakeAppUi(["extra"]);
  const components = await planComponents([EXTRA], [{ optional: true }], async () => ({
    id: "e",
    path: "/Home/Library/Discs/extra.iso",
    pkgVersion: 0,
  }));
  const deps = baseDeps({
    ui,
    unmountExisting: (id: string) => {
      unmounted = id;
      return true;
    },
  });
  await installAppCore({ appTitle: "App", appId: "app", components }, deps);
  expect(unmounted).toBe("e");
  expect(ui.events.find((e) => e[0] === "begin")?.[2]).toBe(true); // isUpdate
});

test("installAppCore: cancel on the components page rejects with CancelError", async () => {
  const ui = fakeAppUi(null);
  const components = await planComponents([CORE], [{ optional: false }], async () => null);
  await expect(
    installAppCore({ appTitle: "App", appId: "app", components }, baseDeps({ ui })),
  ).rejects.toBeInstanceOf(CancelError);
});

// Generic pre-install hook (#401): a registry row's preflight can veto the
// install before the wizard shows or anything is fetched.
test("installCore: a throwing preflight blocks the install before wizard/fetch", async () => {
  let fetched = false;
  const deps = baseDeps({
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
  });
  const boom = new Error("engine too old");
  await expect(
    installCore({ ...ENTRY, preflight: async () => Promise.reject(boom) }, deps),
  ).rejects.toBe(boom);
  expect(fetched).toBe(false);
  expect(deps.ui.events).toEqual([]);
});

test("installCore: a passing preflight installs normally", async () => {
  let ran = false;
  const deps = baseDeps();
  const path = await installCore(
    {
      ...ENTRY,
      preflight: async () => {
        ran = true;
      },
    },
    deps,
  );
  expect(path).toBe("/Discs/Sample Disc");
  expect(ran).toBe(true);
});

test("installAppCore: a picked component's throwing preflight vetoes before ANY download", async () => {
  let fetched = false;
  const deps = baseDeps({
    fetchImpl: async () => {
      fetched = true;
      return bytesResponse([1, 2, 3]);
    },
  });
  const boom = new Error("blocked");
  const mk = (pkgId: string, preflight: () => Promise<never>) => ({
    entry: { ...ENTRY, pkgId, preflight },
    optional: false,
    state: "missing" as const,
    existing: null,
  });
  await expect(
    installAppCore(
      {
        appTitle: "App",
        appId: "app",
        components: [mk("a"), mk("b", async () => Promise.reject(boom))],
      },
      deps,
    ),
  ).rejects.toBe(boom);
  expect(fetched).toBe(false);
});
