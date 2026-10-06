import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_TABLE as APPS } from "../../../../shell/app-table.ts";
import { createAppRuntime } from "./app-runtime.ts";
import {
  parseManifest,
  parseRegistry,
  resolveTrackedPath,
} from "../../../../scripts/renderer/native-desktop-inventory-core.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

test("the shipped catalog contains only lazy manifest entries", () => {
  const catalog = parseRegistry(readFileSync(`${root}/shell/app-table.ts`, "utf8"));
  const paths = new Set<string>(
    spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
    })
      .stdout.trim()
      .split("\n"),
  );
  expect(catalog.apps.map((app) => app.id)).toEqual(Object.keys(APPS));
  for (const row of catalog.apps) {
    const manifestPath = resolveTrackedPath("shell/app-table.ts", row.specifier, paths)!;
    const parsed = parseManifest(
      readFileSync(`${root}/${manifestPath}`, "utf8"),
      manifestPath,
      row.imported,
      paths,
    );
    expect(parsed.entry).toBeTruthy();
    expect(typeof APPS[row.id].module).toBe("function");
  }
});

test("catalog import does not install ambient environment, storage, listeners, or timers", () => {
  const probe = String.raw`
    const originalAdd = EventTarget.prototype.addEventListener;
    const originalTimeout = globalThis.setTimeout;
    const originalInterval = globalThis.setInterval;
    let listeners = 0, timeouts = 0, intervals = 0;
    EventTarget.prototype.addEventListener = function (...args) {
      listeners++;
      return originalAdd.apply(this, args);
    };
    globalThis.setTimeout = function (...args) {
      timeouts++;
      return originalTimeout.apply(this, args);
    };
    globalThis.setInterval = function (...args) {
      intervals++;
      return originalInterval.apply(this, args);
    };
    const { recordingEnvironment } = await import("./sdk/gui/test-environment.ts");
    const { desktopEnvironment, installDesktopEnvironment } = await import("./sdk/system/environment/internal/ui-environment.ts");
    const storage = await import("./sdk/platform/renderer/persistent-storage.ts");
    const { bindTestStorage } = await import("./sdk/platform/storage-test-fixture.ts");
    const host = recordingEnvironment();
    const uninstall = installDesktopEnvironment(host.environment);
    const releaseStorage = bindTestStorage(new Map([["catalog-probe", "sentinel"]]));
    listeners = 0; timeouts = 0; intervals = 0;
    try {
      const { APP_TABLE: APPS } = await import("./shell/app-table.ts");
      if (!Object.keys(APPS).length) throw new Error("catalog roster changed");
      if (desktopEnvironment() !== host.environment) throw new Error("catalog replaced environment");
      if (storage.readPersistentValue("catalog-probe") !== "sentinel")
        throw new Error("catalog replaced persistent store");
      if (listeners || timeouts || intervals)
        throw new Error(JSON.stringify({ listeners, timeouts, intervals }));
    } finally {
      releaseStorage();
      uninstall();
      host.environment.dispose();
      EventTarget.prototype.addEventListener = originalAdd;
      globalThis.setTimeout = originalTimeout;
      globalThis.setInterval = originalInterval;
    }
  `;
  const run = spawnSync(process.execPath, ["-e", probe], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
  });
  expect(run.error).toBeUndefined();
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
});

test("dynamic runtime registration cannot mutate the frozen static catalog", async () => {
  const registry = createAppRuntime({
    catalog: APPS,
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: () => () => {},
    },
    scheduling: {
      setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
      clearTimeout: (timer) => globalThis.clearTimeout(timer),
      setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
      clearInterval: (timer) => globalThis.clearInterval(timer),
      scheduleFrame: () => () => {},
    },
    windows: { showHideMilliseconds: 500, close: async () => true },
    createFactoryContext: () => {
      throw new Error("Catalog registration does not construct factory contexts");
    },
    loadDevelopmentHost: async () => {
      throw new Error("Catalog registration does not load development hosts");
    },
  });
  expect(Object.isFrozen(APPS)).toBe(true);
  expect(registry.APPS).not.toBe(APPS);
  expect(Object.keys(registry.APPS)).toEqual(Object.keys(APPS));
  for (const id of Object.keys(APPS)) expect(registry.APPS[id]).toBe(APPS[id]);

  const catalogSize = Object.keys(APPS).length;
  const id = "wren:catalog-isolation-test";
  try {
    registry.registerDynamicApp(id, {
      label: "Catalog isolation",
      kind: "app",
      category: "test",
      icon: "px-test",
      fileIcon: "px-test",
      description: "test-only dynamic entry",
      module: async () => ({
        create: () => ({
          show: async () => {},
          hide: () => {},
          isVisible: () => false,
          openFile: async () => {},
          onQuit: () => {},
        }),
      }),
    });
    expect(registry.APPS[id]?._dynamic).toBe(true);
    expect(APPS[id]).toBeUndefined();
    expect(Object.keys(APPS)).toHaveLength(catalogSize);
  } finally {
    registry.unregisterDynamicApp(id);
    await registry.dispose();
  }
});
