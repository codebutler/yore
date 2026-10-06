import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindStorageHost, type KeyValueStorage } from "../storage-host.ts";
import { bindTestStorage } from "../storage-test-fixture.ts";
import { readPersistentValue, writePersistentValue } from "./persistent-storage.ts";

test("GUI values use the selected host's local store and retain existing keys", () => {
  const values = new Map([["yore-splitter.mail", "240"]]);
  const release = bindTestStorage(values);
  try {
    expect(readPersistentValue("yore-splitter.mail")).toBe("240");
    expect(writePersistentValue("yore-table.filer", '{"sorting":[]}')).toBe(true);
    expect(values.get("yore-table.filer")).toBe('{"sorting":[]}');
  } finally {
    release();
  }
  expect(readPersistentValue("yore-splitter.mail")).toBeNull();
  expect(writePersistentValue("yore-table.filer", "gone")).toBe(false);
});

test("a released owner cannot replace a fresh lifetime", () => {
  const firstValues = new Map<string, string>();
  const first = bindTestStorage(firstValues);
  expect(writePersistentValue("yore-color-picker.recents", "#112233")).toBe(true);
  first();
  const secondValues = new Map<string, string>();
  const second = bindTestStorage(secondValues);
  try {
    first();
    expect(readPersistentValue("yore-color-picker.recents")).toBeNull();
    expect(writePersistentValue("yore-color-picker.recents", "#445566")).toBe(true);
    expect(firstValues.get("yore-color-picker.recents")).toBe("#112233");
    expect(secondValues.get("yore-color-picker.recents")).toBe("#445566");
  } finally {
    second();
  }
});

test("storage failures preserve null and false results without changing ownership", () => {
  const failure = new Error("storage denied");
  const local = {
    getItem: () => {
      throw failure;
    },
    setItem: () => {
      throw failure;
    },
  } as unknown as KeyValueStorage;
  const release = bindStorageHost({
    local,
    session: local,
    onLocalChange: () => () => {},
    resetDatabases: async () => {},
  });
  try {
    expect(readPersistentValue("theme")).toBeNull();
    expect(writePersistentValue("theme", "dark")).toBe(false);
  } finally {
    release();
  }
});

test("toolkit imports cannot replace a bound GUI storage owner", () => {
  const script = String.raw`
    const { bindTestStorage } = await import("./sdk/platform/storage-test-fixture.ts");
    const { readPersistentValue, writePersistentValue } = await import("./sdk/platform/renderer/persistent-storage.ts");
    const values = new Map([["yore-splitter.probe", "237"]]);
    const release = bindTestStorage(values);
    try {
      await import("./sdk/system/windows/toolkit-app.ts");
      if (readPersistentValue("yore-splitter.probe") !== "237") throw new Error("owner replaced");
      if (!writePersistentValue("yore-splitter.probe", "238")) throw new Error("write failed");
      if (values.get("yore-splitter.probe") !== "238") throw new Error("wrong owner");
    } finally { release(); }
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: new URL("../../../", import.meta.url).pathname,
    encoding: "utf8",
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

test("GUI values survive native SQLite closure and a fresh Bun process", () => {
  const profile = mkdtempSync(join(tmpdir(), "yore-gui-storage-"));
  const cwd = new URL("../../../", import.meta.url).pathname;
  const script = String.raw`
    const { createNativeStorage } = await import("./scripts/native/desktop.ts");
    const { bindStorageHost } = await import("./sdk/platform/storage-host.ts");
    const { readPersistentValue, writePersistentValue } = await import("./sdk/platform/renderer/persistent-storage.ts");
    if (process.env.PHASE === "read") await import("./sdk/system/windows/toolkit-app.ts");
    const owner = createNativeStorage(process.env.PROFILE);
    const release = bindStorageHost(owner);
    try {
      if (process.env.PHASE === "write") {
        await import("./sdk/system/windows/toolkit-app.ts");
        if (!writePersistentValue("yore-splitter.mail", "281")) throw new Error("write failed");
        if (!writePersistentValue("yore-dock.burst", "saved-layout")) throw new Error("write failed");
      } else {
        if (readPersistentValue("yore-splitter.mail") !== "281") throw new Error("split lost");
        if (readPersistentValue("yore-dock.burst") !== "saved-layout") throw new Error("dock lost");
      }
    } finally { release(); owner.dispose(); }
    if (readPersistentValue("yore-splitter.mail") !== null) throw new Error("stale owner");
    if (writePersistentValue("yore-splitter.mail", "lost")) throw new Error("stale write");
  `;
  try {
    for (const phase of ["write", "read"]) {
      const result = spawnSync(process.execPath, ["-e", script], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PROFILE: profile, PHASE: phase },
      });
      expect(result.error).toBeUndefined();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
