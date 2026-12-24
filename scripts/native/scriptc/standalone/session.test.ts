import { expect, test } from "bun:test";
import { createAppearancePreferences } from "../../../../sdk/system/appearance/internal/preferences.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { minimizeWindow, restoreWindow } from "../../../../sdk/system/windows.ts";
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
import { fontsReady } from "../../../../sdk/platform/fonts.ts";
import { createNativeStorage } from "../../storage.ts";
import { startPackagedSession } from "../../../../shell/platforms/macos-app/session.ts";
import type { AppPackage } from "./package.ts";
import { launchEntryPath, writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";
import { appBindings } from "./service-bindings.ts";
import type { SkiaApi } from "../../../../sdk/platform/renderer/skia-api.ts";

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
    names: at(ops.names.bind(ops)),
    list: at(ops.list.bind(ops)),
    read: at(ops.read.bind(ops)),
    readAt: at(ops.readAt.bind(ops)),
    write: at(ops.write.bind(ops)),
    append: at(ops.append.bind(ops)),
    mkdir: at(ops.mkdir.bind(ops)),
    move: at(ops.move.bind(ops)),
    copy: at(ops.copy.bind(ops)),
    remove: at(ops.remove.bind(ops)),
    placeOf: at(ops.placeOf.bind(ops)),
    pathOfInode: ops.pathOfInode.bind(ops),
    isWritable: at(ops.isWritable.bind(ops)),
    homeDirectory: () => home,
    watch: at(ops.watch.bind(ops)),
  };
  return { ops: recorded, outside: () => touched.filter((path) => !path.startsWith(root + "/")) };
}

// Text is checked in the running app: the recording renderer has no code
// editor to answer its document. A Wrench package runs in a realm of its own
// (below).
for (const id of ["glyphs"]) {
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
    const files = createRealFileSystem({
      ops: recorded.ops,
      appDataRoot: appData,
      closed: { yore: [] },
    });
    const storage = createNativeStorage(profile);
    const releaseStorage = bindStorageHost(storage);
    const screen = recordingWindowEnvironment(800, 600);
    const renderer = screen.renderer;
    // The roles each "are the fonts ready?" asks the window environment.
    const fontRoles: string[][] = [];
    const environment = new UiEnvironment(
      {
        ...screen.environment.services,
        assets: { read: async (path) => new Uint8Array(await readFile(resolve(repository, path))) },
        fonts: {
          ready(roles) {
            fontRoles.push([...roles]);
            return screen.environment.services.fonts.ready(roles);
          },
        },
      },
      (widget, owner, options) => widgetKernel(widget).mount(renderer, "recording", owner, options),
    );
    const timer = setInterval(() => {
      screen.scheduler.advance(16);
    }, 16);
    try {
      const opened: string[] = [];
      const session = await startPackagedSession(appPackage, files, {
        environment,
        // Nothing here reads a picture.
        kit: {} as SkiaApi,
        platform: {
          ...testHostPlatform().platform,
          openHttp(url) {
            opened.push(url);
            return Promise.resolve({ disposition: "delegated", target: "external-os" });
          },
        },
        onSuspend: () => () => {},
        preferences: createAppearancePreferences(storage, { dark: false, reducedMotion: false }),
        // What the build gives it, with its native library.
        bindings: (await appBindings(id)).map(
          (bind): SingleAppBinding =>
            (host) =>
              bind({ ...host, ffiLibrary: "/no/such/libyore-skia.dylib" }),
        ),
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
          await openApp("calc").then(
            () => "",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          ),
        ).toContain("is not available in a standalone app");
        if (!window) throw new Error("Package did not open its initial window");
        // A clicked web link opens in the Mac's browser (no Surf to send it
        // to).
        openLink("https://example.com/");
        expect(opened).toEqual(["https://example.com/"]);
        // A program waiting for the fonts (Amp's marquee) is answered by
        // the window environment, as on the desktop.
        fontRoles.length = 0;
        await fontsReady();
        expect(fontRoles).toEqual([["ui", "mono", "display"]]);
        minimizeWindow(window);
        expect(session.signal.aborted).toBe(false);
        restoreWindow(window);
        await openApp(id);
        expect(session.windows.frontmost(id)).toBe(window);
        expect(await session.requestQuit()).toBe(true);
        expect(session.signal.aborted).toBe(true);
      } finally {
        await session.dispose();
      }
      // The session took its binding with it.
      expect(
        await fontsReady().then(
          () => "resolved",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
      ).toBe("Font host is not bound");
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

/** A packaged Wrench app's session in a realm of its own
 *  (wren-session-check.ts): what it printed. */
async function wrenSession(
  scenario: string,
  id: string,
  fixture?: string,
  library?: string,
): Promise<Record<string, unknown>> {
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("./wren-session-check.ts", import.meta.url)),
      scenario,
      id,
      ...[fixture, library].flatMap((file) =>
        file ? [fileURLToPath(new URL(`./fixtures/${file}`, import.meta.url))] : [],
      ),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ stderr, status }).toEqual({ stderr: "", status: 0 });
  const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as Record<string, unknown>;
  expect(report.failed).toBeUndefined();
  // Nothing went wrong on the way that the session swallowed.
  expect(report.errors).toEqual([]);
  return report;
}

