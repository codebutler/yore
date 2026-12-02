import { promiseFrom } from "../../../std/promise.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { afterAll, beforeAll, test, expect, spyOn } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";
import {
  downloadStream,
  CancelError,
  type ChooseComponentsOptions,
  type ComponentSpec,
  type DiscRecord,
  type DiscWriteRecord,
  type InstallDeps,
} from "./install.ts";
import type { PackageEntry } from "./registry.ts";
import { isUserReadOnly } from "../../files.ts";
import { bindVfsFolders } from "../../testing/internal/folders.ts";

// The disc folder is the packages service's data folder, which the bound
// filesystem names.
let releaseFiles: () => void = () => {};
beforeAll(() => {
  releaseFiles = bindVfsFolders();
});
afterAll(() => {
  releaseFiles();
});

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
  const fetchImpl = () => fixturePromise(() => fakeResponse(chunks, { total: 5 }));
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
  const fetchImpl = () => fixturePromise(() => fakeResponse([], { ok: false, status: 404 }));
  {
    const error = await downloadStream(fetchImpl, "x").then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) expect(error.message).toContain("HTTP 404");
  }
});

test("CancelError is an Error subclass", () => {
  expect(new CancelError("sample")).toBeInstanceOf(Error);
});

// installCore tests
import { installCore } from "./install.ts";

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
    chooseComponents(o: {
      appTitle: string;
      components: ComponentSpec[];
    }): Promise<string[] | null> {
      return fixturePromise(() => {
        this.events.push(["chooseComponents", o.components.map((c) => c.pkgId)]);
        return o.components.map((c) => c.pkgId);
      });
    },
    begin(o: { title: string; totalBytes: number; isUpdate?: boolean }) {
      return fixturePromise(() => {
        this.events.push(["begin", o.title]);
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
        return "cancel";
      });
    },
    finish() {
      return fixturePromise(() => {
        this.events.push(["finish"]);
      });
    },
  };
}

