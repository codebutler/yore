// Executed in a fresh realm by session.test.ts: a packaged Wrench app's
// session, presented without building it, as the Bun launcher composes it
// (the emitted package and its reduced bindings source, the packaged Wren
// worker, the single-app runtime). The test preload binds the complete
// bindings and YoreOS's Wren worker in its own realm, and a realm holds one
// of each, so the session runs here and prints what it saw as JSON.
//
//   bun wren-session-check.ts <scenario> <app id> [<fixture .wap> [<library .wrench>]]
//
// A library fixture is the Wrench library the fixture imports as
// `@libraries/<its file name>`, which the package carries.
//
// Scenarios: "calc" (7-2= through the app's verbs, another app refused),
// "throws" (a Load that raises), "prompt" (⌘Q while the program waits on a
// prompt), "paints" (a Canvas painted from Wren), "shapes" (a form's
// Shapes), "opens" (the app's window opens and its Load runs, with no
// error sheet: a program over a Wrench library; or, for one that does not
// compile, the message and whether the app still runs to show it).

import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { UiEnvironment } from "../../../../sdk/platform/ui-environment.ts";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import type { RealFileOperations } from "../../../../sdk/platform/real-files.ts";
import { widgetKernel } from "../../../../sdk/gui/internal/widget-kernel-access.ts";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../../../sdk/gui/widget-kernel.ts";
import { Canvas } from "../../../../sdk/gui/internal/widgets/canvas.ts";
import * as registry from "../../../../sdk/system/apps.ts";
import { createAppearancePreferences } from "../../../../sdk/system/appearance/internal/preferences.ts";
import { createRealFileSystem } from "../../../../sdk/system/files/internal/real-file-system.ts";
import type { GeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";
import { createAppDispatcher } from "../../../../sdk/system/scripting/internal/app-dispatch.ts";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";
import { startPackagedSession } from "../../../../shell/platforms/macos-app/session.ts";
import { testHostPlatform } from "../../../../shell/test-host-platform.ts";
import { createNativeStorage } from "../../storage.ts";
import { writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";
import type { AppPackage } from "./package.ts";
import { loadBindings, reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";
import { bindPackagedWren } from "./wren.ts";
import type { SkiaApi } from "../../../../sdk/platform/renderer/skia-api.ts";

const [scenario = "", id = "", fixture, library] = process.argv.slice(2);

/** Real file operations under `root`, each path asked about recorded. */
function recordedOps(root: string, home: string) {
  const touched: string[] = [];
  const ops = bunRealFileOperations(async (device, inode) => {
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
    return walk(root);
  });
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

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

/** Every piece of text the session's windows show, titles included. */
function shownTexts(windows: readonly WidgetNode[]): string[] {
  const texts: string[] = [];
  for (const win of windows)
    for (const node of descendants(win)) {
      const content = widgetKernel(node).state.content;
      for (const text of [content.text, content.windowTitleLabel])
        if (typeof text === "string" && text) texts.push(text);
    }
  return texts;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function until(condition: () => boolean, ms = 30_000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (condition()) return true;
    await Bun.sleep(20);
  }
  return condition();
}

const root = await realpath(await mkdtemp(join(tmpdir(), "yore-wren-package-")));
const report: Record<string, unknown> = { scenario };
const home = join(root, "home");
await mkdir(join(home, "Documents"), { recursive: true });
const profile = join(root, "profile");
await mkdir(profile);
const path = join(root, "package.ts");
// The build reads the program (programWren) on a page VM; the
// packaged runtime binds no page wasm host, so neither does the session.
const unbindBuildWasm = bindWasmHost(engineWasmHost);
const written = await writeAppPackage(
  id,
  path,
  fixture
    ? {
        waps: [
          {
            path: `/Apps/Tests/${basename(fixture)}`,
            url: pathToFileURL(fixture).href,
            ...(library
              ? { libraries: { [`@libraries/${basename(library)}`]: pathToFileURL(library).href } }
              : {}),
          },
        ],
      }
    : {},
);
unbindBuildWasm();
const { appPackage } = (await import(pathToFileURL(path).href)) as { appPackage: AppPackage };
const { wrenBindings } = (await import(pathToFileURL(join(root, "wren-bindings.ts")).href)) as {
  wrenBindings: GeneratedBindingsSource;
};
report.bindings = (await reachedBindings(written.bindingEntries, SERVICE_BINDINGS)).map(
  (row) => row.binding,
);

/** The packaged worker, with the drawing surfaces the page hands it kept
 *  here: it draws with the bundle's Skia library, and a test has none. What
 *  is recorded is each attach's target, as the worker would have got it. */
class SurfaceRecordingWorker extends Worker {
  static readonly attached: string[] = [];
  override postMessage(value: unknown, transfer?: Parameters<Worker["postMessage"]>[1]): void {
    if (typeof value === "object" && value !== null && Reflect.get(value, "type") === "surface") {
      if (Reflect.get(value, "op") === "attach") {
        const target: unknown = Reflect.get(value, "target");
        const type: unknown =
          typeof target === "object" && target !== null ? Reflect.get(target, "type") : null;
        const paced: unknown =
          typeof target === "object" && target !== null
            ? Reflect.get(target, "displayPaced")
            : null;
        SurfaceRecordingWorker.attached.push(`${String(type)} paced=${String(paced)}`);
      }
      return;
    }
    super.postMessage(value, transfer);
  }
}

// The packaged worker, each one made watched to its exit.
const workers = { made: 0, exited: 0 };
const releaseWren = bindPackagedWren(() => {
  const worker = new SurfaceRecordingWorker(
    fileURLToPath(new URL("./bun-wren-worker.ts", import.meta.url)),
  );
  workers.made++;
  worker.on("exit", () => {
    workers.exited++;
  });
  return worker;
}, wrenBindings);

const recorded = recordedOps(root, home);
const files = createRealFileSystem({
  ops: recorded.ops,
  appDataRoot: join(root, "support"),
  closed: { yore: [] },
});
const storage = createNativeStorage(profile);
const releaseStorage = bindStorageHost(storage);
const screen = recordingWindowEnvironment(800, 600);
const renderer = screen.renderer;
const environment = new UiEnvironment(
  {
    ...screen.environment.services,
    assets: { read: async (asset) => new Uint8Array(await readFile(resolve(repository, asset))) },
  },
  (widget, owner, options) => widgetKernel(widget).mount(renderer, "recording", owner, options),
);
const timer = setInterval(() => {
  screen.scheduler.advance(16);
}, 16);
const errors: string[] = [];
const originalError = console.error;
console.error = (...args: unknown[]) => {
  errors.push(args.map((arg) => errorText(arg)).join(" "));
};
try {
  const session = await startPackagedSession(appPackage, files, {
    environment,
    // Nothing here reads a picture.
    kit: {} as SkiaApi,
    platform: testHostPlatform().platform,
    onSuspend: () => () => {},
    preferences: createAppearancePreferences(storage, { dark: false, reducedMotion: false }),
    // As the Bun build gives them: with its native library.
    bindings: (
      await loadBindings(await reachedBindings(written.bindingEntries, SERVICE_BINDINGS))
    ).map(
      (bind): SingleAppBinding =>
        (host) =>
          bind({ ...host, ffiLibrary: join(root, "libyore-skia.dylib") }),
    ),
    clipboard: {
      readText: () => Promise.resolve(null),
      writeText: () => Promise.resolve(false),
      readImage: () => Promise.resolve(null),
      writeImage: () => Promise.resolve(false),
    },
  });
  const texts = () => shownTexts(session.windows.windows());
  try {
    await session.openApp();
    if (scenario === "calc") {
      report.opened = await until(() => !!session.windows.frontmost(id));
      const dispatcher = createAppDispatcher({
        registry,
        wm: {
          activateWindow(win) {
            session.windows.bringToFront(win);
          },
        },
      });
      for (const key of ["7", "-", "2", "="]) await dispatcher.tell(id, "press", { key });
      report.display = await dispatcher.tell(id, "display", null);
      report.shown = texts();
      report.other = await registry.openApp("other").then(
        () => "",
        (error: unknown) => errorText(error),
      );
    } else if (scenario === "throws") {
      report.reported = await until(() =>
        texts().some((text) => text.includes("Load failed on purpose")),
      );
      report.shown = texts();
      report.titles = session.windows.windows().map((win) => win.getTitle());
      // The sheet waits for its answer: the run does not end under it.
      await Bun.sleep(2_000);
      report.stillShown = texts().some((text) => text.includes("Load failed on purpose"));
    } else if (scenario === "prompt") {
      report.parked = await until(() => texts().some((text) => text.includes("Your name?")));
      report.shown = texts();
    } else if (scenario === "opens") {
      // The app's window, or the message of one that cannot open its own.
      await until(() => session.windows.windows().length > 0);
      // Give a failing Load's sheet time to land.
      await Bun.sleep(2_000);
      report.opened = !!session.windows.frontmost(id);
      report.titles = session.windows.windows().map((win) => win.getTitle());
      report.shown = texts();
      // A program whose session has ended is gone, dialogs and all.
      report.running = !session.signal.aborted;
    } else if (scenario === "paints" || scenario === "shapes") {
      // Each canvas (a Paint handler's, a Shape's retained picture) is sized
      // as the macOS window renderer answers, a display-paced command
      // stream, and hands its surface to the program's Wren worker, which
      // draws it; nothing is thrown out of the renderer's event dispatch
      // (the crash screen).
      report.opened = await until(() => !!session.windows.frontmost(id));
      const canvases = session.windows
        .windows()
        .flatMap(descendants)
        .filter((node): node is Canvas => node instanceof Canvas);
      report.canvases = canvases.length;
      const resizes: string[] = [];
      for (const width of [80, 96])
        for (const canvas of canvases) {
          renderer.commandResults.push({
            type: "canvas-drawing",
            target: { type: "drawing-command-stream", displayPaced: true },
          });
          try {
            renderer.emit({ type: "resize", id: canvas.id, width, height: 60 });
            resizes.push("ok");
          } catch (error) {
            resizes.push(errorText(error));
          }
        }
      // A canvas that did not claim left its queued answers unread.
      renderer.commandResults.length = 0;
      report.resizes = resizes;
      report.attached = await until(
        () => SurfaceRecordingWorker.attached.length >= canvases.length,
        5_000,
      ).then(() => [...SurfaceRecordingWorker.attached]);
      // Give a refused Paint's sheet time to land.
      await Bun.sleep(1_000);
      report.titles = session.windows.windows().map((win) => win.getTitle());
      report.shown = texts();
    }
    report.quit = await session.requestQuit();
    // The app's run ended with its quit: its VM's worker goes with it.
    await until(() => workers.exited === workers.made, 5_000);
    report.afterQuit = { ...workers };
  } finally {
    await session.dispose();
  }
  await releaseWren();
  report.workers = workers;
  report.outside = recorded.outside();
} catch (error) {
  report.failed = errorText(error);
} finally {
  clearInterval(timer);
  console.error = originalError;
  report.errors = errors;
  environment.dispose();
  screen.environment.dispose();
  releaseStorage();
  storage.dispose();
  await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify(report));
process.exit(0);