/** Every worker made has exited. */
const allExited = (made: number) => ({ made, exited: made });

test("the packaged Calc runs on the single-app runtime and its reduced bindings", async () => {
  const report = await wrenSession("calc", "calc");
  expect(report.opened).toBe(true);
  // 7-2= through Calc's own verbs (its CalcState, as its keys press it).
  expect(report.display).toBe("5");
  expect(report.shown).toContain("5");
  expect(report.other).toBe("other is not available in a standalone app");
  // The service bindings its reached host files need (a styled link, at
  // least): not none because the graph went unread.
  expect((report.bindings as string[]).length).toBeGreaterThan(0);
  expect(report.quit).toBe(true);
  const workers = report.workers as { made: number; exited: number };
  expect(workers.made).toBeGreaterThan(0);
  expect(workers).toEqual(allExited(workers.made));
  expect(report.outside).toEqual([]);
}, 60_000);

test("a packaged program runs the Wrench library it imports, carried with it", async () => {
  // The title is the library's answer: its text came from the package (the
  // session's library folder is empty), and its own import (std/json) was
  // carried too.
  const report = await wrenSession("opens", "greets", "greets.wap", "greeter.wrench");
  expect(report.opened).toBe(true);
  expect(report.titles).toEqual(['Hello from "Greeter"']);
  expect(report.quit).toBe(true);
  expect(report.outside).toEqual([]);
}, 60_000);

test("a runtime error in a packaged app is reported, not a silently frozen window", async () => {
  const report = await wrenSession("throws", "throws-on-load", "throws-on-load.wap");
  expect(report.reported).toBe(true);
  // Wrench's Run-time error sheet: the message, where, and End.
  expect(report.titles).toContain("Throws On Load — Run-time error");
  expect(report.shown).toContain(
    "Load failed on purpose\n\nIn MainForm.formLoad at line 5 of MainForm.",
  );
  expect(report.shown).toContain("End");
  expect(report.stillShown).toBe(true);
  expect(report.quit).toBe(true);
}, 60_000);

test("a packaged program that does not compile says so before it goes", async () => {
  // Its run ends as it starts, with no window up yet: the app stays for its
  // message (Linux and macOS end the process with the app).
  const report = await wrenSession("opens", "does-not-compile", "does-not-compile.wap");
  expect(report.titles).toEqual(["Does Not Compile"]);
  expect(report.shown).toEqual([
    expect.stringMatching(/^Compile error \(MainForm, line 6\)/),
    "OK",
  ]);
  expect(report.running).toBe(true);
  expect(report.quit).toBe(true);
}, 60_000);

test("⌘Q while the program waits in a host call quits, and its worker is terminated", async () => {
  const report = await wrenSession("prompt", "waits-on-prompt", "waits-on-prompt.wap");
  expect(report.parked).toBe(true);
  expect(report.quit).toBe(true);
  const afterQuit = report.afterQuit as { made: number; exited: number };
  expect(afterQuit.made).toBeGreaterThan(0);
  expect(afterQuit).toEqual(allExited(afterQuit.made));
}, 60_000);

test("a packaged program painting a Canvas from Wren hands it to its Wren worker", async () => {
  const report = await wrenSession("paints", "paints", "paints.wap");
  expect(report.opened).toBe(true);
  expect(report.canvases).toBe(1);
  // Sized twice; nothing thrown out of the renderer's event dispatch.
  expect(report.resizes).toEqual(["ok", "ok"]);
  // The Paint handler is taken, not refused as it is wired, and the canvas
  // is handed to the program's own worker on a display-paced command stream
  // (bun-wren-worker.ts draws it with the bundle's Skia). The harness keeps
  // that surface: a test has no Skia library, so the pixels are the built
  // app's check (a Paint then finds no surface, and says so on its sheet).
  expect(report.attached).toEqual(["drawing-command-stream paced=true"]);
  // That sheet is the only one: nothing else went wrong.
  expect(report.shown).toEqual([
    expect.stringMatching(/^Painter: this canvas is not drawn here/),
    "Continue",
    "End",
  ]);
  expect(report.quit).toBe(true);
}, 60_000);

test("a packaged form's Shapes are drawn by its Wren worker, with no error sheet", async () => {
  const report = await wrenSession("shapes", "shapes", "shapes.wap");
  expect(report.opened).toBe(true);
  expect(report.canvases).toBe(2);
  expect(report.resizes).toEqual(["ok", "ok", "ok", "ok"]);
  // Each Shape's retained picture goes to the program's worker, as in YoreOS.
  expect(report.attached).toEqual([
    "drawing-command-stream paced=true",
    "drawing-command-stream paced=true",
  ]);
  expect(report.titles).toEqual(["Shapes"]);
  expect(report.quit).toBe(true);
}, 60_000);
