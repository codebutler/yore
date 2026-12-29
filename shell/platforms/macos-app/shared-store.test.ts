import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bunSqliteFileHost } from "../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import type { IdentityRecord } from "../../../sdk/system/identity/internal/identity-storage.ts";
import { createNativeStorage } from "../../../scripts/native/storage.ts";
import type { StorageChange } from "../../../sdk/platform/storage-host.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import {
  onPowerSettingsChange,
  powerSettings,
  setPowerSettings,
} from "../../../sdk/system/power.ts";
import "../../../sdk/system/appearance/internal/accent-prefs.ts";
import { openSharedYoreStore, withSharedPreferences } from "./shared-store.ts";
import { bindIdentityPersistence } from "../../../sdk/system/identity/internal/identity-persistence.ts";
import { current, loadOrCreate, setPref } from "../../../sdk/system/identity/internal/keys.ts";

const roots: string[] = [];
async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), "yore-shared-store-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function open(root: string) {
  return openSharedYoreStore(root, bunSqliteFileHost);
}

function identity(fill: number): IdentityRecord {
  return {
    nostrPrivKey: new Uint8Array(32).fill(fill),
    nostrPubkey: fill.toString(16).padStart(2, "0").repeat(32),
    screenName: null,
  };
}

/** Resolves when `fired` turns true, or rejects after `ms`. */
async function within(ms: number, fired: () => boolean) {
  const until = Date.now() + ms;
  while (!fired()) {
    if (Date.now() > until) throw new Error(`not within ${String(ms)} ms`);
    await Bun.sleep(20);
  }
}

test("a preference one store writes is read by the other, whose watch hears it within 2 s", async () => {
  const root = await tempRoot();
  const a = open(root);
  const b = open(root);
  try {
    let aHeard = 0;
    let bHeard = 0;
    const stopA = a.watch(() => aHeard++);
    const stopB = b.watch(() => bHeard++);
    a.preferences.local.set("yore.accent", "green");
    expect(b.preferences.local.get("yore.accent")).toBe("green");
    await within(2000, () => bHeard > 0);
    // A's own write is not another app's change.
    await Bun.sleep(700);
    expect(aHeard).toBe(0);
    stopA();
    stopB();
  } finally {
    a.dispose();
    b.dispose();
  }
});

test("200 interleaved writes from two stores lose none", async () => {
  const root = await tempRoot();
  const a = open(root);
  const b = open(root);
  try {
    for (let n = 0; n < 200; n++) {
      (n % 2 ? b : a).preferences.local.set(`yore.test.${String(n)}`, String(n));
    }
    for (const store of [a, b]) {
      expect(store.preferences.local.entries("yore.test.").length).toBe(200);
    }
  } finally {
    a.dispose();
    b.dispose();
  }
});

test("the identity the first store creates is the one the second reads", async () => {
  const root = await tempRoot();
  const a = open(root);
  try {
    expect(await a.identity.getIdentity()).toBeNull();
    await a.identity.setIdentity(identity(1));
  } finally {
    a.dispose();
  }
  const b = open(root);
  try {
    expect((await b.identity.getIdentity())?.nostrPubkey).toBe(identity(1).nostrPubkey);
    // A second app that raced to create its own keypair keeps the first's.
    await b.identity.setIdentity(identity(2));
    expect((await b.identity.getIdentity())?.nostrPubkey).toBe(identity(1).nostrPubkey);
    // Updating the same keypair's fields is a normal write.
    await b.identity.setIdentity({ ...identity(1), screenName: "Ada" });
    expect((await b.identity.getIdentity())?.screenName).toBe("Ada");
  } finally {
    b.dispose();
  }
});

test("the stores live where the plan says, under the root", async () => {
  const root = join(await tempRoot(), "Yore");
  const store = open(root);
  try {
    store.preferences.local.set("yore.accent", "red");
    await store.identity.setIdentity(identity(3));
  } finally {
    store.dispose();
  }
  expect(await Bun.file(join(root, "settings.sqlite3")).exists()).toBe(true);
  expect(await Bun.file(join(root, "identity.sqlite3")).exists()).toBe(true);
});

