import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";
import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindStorageHost, type KeyValueStorage } from "../sdk/platform/storage-host.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { createNativeVfs } from "../sdk/system/apps/internal/native-app-vfs.ts";
import * as apps from "../sdk/system/apps.ts";
import * as scriptRun from "../sdk/system/scripting/internal/script-run.ts";
import * as runtime from "../sdk/wren/runtime/runtime.ts";
import { blankProject, serializeProject } from "../sdk/wren/runtime/project-model.ts";
import { decodeWrapFile, migrateLegacyWrapFiles, seedShippedWraps } from "./wrap-app-provider.ts";

test("installed Wrap files move to Wap without losing edits, identity or shortcuts", async () => {
  const values = new Map<string, string>();
  const store = (): KeyValueStorage => ({
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
  });
  const releaseStorage = bindStorageHost({
    local: store(),
    session: store(),
    onLocalChange: () => () => {},
  });
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-wap-migrate-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  try {
    const oldPath = "/Apps/Accessories/Calc.wrap";
    const path = "/Apps/Accessories/Calc.wap";
    const oldStored = "/Home/Library/apps/Installed Apps/Accessories/Calc.wrap";
    const stored = "/Home/Library/apps/Installed Apps/Accessories/Calc.wap";
    const source = requiredFixtureValue(
      SHIPPED_WRAP_PROJECTS.find((project) => project.path === path),
      "installed Wrap files move to Wap without losing edits, identity or shortcuts requires SHIPPED_WRAP_PROJECTS.find((project) => project.path === path)",
    ).url;
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps/Accessories");
    const old = await vfs.write(oldStored, {
      type: "wrap",
      body: "edited YAML",
      shippedSource: source.replace(/\.wap$/, ".wrap"),
      shippedHash: "original hash",
    });
    await vfs.mkAlias("/Home/Desktop/My Calc", oldPath);
    await vfs.mkAlias("/Home/Library/launcher/Calc", oldPath, { ordinal: 350 });
    values.set(
      "yore.document.recents:Wrench",
      JSON.stringify([oldPath, null, 42, { path: oldPath }]),
    );
    await migrateLegacyWrapFiles(SHIPPED_WRAP_PROJECTS);

    const moved = await vfs.stat(stored);
    expect(await vfs.stat(oldStored)).toBeNull();
    expect(moved?.id).toBe(old.id);
    expect(moved?.body).toBe("edited YAML");
    expect(moved?.type).toBe("wap");
    expect(moved?.shippedSource).toBe(source);
    expect((await vfs.stat("/Home/Desktop/My Calc"))?.target).toBe(path);
    expect((await vfs.stat("/Home/Library/launcher/Calc"))?.target).toBe(path);
    expect((await vfs.stat("/Home/Library/launcher/Calc"))?.ordinal).toBe(350);
    expect(
      JSON.parse(
        requiredFixtureValue(
          values.get("yore.document.recents:Wrench"),
          'installed Wrap files move to Wap without losing edits, identity or shortcuts requires values.get("yore.document.recents:Wrench")',
        ),
      ),
    ).toEqual([path, null, 42, { path: oldPath }]);
  } finally {
    releaseStorage();
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});

test("read-only Apps migration saves an edited bundled project in Home", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-wap-recover-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  try {
    const original = "/Home/Library/apps/Installed Apps/Accessories/Calc.wap";
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps/Accessories");
    await vfs.write(original, {
      type: "wap",
      body: "edited Calc YAML",
      shippedHash: "original hash",
      shippedSource: requiredFixtureValue(
        SHIPPED_WRAP_PROJECTS.find((item) => item.path.endsWith("/Calc.wap")),
        'read-only Apps migration saves an edited bundled project in Home requires SHIPPED_WRAP_PROJECTS.find((item) => item.path.endsWith("/Calc.wap"))',
      ).url,
    });
    const retired = "/Home/Library/apps/Installed Apps/Hello.wap";
    await vfs.write(retired, {
      type: "wap",
      body: "old Hello YAML",
      shippedSource: "/apps/wrench/samples/hello.wrench",
    });

    await seedShippedWraps(SHIPPED_WRAP_PROJECTS);

    expect((await vfs.stat("/Home/Library/apps/Installed Apps"))?.hidden).toBe(true);
    expect((await vfs.list("/Home/Library/apps")).map((entry) => entry.name)).not.toContain(
      "Installed Apps",
    );

    expect(await vfs.stat(original)).toBeNull();
    const saved = await vfs.stat("/Home/Documents/Wrench/Recovered Apps/Calc.wrench");
    expect(saved?.body).toBe("edited Calc YAML");
    expect(saved?.type).toBe("wrench");
    expect(saved?.shippedSource).toBeNull();
    expect(await vfs.stat(retired)).toBeNull();
    expect((await vfs.stat("/Home/Documents/Wrench/Retired Examples/Hello.wrench"))?.body).toBe(
      "old Hello YAML",
    );
  } finally {
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});

test("an installed app is asked about before it runs, and a bundled one is not", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-wap-ask-"));
  const blank = blankProject();
  const body = serializeProject({
    ...blank,
    project: {
      ...blank.project,
      defaultTarget: "thing",
      app: {
        ...blank.project.app,
        entries: [
          {
            id: "thing",
            label: "Thing",
            category: "app",
            kind: "app",
            startup: blank.forms[0]?.id ?? "",
          },
        ],
      },
    },
  } as typeof blank);
  const vfs = createNativeVfs({
    rootDirectory,
    catalog: {},
    bundledWaps: [
      {
        path: "/Apps/Accessories/Bundled.wap",
        url: "file:///bundled.wap",
        icon: "px-wrench",
        present: () => ({}),
      },
    ],
    readBundledBody: () => Promise.resolve(body),
  });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  const started: unknown[] = [];
  const asked: string[] = [];
  const spies = [
    spyOn(apps, "appPath").mockReturnValue(null as never),
    spyOn(runtime, "startRun").mockImplementation(((_: unknown, __: unknown, info: object) => {
      started.push("shipped" in info);
      return { begin: () => true, deliver() {}, windows: () => [], end() {}, ended: null };
    }) as never),
    spyOn(scriptRun, "checkMayStart").mockImplementation(({ path }) => {
      asked.push(path);
      return Promise.resolve();
    }),
  ];
  try {
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    // A file may say of itself what it likes.
    await vfs.write("/Home/Library/apps/Installed Apps/Mine.wap", {
      type: "wap",
      body,
      shipped: true,
    });
    for (const path of ["/Apps/Mine.wap", "/Apps/Accessories/Bundled.wap"]) {
      const { rows } = await decodeWrapFile(requiredFixtureValue(await vfs.stat(path), path));
      const [, row] = requiredFixtureValue(rows[0], "its row");
      const made = (await row.module()) as { create(): { show(): Promise<void> } };
      await made.create().show();
    }
    expect(asked).toEqual(["/Apps/Mine.wap"]);
    expect(started).toEqual([false, true]);
  } finally {
    for (const spy of spies) spy.mockRestore();
    unbind();
    await vfs.dispose();
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
