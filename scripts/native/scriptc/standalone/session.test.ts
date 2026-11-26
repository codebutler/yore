import { expect, test } from "bun:test";
import { createAppearancePreferences } from "../../../../sdk/system/appearance/internal/preferences.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as registry from "../../../../sdk/system/apps.ts";
import { minimizeWindow, restoreWindow } from "../../../../sdk/system/windows.ts";
import { createAppDispatcher } from "../../../../sdk/wren/app-dispatch.ts";
import { testHostPlatform } from "../../../../shell/test-host-platform.ts";

import { widgetKernel } from "../../../../sdk/gui/internal/widget-kernel-access.ts";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import { UiEnvironment } from "../../../../sdk/platform/ui-environment.ts";
import { createRealFileSystem } from "../../../../sdk/system/files/internal/real-file-system.ts";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import type { RealFileOperations } from "../../../../sdk/platform/real-files.ts";
import { listRunningProcesses, openApp } from "../../../../sdk/system/apps.ts";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { openLink } from "../../../../sdk/platform/link-opener.ts";
import { createNativeStorage } from "../../storage.ts";
import { startPackagedSession } from "../../../../shell/platforms/macos-app/session.ts";
import type { AppPackage } from "./package.ts";
import { launchEntryPath, writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";
import { appBindings } from "./service-bindings.ts";

/** Where an inode is, found by walking the test's folder (macOS's `/.vol`
 *  is not portable). */
function scanInodePath(base: string) {
  return async (device: number, inode: number): Promise<string | null> => {
    const walk = async (dir: string): Promise<string | null> => {
      for (const name of await readdir(dir)) {
        const path = join(dir, name);
        const info = await stat(path).catch(() => null);
        if (!info) continue;
        if (info.dev === device && info.ino === inode) return path;
        if (info.isDirectory()) {
          const found = await walk(path);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(base);
  };
}

/** Real file operations confined to a temporary home, each path they are
 *  asked about recorded: the packaged session must touch nothing else on
 *  the Mac (no /Apps, no /System, no SQLite profile). */
function recordedOps(root: string, home: string) {
  const touched: string[] = [];
  const ops = bunRealFileOperations(scanInodePath(root));
  const at =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      for (const arg of args) if (typeof arg === "string") touched.push(arg);
      return call(...args);
    };
  const recorded: RealFileOperations = {
    stat: at(ops.stat.bind(ops)),
    list: at(ops.list.bind(ops)),
    read: at(ops.read.bind(ops)),
    write: at(ops.write.bind(ops)),
    append: at(ops.append.bind(ops)),
    mkdir: at(ops.mkdir.bind(ops)),
    move: at(ops.move.bind(ops)),
    copy: at(ops.copy.bind(ops)),
    remove: at(ops.remove.bind(ops)),
    pathOfInode: ops.pathOfInode.bind(ops),
    isWritable: at(ops.isWritable.bind(ops)),
    homeDirectory: () => home,
    watch: at(ops.watch.bind(ops)),
  };
  return { ops: recorded, outside: () => touched.filter((path) => !path.startsWith(root + "/")) };
}

// Text is checked in the running app: the recording renderer has no code
// editor to answer its document.
for (const id of ["glyphs", "calc"]) {
  test(`the packaged ${id} launches on real files, served from its own resources`, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "yore-package-")));
    const home = join(root, "home");
    const appData = join(root, "support");
    await mkdir(join(home, "Documents"), { recursive: true });
    const profile = join(root, "profile");
    await mkdir(profile);
    const path = join(root, "package.ts");
    await writeAppPackage(id, path);
    const { appPackage } = (await import(pathToFileURL(path).href)) as { appPackage: AppPackage };
    const recorded = recordedOps(root, home);
    const files = createRealFileSystem({ ops: recorded.ops, appDataRoot: appData });
    const readAsset = async (asset: string) => {
      const bytes = await readFile(resolve(repository, asset));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    };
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
      const opened: string[] = [];
      const session = await startPackagedSession(appPackage, files, readAsset, {
        environment,
        platform: {
          ...testHostPlatform().platform,
          openHttp(url) {
            opened.push(url);
            return Promise.resolve({ disposition: "delegated", target: "external-os" });
          },
        },
        onSuspend: () => () => {},
        preferences: createAppearancePreferences(storage, { dark: false, reducedMotion: false }),
        // What the build gives it (a Wrench package's runtime binds its own).
        bindings: appPackage.bundledWaps.length ? [] : await appBindings(id),
        clipboard: {
          readText: () => Promise.resolve(null),
          writeText: () => Promise.resolve(false),
          readImage: () => Promise.resolve(null),
          writeImage: () => Promise.resolve(false),
        },
      });
      try {
        await session.openApp();
        for (let i = 0; i < 100 && !session.windows.frontmost(id); i++) await Bun.sleep(20);
        expect(listRunningProcesses().some((p) => p.id === id && p.windowCount > 0)).toBe(true);
        const window = session.windows.frontmost(id);
        expect(window?.app()).toBe(id);
        expect(
          await openApp(id === "glyphs" ? "calc" : "glyphs").then(
            () => "",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          ),
        ).toContain("is not available in a standalone app");
        if (!window) throw new Error("Package did not open its initial window");
        // A clicked web link opens in the Mac's browser, a Wrench package's
        // as a native app's (no Surf to send it to).
        openLink("https://example.com/");
        expect(opened).toEqual(["https://example.com/"]);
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
      await rm(root, { recursive: true, force: true });
    }
    expect(recorded.outside()).toEqual([]);
  }, 30_000);
}

test("the main.ts build-app emits imports a launch.ts that exists", () => {
  expect(existsSync(launchEntryPath())).toBe(true);
});