test("two processes writing at once on an empty root lose nothing and create one identity", async () => {
  const root = join(await tempRoot(), "Yore");
  const writer = resolve(import.meta.dir, "fixtures/shared-store-writer.ts");
  const startAt = String(Date.now() + 1500);
  const children = ["a", "b"].map((id) =>
    Bun.spawn([process.execPath, writer, root, id, startAt], { stdout: "pipe", stderr: "pipe" }),
  );
  const results = await Promise.all(
    children.map(async (child) => {
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(err).toBe("");
      expect(code).toBe(0);
      return JSON.parse(out) as { id: string; pubkey: string; errors: unknown[]; written: number };
    }),
  );
  const diagnostics = JSON.stringify(results, null, 2);
  expect(
    results.map(({ id, errors, written }) => ({ id, errors, written })),
    diagnostics,
  ).toEqual(["a", "b"].map((id) => ({ id, errors: [], written: 200 })));
  const [first, second] = results;

  // Inspect the files before another store open can switch their journal mode.
  for (const name of ["settings.sqlite3", "identity.sqlite3"]) {
    const database = new Database(join(root, name), { readonly: true });
    try {
      expect(database.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    } finally {
      database.close();
    }
  }
  const store = open(root);
  try {
    const actual = new Map(store.preferences.local.entries("yore.race."));
    for (const { id } of results) {
      for (let n = 0; n < 200; n++) {
        const key = `yore.race.${id}.${String(n)}`;
        expect(actual.get(key), key).toBe(String(n));
      }
    }
    expect(actual.size).toBe(400);
    expect(first?.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(second?.pubkey).toBe(first?.pubkey);
    expect((await store.identity.getIdentity())?.nostrPubkey).toBe(first?.pubkey ?? "");
  } finally {
    store.dispose();
  }
}, 30_000);

test("system preferences go to the shared store; the app's own keys stay in its profile", async () => {
  const root = await tempRoot();
  const sharedA = open(root);
  const sharedB = open(root);
  await mkdir(join(root, "glyphs"));
  await mkdir(join(root, "text"));
  const appA = createNativeStorage(join(root, "glyphs"));
  const appB = createNativeStorage(join(root, "text"));
  const a = withSharedPreferences(appA, sharedA);
  const b = withSharedPreferences(appB, sharedB);
  try {
    const heard: StorageChange[] = [];
    const stop = b.onLocalChange((change) => heard.push(change));
    const own: StorageChange[] = [];
    const stopOwn = a.onLocalChange((change) => own.push(change));
    a.local.set("yore.accent", "purple");
    // The app that made the change hears it at once, as its own.
    expect(own[0]).toEqual({ key: "yore.accent", origin: "local" });
    stopOwn();
    a.local.set("yore.window-geoms", "{}");
    expect(b.local.get("yore.accent")).toBe("purple");
    expect(b.local.get("yore.window-geoms")).toBeNull();
    expect(appA.local.get("yore.accent")).toBeNull();
    expect(sharedA.preferences.local.get("yore.window-geoms")).toBeNull();
    expect(a.local.entries("yore.").map(([key]) => key)).toEqual([
      "yore.accent",
      "yore.window-geoms",
    ]);
    // The other app hears it as an outside change, re-reading every key.
    await within(2000, () => heard.length > 0);
    expect(heard[0]).toEqual({ key: null, origin: "external" });
    stop();
  } finally {
    a.dispose();
    b.dispose();
    appA.dispose();
    appB.dispose();
    sharedA.dispose();
    sharedB.dispose();
  }
});

test("what the Power panel sets is what the desktop, another program, goes by", async () => {
  const root = await tempRoot();
  const stores = [open(root), open(root)] as const;
  const folders = ["panel", "desktop"].map((name) => join(root, name));
  for (const folder of folders) await mkdir(folder);
  const apps = folders.map((folder) => createNativeStorage(folder));
  const [panel, desktop] = stores.map((shared, i) => {
    const app = apps[i];
    if (!app) throw new Error("no storage");
    return withSharedPreferences(app, shared);
  });
  if (!panel || !desktop) throw new Error("no storage");
  let release = bindStorageHost(desktop);
  try {
    let heard = 0;
    const stop = onPowerSettingsChange(() => heard++);
    release();
    release = bindStorageHost(panel);
    setPowerSettings({ screenOffSec: 60, batterySleepSec: 300 });
    release();
    release = bindStorageHost(desktop);
    expect(powerSettings()).toEqual({ screenOffSec: 60, batterySleepSec: 300 });
    await within(2000, () => heard > 0);
    stop();
  } finally {
    release();
    for (const each of [panel, desktop, ...apps, ...stores]) each.dispose();
  }
});

test("an identity field one app changes survives another app's field write, and reaches it", async () => {
  const root = await tempRoot();
  const a = open(root);
  const b = open(root);
  const release = bindIdentityPersistence(a.identity);
  try {
    const created = await loadOrCreate();
    // Another app (B) changes the screen name; this app (A) then stores a pref.
    const stored = await b.identity.getIdentity();
    if (!stored) throw new Error("no identity stored");
    await b.identity.setIdentity({ ...stored, screenName: "Bea" });
    await setPref("probe.theme", "dark");
    const after = await b.identity.getIdentity();
    expect(after?.screenName).toBe("Bea");
    expect(after?.prefs?.["probe.theme"]).toBe("dark");
    // A's loaded identity follows B's change.
    await within(2000, () => current()?.screenName === "Bea");
    expect(current()).toBe(created);
  } finally {
    release();
    a.dispose();
    b.dispose();
  }
});

test("a field update merges onto the stored record inside one write", async () => {
  const root = await tempRoot();
  const a = open(root);
  try {
    await a.identity.setIdentity({ ...identity(4), prefs: { kept: "yes" } });
    if (!a.identity.updateIdentity) throw new Error("the shared identity has no field update");
    const merged = await a.identity.updateIdentity({ screenName: "Ada", prefs: { added: true } });
    expect(merged?.screenName).toBe("Ada");
    expect(merged?.prefs).toEqual({ kept: "yes", added: true });
    expect((await a.identity.getIdentity())?.prefs).toEqual({ kept: "yes", added: true });
  } finally {
    a.dispose();
  }
});
