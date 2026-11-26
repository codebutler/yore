import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { composeDesktopHostServices } from "../../../../shell/desktop-host-service-composition.ts";
import * as registry from "../../../../sdk/system/apps.ts";
import { minimizeWindow, restoreWindow } from "../../../../sdk/system/windows.ts";
import { createAppDispatcher } from "../../../../sdk/wren/app-dispatch.ts";
import { testHostPlatform } from "../../../../shell/test-host-platform.ts";

import { widgetKernel } from "../../../../sdk/gui/internal/widget-kernel-access.ts";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import { UiEnvironment } from "../../../../sdk/platform/ui-environment.ts";
import { createNativeVfs } from "../../../../sdk/system/apps/internal/native-app-vfs.ts";
import { listRunningProcesses, openApp } from "../../../../sdk/system/apps.ts";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { createNativeStorage } from "../../storage.ts";
import { startPackagedSession } from "../../../../shell/platforms/macos-app/session.ts";
import type { AppPackage } from "./package.ts";
import { launchEntryPath, writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";

for (const id of ["glyphs", "calc"]) {
  test(`YoreOS discovers and launches the packaged ${id} through its ordinary provider`, async () => {
    const profile = await mkdtemp(join(tmpdir(), "yore-package-"));
    const path = join(profile, "package.ts");
    await writeAppPackage(id, path);
    const { appPackage } = (await import(pathToFileURL(path).href)) as { appPackage: AppPackage };
    const { catalog, bundledWaps: wap } = appPackage;
    const files = createNativeVfs({
      catalog,
      rootDirectory: profile,
      bundledWaps: wap,
      readBundledBody: (url) => readFile(resolve(repository, url), "utf8"),
    });
    const storage = createNativeStorage(profile);
    const releaseStorage = bindStorageHost(storage);
    const screen = recordingWindowEnvironment(800, 600);
    const renderer = screen.renderer;
    const environment = new UiEnvironment(
      {
        ...screen.environment.services,
        assets: { read: async (path) => new Uint8Array(await readFile(resolve(repository, path))) },
      },
      (widget, owner, options) => widgetKernel(widget).mount(renderer, "recording", owner, options),
    );
    const timer = setInterval(() => {
      screen.scheduler.advance(16);
    }, 16);
    try {
      const session = await startPackagedSession(appPackage.initialApp, files, {
        bundledWaps: wap,
        environment,
        platform: testHostPlatform().platform,
        services: composeDesktopHostServices({ engine: () => null, webContent: () => null }),
        onSuspend: () => () => {},
      });
      try {
        for (let i = 0; i < 100 && !session.windows.frontmost(id); i++) await Bun.sleep(20);
        expect(listRunningProcesses().some((p) => p.id === id && p.windowCount > 0)).toBe(true);
        const window = session.windows.frontmost(id);
        expect(window?.app()).toBe(id);
        expect(
          await openApp(id === "glyphs" ? "calc" : "glyphs").then(
            () => "",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          ),
        ).toContain("Unknown app");
        if (!window) throw new Error("Package did not open its initial window");
        minimizeWindow(window);
        expect(session.signal.aborted).toBe(false);
        restoreWindow(window);
        if (id === "calc") {
          const dispatcher = createAppDispatcher({
            registry,
            wm: {
              activateWindow(win) {
                session.windows.bringToFront(win);
              },
            },
          });
          for (const key of ["2", "+", "3", "="]) await dispatcher.tell(id, "press", { key });
          expect(await dispatcher.tell(id, "display", null)).toBe("5");
        }
        await openApp(id);
        if (id === "glyphs") expect(session.windows.frontmost(id)).toBe(window);
        expect(await session.requestQuit()).toBe(true);
        expect(session.signal.aborted).toBe(true);
      } finally {
        await session.dispose();
      }
    } finally {
      clearInterval(timer);
      environment.dispose();
      screen.environment.dispose();
      releaseStorage();
      storage.dispose();
      await rm(profile, { recursive: true, force: true });
    }
  }, 30_000);
}

test("the main.ts build-app emits imports a launch.ts that exists", () => {
  expect(existsSync(launchEntryPath())).toBe(true);
});
