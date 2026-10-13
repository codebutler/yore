import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import { APPS } from "../sdk/system/apps.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { createNativeVfs } from "../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { startInstalledApps } from "./installed-apps.ts";
import { testHostPlatform } from "./test-host-platform.ts";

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
        module: async () => ({}),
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
    const backing = "/Home/Library/Installed Apps/Accessories/Calc.wap";
    const source = await readFile(new URL("../apps/calc/calc.wap", import.meta.url), "utf8");
    await vfs.mkdir("/Home/Library/Installed Apps");
    await vfs.mkdir("/Home/Library/Installed Apps/Accessories");
    await vfs.write(backing, { type: "wap", body: source });
    stop = await startInstalledApps();
    expect(APPS.nativeFixture?.label).toBe("Native Fixture");
    expect(APPS.calc?.installedPath).toBe(path);

    await vfs.patch(backing, { body: "invalid: [" });
    await eventually(() => !APPS.calc);
    expect(String((await vfs.stat(path))?.appError)).toContain("Not a Wrench project");
    expect((await vfs.stat(path))?.launchable).toBe(false);

    await vfs.patch(backing, { body: source });
    await eventually(() => !!APPS.calc);
    expect((await vfs.stat(path))?.appError).toBeNull();

    const duplicatePath = "/Apps/Duplicate.wap";
    await vfs.write("/Home/Library/Installed Apps/Duplicate.wap", { type: "wap", body: source });
    await eventually(async () => !!(await vfs.stat(duplicatePath))?.appError);
    expect(String((await vfs.stat(duplicatePath))?.appError)).toContain("Duplicate app id");
    expect(APPS.calc?.installedPath).toBe(path);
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