// Preserve the fake UI's event log in the test-only dependency return type;
// production installation code receives the same InstallDeps contract.
function baseDeps(
  over: Partial<InstallDeps> = {},
): InstallDeps & { ui: InstallDeps["ui"] & { events: unknown[][] } } {
  return {
    stat: () => fixturePromise(() => null),
    mkdirp: () => fixturePromise(() => {}),
    write: (path: string, rec: DiscWriteRecord): Promise<DiscRecord> =>
      fixturePromise(() => ({
        ...rec,
        id: "id1",
        path,
      })),
    mountIso: (_rec: DiscRecord, { base }: { base: string }) =>
      Promise.resolve(`${base}/${String(ENTRY.volumeName)}`),
    verify: () => fixturePromise(() => true),
    fetchImpl: () => fixturePromise(() => bytesResponse([1, 2, 3])),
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

test("an installed disc is stored under the packages data folder and stays user-deletable", async () => {
  const written: string[] = [];
  const deps = baseDeps({
    write: (path: string, rec: DiscWriteRecord) =>
      fixturePromise(() => {
        written.push(path);
        return { ...rec, id: "id1", path };
      }),
  });
  await installCore(ENTRY, deps);
  expect(written).toEqual(["/Home/Library/packages/Discs/sample.iso"]);
  expect(isUserReadOnly(written[0] ?? "")).toBe(false);
});

test("already installed, same version: mounts without fetching", async () => {
  let fetched = false;
  const deps = baseDeps({
    stat: () =>
      fixturePromise(() => ({
        id: "id1",
        path: "/Home/Library/packages/Discs/sample.iso",
        pkgVersion: 2,
      })),
    fetchImpl: () => {
      return fixturePromise(() => {
        fetched = true;
        return bytesResponse([1, 2, 3]);
      });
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
    verify: () => fixturePromise(() => false),
    write: (p: string, r: DiscWriteRecord) => {
      return fixturePromise(() => {
        wrote = true;
        return { ...r, id: "x", path: p };
      });
    },
  });
  {
    const error = await installCore(ENTRY, deps).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(CancelError);
  }
  expect(wrote).toBe(false);
});

test("an update keeps its old mount until verified bytes commit to the VFS", async () => {
  const events: string[] = [];
  const old = { id: "old", path: "/old.iso", pkgVersion: 1 };
  const deps = baseDeps({
    stat: () => Promise.resolve(old),
    stageDisc: (_download, _signal, progress, publish) => {
      progress(3);
      return publish(new Blob(["iso"]));
    },
    write: () => {
      events.push("write rejected");
      return Promise.reject(new Error("quota"));
    },
    unmountExisting: () => events.push("eject"),
    mountIso: () => {
      events.push("mount");
      return Promise.resolve("/Discs/Test");
    },
  });
  const failure = await installCore(ENTRY, deps).catch((reason: unknown) => reason);
  expect(failure).toBeInstanceOf(CancelError);
  expect(events).toEqual(["write rejected"]);
  deps.write = () => {
    events.push("committed");
    return Promise.resolve(old);
  };
  await installCore(ENTRY, deps);
  expect(events).toEqual(["write rejected", "committed", "eject", "mount"]);
});

test("Cancel can stop a verified download until publication starts", async () => {
  const controller = new AbortController();
  const deps = baseDeps({
    mkdirp: () =>
      fixturePromise(() => {
        controller.abort();
      }),
  });
  deps.ui.begin = () => Promise.resolve({ signal: controller.signal });
  const write = spyOn(deps, "write");
  const result = await installCore(ENTRY, deps).catch((reason: unknown) => reason);
  expect(result).toBeInstanceOf(CancelError);
  expect(write).not.toHaveBeenCalled();
});

test("a declined adoption copies the same verified Blob; a rejected adoption never copies", async () => {
  const blob = new Blob(["iso"]);
  const stage = { handle: {} as FileSystemFileHandle, attempt: "attempt-1" };
  const deps = baseDeps({
    stageDisc: (_download, _signal, _progress, publish) => publish(blob, stage),
    adoptDisc: (_path, options) => {
      expect(options).toMatchObject({
        ...stage,
        bytes: 3,
        replaces: null,
        record: { sha256: "good", pkgVersion: 2 },
      });
      expect(options.record).not.toHaveProperty("blob");
      return Promise.resolve(null);
    },
  });
  const write = spyOn(deps, "write");
  await installCore(ENTRY, deps);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0]?.[1].blob).toBe(blob);
  deps.adoptDisc = () => Promise.reject(new Error("adoption failed"));
  expect(await installCore(ENTRY, deps).catch((error: unknown) => error)).toBeInstanceOf(
    CancelError,
  );
  expect(write).toHaveBeenCalledTimes(1);
});

test("a legacy receipt without a digest updates through the verified Blob write", async () => {
  const deps = baseDeps({
    stat: () => Promise.resolve({ id: "legacy", path: "/disc", pkgVersion: 1 }),
    stageDisc: (_download, _signal, _progress, publish) =>
      publish(new Blob(["iso"]), { handle: {} as FileSystemFileHandle, attempt: "update" }),
    adoptDisc: () => Promise.reject(new Error("missing prior digest")),
  });
  const write = spyOn(deps, "write");
  await installCore(ENTRY, deps);
  expect(write).toHaveBeenCalledTimes(1);
});

test("a lost adoption acknowledgement remounts the verified receipt and retry skips the download", async () => {
  let committed: DiscRecord | null = null;
  let downloads = 0;
  const deps = baseDeps({
    stat: () => Promise.resolve(committed),
    stageDisc: (_download, _signal, _progress, publish) => {
      downloads++;
      return publish(new Blob(["iso"]), {
        handle: {} as FileSystemFileHandle,
        attempt: "attempt-1",
      });
    },
    adoptDisc: (path, { attempt, record }) => {
      committed = { ...record, path, id: "stored", adoptAttempt: attempt };
      return Promise.reject(new Error("reply lost after commit"));
    },
  });
  const write = spyOn(deps, "write");
  await installCore(ENTRY, deps);
  await installCore(ENTRY, deps);
  expect(downloads).toBe(1);
  expect(write).not.toHaveBeenCalled();
});

test("a queued update preserves a newer version even when the digest stayed the same", async () => {
  let version = 1;
  const deps = baseDeps({
    stat: () =>
      Promise.resolve({ id: "disc", path: "/disc", pkgVersion: version, size: 3, sha256: "good" }),
    stageDisc: (_download, _signal, _progress, _publish, installed) => {
      version = 3;
      return installed();
    },
  });
  const write = spyOn(deps, "write");
  expect(await installCore(ENTRY, deps).catch((error: unknown) => error)).toBeInstanceOf(
    CancelError,
  );
  expect(write).not.toHaveBeenCalled();
  expect(deps.ui.events).toContainEqual([
    "fail",
    "The installed disc changed. Reopen Setup to update it.",
  ]);
});

test("closing Setup after publication begins lets the committed disc mount", async () => {
  const controller = new AbortController();
  const deps = baseDeps();
  deps.ui.begin = () =>
    Promise.resolve({
      signal: controller.signal,
      beginPublishing() {
        controller.abort();
      },
    });
  expect(await installCore(ENTRY, deps)).toBe("/Discs/Sample Disc");
  expect(controller.signal.aborted).toBe(true);
});

test("stale version: goes straight to update (no confirm screen), unmount + fetch + write + mount", async () => {
  let unmountCalledWith: string | null = null;
  let fetched = false;
  let wrote = false;
  const deps = baseDeps({
    stat: () =>
      fixturePromise(() => ({
        id: "id1",
        path: "/Home/Library/packages/Discs/sample.iso",
        pkgVersion: 1,
      })),
    fetchImpl: () => {
      return fixturePromise(() => {
        fetched = true;
        return bytesResponse([1, 2, 3]);
      });
    },
    write: (p: string, r: DiscWriteRecord) => {
      return fixturePromise(() => {
        wrote = true;
        return { ...r, id: "id1", path: p };
      });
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
  ui.chooseComponents = function () {
    return promiseFrom(() => {
      this.events.push(["chooseComponents"]);
      return null; // user hit Cancel
    });
  };
  const deps = baseDeps({
    ui,
    fetchImpl: () => {
      return fixturePromise(() => {
        fetched = true;
        return bytesResponse([1, 2, 3]);
      });
    },
  });
  {
    const error = await installCore(ENTRY, deps).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(CancelError);
  }
  expect(fetched).toBe(false);
  expect(ui.events.map((e) => e[0])).toEqual(["chooseComponents"]);
});

// ── Multi-package component flow ─────────────────────────────────────────
import { planComponents, installAppCore } from "./install.ts";

const CORE = { ...ENTRY, pkgId: "core", isoName: "core.iso", title: "Core", version: 1 };
const EXTRA = { ...ENTRY, pkgId: "extra", isoName: "extra.iso", title: "Extra", version: 1 };

test("planComponents classifies missing / current / stale", async () => {
  const installed: Record<string, DiscRecord> = {
    "/Home/Library/packages/Discs/core.iso": {
      id: "c",
      path: "/Home/Library/packages/Discs/core.iso",
      pkgVersion: 1,
    },
    "/Home/Library/packages/Discs/extra.iso": {
      id: "e",
      path: "/Home/Library/packages/Discs/extra.iso",
      pkgVersion: 0,
    }, // older → stale
  };
  const plans = await planComponents(
    [CORE, EXTRA, { ...ENTRY, pkgId: "more", isoName: "more.iso" }],
    [{ optional: false }, { optional: true }, { optional: true }],
    (p) => fixturePromise(() => installed[p] ?? null),
  );
  expect(plans.map((p) => p.state)).toEqual(["current", "stale", "missing"]);
  expect(plans.map((p) => p.optional)).toEqual([false, true, true]);
});

// selected is null to simulate the user hitting Cancel on the Choose
// Components page (see the last test in this section).
function fakeAppUi(selected: string[] | null) {
  return {
    events: [] as unknown[][],
    chooseComponents(o: {
      appTitle: string;
      components: ComponentSpec[];
    }): Promise<string[] | null> {
      return fixturePromise(() => {
        this.events.push(["chooseComponents", o.components.map((c) => c.pkgId)]);
        return selected;
      });
    },
    begin(o: { title: string; totalBytes: number; isUpdate?: boolean }) {
      return fixturePromise(() => {
        this.events.push(["begin", o.title, o.isUpdate]);
        return { signal: new AbortController().signal };
      });
    },
    progress() {},
    fail() {
      return fixturePromise(() => {
        return "cancel";
      });
    },
    finish() {
      return fixturePromise(() => {
        this.events.push(["finish"]);
      });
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
    () => fixturePromise(() => null),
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
    () => fixturePromise(() => null),
  );
  const out = await installAppCore({ appTitle: "App", appId: "app", components }, baseDeps({ ui }));
  expect(Object.keys(out)).toEqual(["core"]);
  expect(ui.events.filter((e) => e[0] === "begin").length).toBe(1);
});

test("installAppCore: all-current selection mounts without fetching, no finish", async () => {
  let fetched = false;
  const ui = fakeAppUi(["core"]);
  const components = await planComponents([CORE], [{ optional: false }], () =>
    fixturePromise(() => ({
      id: "c",
      path: "/Home/Library/packages/Discs/core.iso",
      pkgVersion: 1,
    })),
  );
  const deps = baseDeps({
    ui,
    fetchImpl: () => {
      return fixturePromise(() => {
        fetched = true;
        return bytesResponse([1, 2, 3]);
      });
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
  const components = await planComponents([EXTRA], [{ optional: true }], () =>
    fixturePromise(() => ({
      id: "e",
      path: "/Home/Library/packages/Discs/extra.iso",
      pkgVersion: 0,
    })),
  );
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
  const components = await planComponents([CORE], [{ optional: false }], () =>
    fixturePromise(() => null),
  );
  {
    const error = await installAppCore(
      { appTitle: "App", appId: "app", components },
      baseDeps({ ui }),
    ).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(CancelError);
  }
});

test("installAppCore: the tree lists the app first, with groups, labels and the asked-for disc checked", async () => {
  let shown: ChooseComponentsOptions | null = null;
  const ui = fakeAppUi(["extra"]);
  ui.chooseComponents = function (o: ChooseComponentsOptions) {
    shown = o;
    return fixturePromise(() => ["extra"]);
  };
  const components = await planComponents(
    [CORE, EXTRA],
    [
      { optional: true, group: "Maps", label: "1999", description: "Every street." },
      { optional: true, group: "Extras" },
    ],
    () => fixturePromise(() => null),
  );
  await installAppCore(
    { appTitle: "App", appId: "app", appIcon: "px-earth", preselect: "extra", components },
    baseDeps({ ui }),
  );
  const opts = shown as unknown as ChooseComponentsOptions;
  expect(opts).toMatchObject({ appTitle: "App", appIcon: "px-earth", includeApp: true });
  expect(opts.components).toEqual([
    {
      pkgId: "core",
      title: "Core",
      optional: true,
      state: "missing",
      totalBytes: ENTRY.bytes,
      label: "1999",
      group: "Maps",
      description: "Every street.",
    },
    {
      pkgId: "extra",
      title: "Extra",
      optional: true,
      state: "missing",
      totalBytes: ENTRY.bytes,
      group: "Extras",
      selected: true,
    },
  ]);
});

test("installAppCore: a disc with nothing published is greyed and never installed", async () => {
  let shown: ComponentSpec[] = [];
  const ui = fakeAppUi(null);
  // A careless page answers every row; the unpublished one is still skipped.
  ui.chooseComponents = function (o: ChooseComponentsOptions) {
    shown = o.components;
    return fixturePromise(() => o.components.map((c) => c.pkgId));
  };
  const components = await planComponents(
    [CORE, { ...EXTRA, unpublished: true } as typeof EXTRA],
    [{ optional: true }, { optional: true }],
    () => fixturePromise(() => null),
  );
  const out = await installAppCore({ appTitle: "App", appId: "app", components }, baseDeps({ ui }));
  expect(shown.map((c) => c.unavailable)).toEqual([undefined, "Not published yet"]);
  expect(Object.keys(out)).toEqual(["core"]);
});

test("installAppCore: a tree opened for one disc mounts only that installed disc", async () => {
  const mounted: string[] = [];
  const ui = fakeAppUi(["core", "extra"]);
  const components = await planComponents(
    [CORE, EXTRA],
    [{ optional: true }, { optional: true }],
    (p) => fixturePromise(() => ({ id: p, path: p, pkgVersion: 1 })),
  );
  const deps = baseDeps({ ui });
  const out = await installAppCore(
    { appTitle: "App", appId: "app", preselect: "extra", components },
    {
      ...deps,
      mountIso: (rec) =>
        fixturePromise(() => {
          mounted.push(rec.id);
          return "/Discs/x";
        }),
    },
  );
  expect(mounted).toEqual(["/Home/Library/packages/Discs/extra.iso"]);
  expect(Object.keys(out)).toEqual(["extra"]);
});

// Generic pre-install hook (#401): a registry row's preflight can veto the
// install before the wizard shows or anything is fetched.
test("installCore: a throwing preflight blocks the install before wizard/fetch", async () => {
  let fetched = false;
  const deps = baseDeps({
    fetchImpl: () => {
      return fixturePromise(() => {
        fetched = true;
        return bytesResponse([1, 2, 3]);
      });
    },
  });
  const boom = new Error("engine too old");
  {
    const error = await installCore(
      { ...ENTRY, preflight: async () => Promise.reject(boom) },
      deps,
    ).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBe(boom);
  }
  expect(fetched).toBe(false);
  expect(deps.ui.events).toEqual([]);
});

test("installCore: a passing preflight installs normally", async () => {
  let ran = false;
  const deps = baseDeps();
  const path = await installCore(
    {
      ...ENTRY,
      preflight: () => {
        return fixturePromise(() => {
          ran = true;
        });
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
    fetchImpl: () => {
      return fixturePromise(() => {
        fetched = true;
        return bytesResponse([1, 2, 3]);
      });
    },
  });
  const boom = new Error("blocked");
  const mk = (pkgId: string, preflight: () => Promise<never>) => ({
    entry: { ...ENTRY, pkgId, preflight },
    optional: false,
    state: "missing" as const,
    existing: null,
  });
  {
    const error = await installAppCore(
      {
        appTitle: "App",
        appId: "app",
        components: [mk("a"), mk("b", async () => Promise.reject(boom))],
      },
      deps,
    ).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBe(boom);
  }
  expect(fetched).toBe(false);
});

test("installDebug traces each phase only while its flag is set", async () => {
  const store = new Map<string, string>();
  const local: KeyValueStorage = {
    get: (key) => store.get(key) ?? null,
    set: (key, value) => {
      store.set(key, value);
    },
    delete: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    entries: () => [...store],
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  const lines: string[] = [];
  const debug = spyOn(console, "debug").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  try {
    await installCore(ENTRY, baseDeps());
    await settle();
    expect(lines).toEqual([]);

    store.set("yore.packages.installDebug", "1");
    await installCore(ENTRY, baseDeps());
    await settle();
    expect(lines.every((l) => l.startsWith("[packages-install] sample +"))).toBe(true);
    const phases = lines.map((l) => l.replace(/^\[packages-install\] sample \+\d+ms /, ""));
    expect(phases.map((p) => p.split(" ")[0])).toEqual([
      "install",
      "downloaded",
      "verified",
      "stored",
      "mounted",
    ]);

    lines.length = 0;
    await installCore(ENTRY, baseDeps({ verify: () => fixturePromise(() => false) })).catch(
      () => undefined,
    );
    await settle();
    expect(lines.at(-1)).toContain("failed: Error: Checksum mismatch");
  } finally {
    debug.mockRestore();
    release();
  }
});
