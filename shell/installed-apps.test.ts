import { propertyAt } from "../sdk/std/record.ts";
import { fixturePromise } from "../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import { APPS } from "../sdk/system/apps.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { createNativeVfs } from "../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { startInstalledApps } from "./installed-apps.ts";
import { testHostPlatform } from "./test-host-platform.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

async function eventually(predicate: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Installed app state did not settle.");
}

test("one discovery session registers native and Wrap files and rejects invalid edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-installed-apps-"));
  const vfs = createNativeVfs({
    rootDirectory: directory,
    catalog: {
      nativeFixture: {
        label: "Native Fixture",
        kind: "app",
        category: "app",
        module: () => fixturePromise(() => ({})),
      },
    },
  });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  const host = recordingEnvironment();
  let owner: Awaited<ReturnType<typeof createDesktopRuntime>> | null = null;
  let stop: (() => Promise<void>) | null = null;
  try {
    owner = await createDesktopRuntime({
      environment: host.environment,
      vfs: applicationVfs(vfs),
      onSuspend: () => () => {},
      platform: testHostPlatform().platform,
    });
    const path = "/Apps/Accessories/Calc.wap";
    const backing = "/Home/Library/apps/Installed Apps/Accessories/Calc.wap";
    const source = await readFile(new URL("../apps/calc/calc.wap", import.meta.url), "utf8");
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps/Accessories");
    await vfs.write(backing, { type: "wap", body: source, shipped: true });
    stop = await startInstalledApps();
    expect(propertyAt(APPS, "nativeFixture")?.label).toBe("Native Fixture");
    // What ships is told by where a file is served, not by what it says.
    expect(propertyAt(APPS, "nativeFixture")?.shipped).toBe(true);
    expect(propertyAt(APPS, "calc")?.shipped).toBe(false);
    expect(propertyAt(APPS, "calc")?.installedPath).toBe(path);

    await vfs.patch(backing, { body: "invalid: [" });
    await eventually(() => !APPS.calc);
    expect(String((await vfs.stat(path))?.appError)).toContain("Not a Wrench project");
    expect((await vfs.stat(path))?.launchable).toBe(false);

    await vfs.patch(backing, { body: source });
    await eventually(() => !!APPS.calc);
    expect((await vfs.stat(path))?.appError).toBeNull();

    const duplicatePath = "/Apps/Duplicate.wap";
    await vfs.write("/Home/Library/apps/Installed Apps/Duplicate.wap", {
      type: "wap",
      body: source,
    });
    await eventually(async () => !!(await vfs.stat(duplicatePath))?.appError);
    expect(String((await vfs.stat(duplicatePath))?.appError)).toContain("Duplicate app id");
    expect(propertyAt(APPS, "calc")?.installedPath).toBe(path);
    await stop();
    stop = null;
    expect(APPS.calc).toBeUndefined();
    expect(APPS.nativeFixture).toBeUndefined();
  } finally {
    await stop?.();
    await owner?.dispose();
    host.environment.dispose();
    unbind();
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("native-style bundled and nested installed Waps both register", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-installed-bundled-"));
  const calc = requiredFixtureValue(
    SHIPPED_WRAP_PROJECTS.find((item) => item.path.endsWith("/Calc.wap")),
    'native-style bundled and nested installed Waps both register requires SHIPPED_WRAP_PROJECTS.find((item) => item.path.endsWith("/Calc.wap"))',
  );
  const game = requiredFixtureValue(
    SHIPPED_WRAP_PROJECTS.find((item) => item.path.startsWith("/Apps/Games/")),
    'native-style bundled and nested installed Waps both register requires SHIPPED_WRAP_PROJECTS.find((item) => item.path.startsWith("/Apps/Games/"))',
  );
  const vfs = createNativeVfs({
    rootDirectory: directory,
    catalog: {},
    bundledWaps: [calc],
    readBundledBody: (url) => readFile(fileURLToPath(url), "utf8"),
  });
  await vfs.init();
  const unbind = bindFileSystem(vfs);
  const host = recordingEnvironment();
  let owner: Awaited<ReturnType<typeof createDesktopRuntime>> | null = null;
  let stop: (() => Promise<void>) | null = null;
  try {
    owner = await createDesktopRuntime({
      environment: host.environment,
      vfs: applicationVfs(vfs),
      onSuspend: () => () => {},
      platform: testHostPlatform().platform,
    });
    for (const folder of [
      "/Home/Library/apps",
      "/Home/Library/apps/Installed Apps",
      "/Home/Library/apps/Installed Apps/Custom",
      "/Home/Library/apps/Installed Apps/Custom/Nested",
    ])
      await vfs.mkdir(folder);
    const nestedPath = "/Apps/Custom/Nested/Game.wap";
    await vfs.write("/Home/Library/apps/Installed Apps/Custom/Nested/Game.wap", {
      type: "wap",
      body: await readFile(fileURLToPath(game.url), "utf8"),
    });
    stop = await startInstalledApps();
    expect(propertyAt(APPS, "calc")).toMatchObject({ installedPath: calc.path, shipped: true });
    expect(Object.values(APPS).find((app) => app.installedPath === nestedPath)).toMatchObject({
      shipped: false,
    });
  } finally {
    await stop?.();
    await owner?.dispose();
    host.environment.dispose();
    unbind();
    await vfs.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
