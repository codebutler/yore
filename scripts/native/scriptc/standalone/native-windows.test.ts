// The macOS app's presentation with every window an OS window of its own:
// the packaged app runs through the native window host over a recording
// native app (no window server), and closing its last window from the OS
// (the Dock, ⌘W) quits it through the app runtime, as its close box would.

import { expect, spyOn, test } from "bun:test";
import { drawnNotices } from "../../../../sdk/system/notify/internal/drawn.ts";
import * as notifications from "../../../../sdk/system/notify.ts";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { bindRealFileOperations } from "../../../../sdk/platform/real-files.ts";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import type { NativeFilePanels } from "../../../../sdk/platform/native/macos/file-panels.ts";
import type { MenuBarDescription } from "../../../../sdk/platform/native/macos/menu-bar.ts";
import { recordingNativeApp } from "../../../../sdk/platform/native/window-host/recording-native-app.ts";
import type { createNativeSkiaFromBindings } from "../../../../sdk/platform/native/skia/objects.ts";
import { wasmYogaEngine } from "../../../../sdk/platform/renderer/yoga-wasm-engine.ts";
import { painterWorkers } from "../../../../sdk/platform/drawing/painter-worker-factory.ts";
import { appWindows, getProc } from "../../../../sdk/system/apps.ts";
import { windowSystem } from "../../../../sdk/gui/internal/window-system.ts";
import { mountedEnvironmentOf } from "../../../../sdk/gui/environment.ts";
import { hostServicesOf } from "../../../../sdk/gui/internal/host-services.ts";
import { Button, Menu } from "../../../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../../../sdk/gui/widget-kernel.ts";
import { install, packages, remove } from "../../../../sdk/system/packages.ts";
import { openContextMenu } from "../../../../sdk/gui/menu.ts";
import {
  setWindowCloseAction,
  setWindowClosePrompt,
} from "../../../../sdk/system/windows/internal/window-policy-state.ts";
import { writeFile } from "node:fs/promises";
import { list as listFiles } from "../../../../sdk/system/files.ts";
import { promptDialog } from "../../../../sdk/system/dialog.ts";
import type { StandaloneAppSpec } from "../../../../shell/platforms/macos-app/window.ts";
import { presentPackage } from "../../../../shell/platforms/macos-app/presentation.ts";
import { createNativeStorage } from "../../storage.ts";
import type { AppPackage } from "./package.ts";
import { writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";
import {
  appBindings,
  loadBindings,
  reachedBindings,
  SERVICE_BINDINGS,
} from "./service-bindings.ts";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";

// The macOS app root is the Mac's: its external links, panels and windows
// are macOS realizations, so these sessions run only on a Mac.
const onMac = process.platform === "darwin";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A packaged app (Glyphs unless named) presented over a recording native
 *  app. */
/** Files the birthless sessions' volume holds: opened in all, open now, at
 *  most at once. */
const holds = { opened: 0, open: 0, most: 0 };
async function session(
  observe?: StandaloneAppSpec["observe"],
  app = "glyphs",
  options: {
    trash?: boolean;
    /** Documents (in the home's Documents) macOS hands the app as it
     *  launches: a double-click on one while the app is not running. A
     *  null text names one that is not there. */
    launchWith?: Record<string, string | null>;
    /** The optional bindings it is given (the build's choice when absent). */
    bindings?: readonly SingleAppBinding[];
    /** Volumes that report no birth times. */
    birthless?: boolean;
    /** What every file panel answers (a Save panel's chosen path), given
     *  the session's home. */
    panelAnswer?: (home: string) => string;
  } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-native-windows-")));
  const home = join(root, "home");
  await mkdir(join(home, "Documents"), { recursive: true });
  await mkdir(join(root, "profile"));
  const path = join(root, "package.ts");
  await writeAppPackage(app, path);
  const { appPackage } = (await import(pathToFileURL(path).href)) as { appPackage: AppPackage };
  const storage = createNativeStorage(join(root, "profile"));
  const releaseStorage = bindStorageHost(storage);
  const base = bunRealFileOperations(() => Promise.resolve(null));
  const strip = <T extends { createdAt?: number }>(stat: T): T => {
    const { createdAt: _c, ...rest } = stat;
    return rest as T;
  };
  const ops = options.birthless
    ? {
        ...base,
        stat: async (p: string) => {
          const st = await base.stat(p);
          return st && strip(st);
        },
        list: async (p: string) =>
          (await base.list(p)).map((item) => ({ ...item, stat: strip(item.stat) })),
        hold: async (p: string) => {
          const h = await base.hold?.(p);
          if (!h) return null;
          holds.opened += 1;
          holds.open += 1;
          holds.most = Math.max(holds.most, holds.open);
          return {
            stat: () => {
              const st = h.stat();
              return st && strip(st);
            },
            close: () => {
              holds.open -= 1;
              h.close();
            },
          };
        },
      }
    : base;
  const releaseFiles = bindRealFileOperations({ ...ops, homeDirectory: () => home });
  const recorded = recordingNativeApp(kit);
  for (const [name, text] of Object.entries(options.launchWith ?? {})) {
    const document = join(home, "Documents", name);
    if (text !== null) await writeFile(document, text);
    recorded.push(null, 35, {}, document);
  }
  const panels: NativeFilePanels & { windowHandle(): number } = {
    openFilePanel() {
      if (options.panelAnswer === undefined) throw new Error("No file panel in this test");
    },
    filePanelStatus: () =>
      options.panelAnswer === undefined
        ? { state: "cancelled" }
        : { state: "picked", paths: [options.panelAnswer(home)] },
    cancelFilePanel: () => false,
    // The Trash, a folder of the test's own (when the test asks for one).
    trash: (path: string) => {
      if (!options.trash) throw new Error("No trash in this test");
      const to = join(root, "Trash", basename(path));
      mkdirSync(dirname(to), { recursive: true });
      renameSync(path, to);
      return to;
    },
    windowHandle: () => 0,
  };
  // Only the members the presentation reads: its kit, its app and the panels.
  const native = { kit, createApp: () => recorded.app, ...panels } as unknown as ReturnType<
    typeof createNativeSkiaFromBindings
  > &
    NativeFilePanels;
  const readAsset = async (asset: string) => {
    const bytes = await readFile(resolve(repository, asset));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  };
  let returned = false;
  const running = presentPackage(
    appPackage,
    native,
    { engine: wasmYogaEngine, threaded: false },
    readAsset,
    { appDataRoot: join(root, "support"), closed: { yore: [] } },
    // As the Bun build gives them: with its native library.
    (options.bindings ?? (await appBindings(app))).map(
      (bind): SingleAppBinding =>
        (host) =>
          bind({ ...host, ffiLibrary: join(root, "libyore-skia.dylib") }),
    ),
    observe,
  ).then(() => {
    returned = true;
  });
  return {
    home,
    /** The files in the app's Drafts folder. */
    drafts: () => {
      const folder = join(root, "support", app, "Drafts");
      return existsSync(folder) ? readdirSync(folder) : [];
    },
    trashed: () => (existsSync(join(root, "Trash")) ? readdirSync(join(root, "Trash")) : []),
    recorded,
    running,
    returned: () => returned,
    async dispose() {
      releaseFiles();
      releaseStorage();
      storage.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

/** Quits the app as the Dock's Close does, and waits for it to end. */
async function quit(s: Awaited<ReturnType<typeof session>>) {
  const os = s.recorded.windows[0];
  if (!os) throw new Error("no OS window");
  s.recorded.push(os, 1);
  s.recorded.push(null, 1);
  await until(() => s.returned(), "the app to quit");
  await s.running;
}

test.skipIf(!onMac)(
  "an app whose launch fails ends with that failure, never a quiet exit",
  async () => {
    // Amp starts its visualizer's painter worker as its window is built.
    // When that fails, the runtime rolls the launch back, which ends the
    // session before the run loop looks again: the app once exited 0 there
    // with nothing said.
    const create = painterWorkers.create.bind(painterWorkers);
    painterWorkers.create = () => {
      throw new Error("no painter worker in this test");
    };
    try {
      const s = await session(undefined, "amp");
      try {
        const failure = await s.running.then(
          () => "",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        expect(failure).toBe("no painter worker in this test");
      } finally {
        await s.dispose();
      }
    } finally {
      painterWorkers.create = create;
    }
  },
  30_000,
);

test.skipIf(!onMac)(
  "closing the packaged app's last window from the OS quits it",
  async () => {
    const s = await session();
    try {
      await until(
        () => s.recorded.windows.some((window) => window.ops.includes("show")),
        "the Glyphs window to show",
      );
      const [window] = appWindows("glyphs");
      if (!window) throw new Error("Glyphs opened no window");
      expect(s.recorded.windows).toHaveLength(1);
      const os = s.recorded.windows[0];
      if (!os) throw new Error("no OS window");
      expect(os.options).toMatchObject({ borderless: true });
      expect(os.title).toBe(window.label());
      expect(Math.ceil(window.frame().width)).toBe(os.rect.width);
      expect(windowSystem(window).frameState().visible).toBe(true);

      // The Dock's Close: SDL reports the window's close request, then the
      // app's quit. The window closes as its close box would, which quits
      // the app (its last window), and the presentation returns.
      await quit(s);
      expect(window.lifecycle).toBe("disposed");
      expect(os.disposed).toBe(true);
    } finally {
      await s.dispose();
    }
  },
  30_000,
);

test.skipIf(!onMac)(
  "a clicked link goes through the link opener the app's Link brought in",
  async () => {
    const s = await session();
    try {
      await until(
        () => s.recorded.windows.some((window) => window.ops.includes("show")),
        "the Glyphs window to show",
      );
      const [window] = appWindows("glyphs");
      const environment = window ? mountedEnvironmentOf(window) : null;
      if (!environment) throw new Error("no environment");
      // A link nobody handles opens through the environment's link service:
      // the binding sends an address that is not a web page to the URL
      // registry, which says that no app opens it.
      environment.services.links.open("nosuchscheme:thing");
      await until(
        () => s.recorded.windows.some((each) => each.title === "Can’t open" && !each.disposed),
        "the URL registry's alert",
      );
      const alert = s.recorded.windows.find((each) => each.title === "Can’t open");
      if (!alert) throw new Error("no alert window");
      s.recorded.focus(alert);
      s.recorded.push(alert, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
      s.recorded.push(alert, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
      await until(() => alert.disposed, "the alert to close");
      await quit(s);
    } finally {
      await s.dispose();
    }
  },
  30_000,
);

test.skipIf(!onMac)(
  "macOS switching to dark mode repaints the packaged app dark on the next pump",
  async () => {
    const seen: { view: Parameters<NonNullable<StandaloneAppSpec["observe"]>>[0] | null } = {
      view: null,
    };
    const s = await session((observed) => {
      seen.view = observed;
    });
    try {
      await until(
        () => s.recorded.windows.some((window) => window.ops.includes("show")),
        "the Glyphs window to show",
      );
      const [window] = appWindows("glyphs");
      if (!window) throw new Error("Glyphs opened no window");
      const environment = mountedEnvironmentOf(window);
      const observed = seen.view;
      if (!environment || !observed) throw new Error("no environment");
      const os = s.recorded.windows[0];
      if (!os) throw new Error("no OS window");
      /** The window's mean luminance over a grid of its pixels. */
      const luminance = () => {
        const surface = observed.surfaceOf(window);
        const image = surface.makeImageSnapshot();
        try {
          let total = 0;
          let count = 0;
          for (let y = 4; y < surface.height() - 4; y += 16)
            for (let x = 4; x < surface.width() - 4; x += 16) {
              const data = image.readPixels(x, y, {
                width: 1,
                height: 1,
                colorType: kit.ColorType.RGBA_8888,
                alphaType: kit.AlphaType.Unpremul,
                colorSpace: kit.ColorSpace.SRGB,
              });
              if (!(data instanceof Uint8Array)) throw new Error("no pixels");
              total += 0.2126 * (data[0] ?? 0) + 0.7152 * (data[1] ?? 0) + 0.0722 * (data[2] ?? 0);
              count++;
            }
          return total / count;
        } finally {
          image.delete();
        }
      };
      await until(() => os.presents > 0, "the first frame");
      expect(environment.services.preferences.read().colorScheme).toBe("light");
      const light = luminance();

      // macOS goes dark (and stops reducing motion): the next pump reads it.
      s.recorded.appStatus.dark = true;
      s.recorded.appStatus.reducedMotion = false;
      await until(
        () => environment.services.preferences.read().colorScheme === "dark",
        "the dark colour scheme",
      );
      expect(environment.services.preferences.read().reducedMotion).toBe(false);
      const presents = os.presents;
      await until(() => os.presents > presents && luminance() < light - 40, "a dark frame");

      // With motion on, a menu still opens in its own window and closes.
      openContextMenu(
        20,
        40,
        new Menu("Context").add(new Menu("One")).add(new Menu("Two")),
        environment,
      );
      await until(
        () => s.recorded.windows.some((each) => each.options.kind === "menu" && each.onScreen),
        "the menu's window",
      );
      const menu = s.recorded.windows.find((each) => each.options.kind === "menu");
      if (!menu) throw new Error("no menu window");
      s.recorded.push(menu, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
      await until(() => menu.disposed, "the menu to close");
      await quit(s);
    } finally {
      await s.dispose();
    }
  },
  30_000,
);

test.skipIf(!onMac)(
  "the cursor under the pointer is shown through the app's own SDL",
  async () => {
    const s = await session();
    try {
      await until(
        () => s.recorded.windows.some((window) => window.ops.includes("show")),
        "the Glyphs window to show",
      );
      const os = s.recorded.windows[0];
      if (!os) throw new Error("no OS window");
      await until(() => os.presents > 0, "the first frame");
      // A glyph tile is a pointer (SDL_SYSTEM_CURSOR_POINTER, 11).
      s.recorded.push(os, 2, { 2: 400, 3: 300, 8: 0 });
      await until(() => s.recorded.cursors.length > 0, "a cursor");
      expect(s.recorded.cursors.at(-1)).toEqual({ type: "system", id: 11 });
      // The sidebar's empty space below its rows: the arrow (0).
      s.recorded.push(os, 2, { 2: 60, 3: 480, 8: 0 });
      await until(
        () =>
          JSON.stringify(s.recorded.cursors.at(-1)) === JSON.stringify({ type: "system", id: 0 }),
        "the arrow",
      );
      await quit(s);
    } finally {
      await s.dispose();
    }
  },
  30_000,
);

test.skipIf(!onMac)(
  "⌘Q quits the packaged app through its runtime, though its window only hides on close",
  async () => {
    const s = await session();
    try {
      await until(
        () => s.recorded.windows.some((window) => window.ops.includes("show")),
        "the Glyphs window to show",
      );
      const [window] = appWindows("glyphs");
      if (!window) throw new Error("Glyphs opened no window");
      // A tray app's window: its close (the close box, the Dock's Close)
      // keeps the app running, the window put away.
      setWindowCloseAction(window, () => {});
      // ⌘Q (or the Dock's Quit): SDL's app-wide quit, no window's close.
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
      expect(window.lifecycle).toBe("disposed");
    } finally {
      await s.dispose();
    }
  },
  30_000,
);

/** Text's windows, none until its runtime is up. */
function textWindows() {
  try {
    return appWindows("text");
  } catch {
    return [];
  }
}

test.skipIf(!onMac)(
  "a file macOS opens with the packaged app opens in a window of its own",
  async () => {
    const s = await session(undefined, "text");
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      const path = join(s.home, "Documents", "letter.txt");
      await writeFile(path, "Dear Yore,\n");
      // Finder's double-click, or a drop on the Dock icon: SDL's opened file.
      s.recorded.push(null, 35, {}, path);
      await until(() => textWindows().length === 2, "the document's window");
      expect(textWindows().some((win) => win.label().includes("letter"))).toBe(true);
      // A drop on a window where nothing takes files opens the file too.
      const other = join(s.home, "Documents", "other.txt");
      await writeFile(other, "Other\n");
      const os = s.recorded.windows.find((each) => !each.disposed && each.onScreen);
      if (!os) throw new Error("no OS window");
      s.recorded.push(os, 13);
      s.recorded.push(os, 15, { 2: 4, 3: 4 }, other);
      s.recorded.push(os, 16, { 2: 4, 3: 4 });
      await until(() => textWindows().length === 3, "the dropped file's window");
      for (const win of textWindows()) setWindowClosePrompt(win, () => Promise.resolve(true));
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "a logout asks each unsaved window in turn; a Cancel stops it and is the answer",
  async () => {
    const s = await session(undefined, "text");
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      for (const name of ["one.txt", "two.txt"]) {
        const path = join(s.home, "Documents", name);
        await writeFile(path, name + "\n");
        s.recorded.push(null, 35, {}, path);
      }
      await until(() => textWindows().length === 3, "the documents' windows");
      const windows = textWindows();
      const asked: number[] = [];
      let refuse = 1;
      windows.forEach((win, index) => {
        setWindowClosePrompt(win, () => {
          asked.push(index);
          return Promise.resolve(index !== refuse);
        });
      });
      // A logout: the quit Apple Event, waiting for the app's answer. The first
      // window closes, the second's prompt is cancelled, the third is never
      // asked; the logout is told no and the app keeps running.
      s.recorded.push(null, 37);
      await until(() => s.recorded.terminateReplies.length === 1, "the answer");
      expect(s.recorded.terminateReplies).toEqual([false]);
      expect(asked).toEqual([0, 1]);
      await until(() => windows[0]?.lifecycle === "disposed", "the first window to close");
      expect(windows.map((win) => win.lifecycle)).toEqual(["disposed", "mounted", "mounted"]);
      expect(s.returned()).toBe(false);

      // Asked again with nothing refused: every window closes, the logout
      // is told yes, and the app quits.
      refuse = -1;
      s.recorded.push(null, 37);
      await until(() => s.returned(), "the app to quit");
      await s.running;
      expect(s.recorded.terminateReplies).toEqual([false, true]);
      expect(asked).toEqual([0, 1, 1, 2]);
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "the menu bar is the focused window's commands, and its Undo undoes the document's typing",
  async () => {
    const s = await session(undefined, "text");
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      await until(
        () => s.recorded.windows.some((each) => !each.disposed && each.onScreen),
        "Text's window on screen",
      );
      const os = s.recorded.windows.find((each) => !each.disposed && each.onScreen);
      if (!os) throw new Error("no OS window");
      const bar = () => {
        const last = s.recorded.menus.at(-1);
        if (!last) throw new Error("no menu bar pushed");
        return JSON.parse(last) as MenuBarDescription;
      };
      const items = (title: string) =>
        bar().menus.find((menu) => menu.title === title)?.items ?? [];
      await until(() => bar().menus.some((menu) => menu.title === "File"), "Text's menu bar");
      const titles = bar().menus.map((menu) => menu.title);
      expect(titles.slice(0, 3)).toEqual(["File", "Edit", "View"]);
      expect(titles.slice(-2)).toEqual(["Window", "Help"]);
      expect(bar().menus.find((menu) => menu.title === "Edit")?.role).toBe("edit");
      expect(items("View").some((item) => item.label === "Word Wrap")).toBe(true);
      expect(items("File").some((item) => item.id === "doc.save")).toBe(true);
      expect(items("Window").find((item) => item.id === "window.close")?.shortcut).toBe("mod+w");

      // Typing in the document enables the menu bar's Undo; choosing it
      // undoes the typing, and Undo goes grey again.
      await until(() => os.presents > 0, "the first frame");
      await Bun.sleep(500);
      s.recorded.focus(os);
      await Bun.sleep(200);
      const undo = () => items("Edit").find((item) => item.id === "edit.undo");
      expect(undo()?.enabled).toBe(false);
      s.recorded.push(os, 8, {}, "hello");
      await until(() => undo()?.enabled === true, "Undo to be enabled");
      // A sheet over the document has the keys: the bar is no longer the
      // document's, and an Undo chosen meanwhile undoes nothing behind it.
      const [doc] = textWindows();
      if (!doc) throw new Error("no Text window");
      const answer = promptDialog("Name?", { title: "Sheet", parent: doc });
      await until(() => undo() === undefined, "the document's Undo to leave the bar");
      s.recorded.push(null, 38, {}, "edit.undo");
      const sheet = s.recorded.windows.find((each) => each.title === "Sheet" && !each.disposed);
      if (!sheet) throw new Error("no sheet window");
      // The OS gives the document's window the keyboard (a click on it): the
      // sheet still has the keys, so the bar stays without the document's.
      s.recorded.focus(os);
      await Bun.sleep(300);
      expect(undo()).toBeUndefined();
      s.recorded.push(null, 38, {}, "edit.undo");
      await Bun.sleep(100);
      s.recorded.focus(sheet);
      s.recorded.push(sheet, 6, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
      s.recorded.push(sheet, 7, { 6: 27, 7: 41, 8: 0, 9: 0, 13: 0, 14: 0 });
      expect(await answer).toBeNull();
      await until(() => undo() !== undefined, "the document's bar again");
      expect(undo()?.enabled).toBe(true);

      s.recorded.push(null, 38, {}, "edit.undo");
      await until(() => undo()?.enabled === false, "the typing to be undone");

      // The edited draft would be saved as it closes; this test quits without.
      for (const each of textWindows()) {
        setWindowClosePrompt(each, () => Promise.resolve(true));
        setWindowCloseAction(each, () => {});
      }
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "the menu bar's Copy is enabled for a selection while the clipboard is bound, and copies it",
  async () => {
    const reached = await reachedBindings("apps/text/manifest.ts", SERVICE_BINDINGS);
    expect(reached.some((row) => row.binding.endsWith("/clipboard.ts"))).toBe(true);
    const withoutClipboard = await loadBindings(
      reached.filter((row) => !row.binding.endsWith("/clipboard.ts")),
    );
    for (const bound of [true, false]) {
      const s = await session(undefined, "text", bound ? {} : { bindings: withoutClipboard });
      try {
        await until(() => textWindows().length === 1, "Text's first window");
        await until(
          () => s.recorded.windows.some((each) => !each.disposed && each.onScreen),
          "Text's window on screen",
        );
        const os = s.recorded.windows.find((each) => !each.disposed && each.onScreen);
        if (!os) throw new Error("no OS window");
        await until(() => os.presents > 0, "the first frame");
        await until(
          () => menuItems(s, "Edit").some((item) => item.id === "edit.copy"),
          "Edit ▸ Copy in the menu bar",
        );
        await Bun.sleep(500);
        s.recorded.focus(os);
        await Bun.sleep(200);
        const copy = () => menuItems(s, "Edit").find((item) => item.id === "edit.copy");
        s.recorded.push(os, 8, {}, "hello");
        s.recorded.push(null, 38, {}, "edit.select-all");
        if (bound) {
          await until(() => copy()?.enabled === true, "Copy to be enabled");
          s.recorded.push(null, 38, {}, "edit.copy");
          await until(() => s.recorded.clipboard.text === "hello", "the copy on the clipboard");
        } else {
          // Without a clipboard a command cannot reach, Copy is not offered.
          await Bun.sleep(500);
          expect(copy()?.enabled).toBe(false);
        }
        for (const each of textWindows()) {
          setWindowClosePrompt(each, () => Promise.resolve(true));
          setWindowCloseAction(each, () => {});
        }
        s.recorded.push(null, 1);
        await until(() => s.returned(), "the app to quit");
        await s.running;
      } finally {
        await s.dispose();
      }
    }
  },
  90_000,
);

test.skipIf(!onMac)(
  "a DockLayout's Float opens a tool window of the app's own",
  async () => {
    const s = await session(undefined, "text");
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      const [doc] = textWindows();
      const environment = doc ? mountedEnvironmentOf(doc) : null;
      if (!doc || !environment) throw new Error("no Text window");
      const host = hostServicesOf(environment).dockFloat;
      expect(host?.available()).toBe(true);
      const shown = s.recorded.windows.filter((each) => !each.disposed).length;
      const float = await host?.open({
        owner: doc,
        panel: "probe",
        title: "Floating Probe",
        rect: { x: 40, y: 40, width: 200, height: 160 },
        onClose: () => {},
      });
      if (!float) throw new Error("no float");
      await until(
        () =>
          s.recorded.windows.some((each) => each.title === "Floating Probe" && !each.disposed) &&
          s.recorded.windows.filter((each) => !each.disposed).length > shown,
        "the tool window's OS window",
      );
      host?.close(float);
      for (const each of textWindows()) {
        setWindowClosePrompt(each, () => Promise.resolve(true));
        setWindowCloseAction(each, () => {});
      }
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "a logout the app quits for is allowed, though the app takes several ticks to finish quitting",
  async () => {
    const s = await session(undefined, "text");
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      for (const win of textWindows()) setWindowClosePrompt(win, () => Promise.resolve(true));
      // Something the app owns takes a while to wind down (a save, a worker,
      // a stream): far longer than one turn of the run loop.
      getProc("text").registerTeardown(() => Bun.sleep(400));
      s.recorded.push(null, 37);
      await until(() => s.returned(), "the app to quit");
      await s.running;
      expect(s.recorded.terminateReplies).toEqual([true]);
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

/** The menu bar's pushed items of `title`. */
function menuItems(s: Awaited<ReturnType<typeof session>>, title: string) {
  const last = s.recorded.menus.at(-1);
  if (!last) return [];
  return (
    (JSON.parse(last) as MenuBarDescription).menus.find((menu) => menu.title === title)?.items ?? []
  );
}

/** Types into the newest Text window once its editor takes text. */
async function typeIntoNewest(s: Awaited<ReturnType<typeof session>>) {
  const win = textWindows().at(-1);
  if (!win) throw new Error("no Text window");
  await until(
    () => s.recorded.windows.some((each) => each.title === win.label() && !each.disposed),
    "the Draft's OS window",
  );
  const os = s.recorded.windows.find((each) => each.title === win.label() && !each.disposed);
  if (!os) throw new Error("no OS window for " + win.label());
  await until(() => os.presents > 0, "the first frame");
  await until(
    () => windowSystem(win).frameState().active && os.textInputActive,
    "the Draft's editor to take text",
  );
  await Bun.sleep(200);
  s.recorded.push(os, 8, {}, "hello");
  await Bun.sleep(300);
}

/** Two edited Drafts in Text: the launch's, and one from File ▸ New, each
 *  typed into while it is the key window. */
async function twoEditedDrafts(s: Awaited<ReturnType<typeof session>>) {
  await until(() => textWindows().length === 1, "Text's first window");
  await typeIntoNewest(s);
  await until(
    () => menuItems(s, "File").some((item) => item.id === "doc.new"),
    "File ▸ New in the menu bar",
  );
  s.recorded.push(null, 38, {}, "doc.new");
  await until(() => textWindows().length === 2, "the second Draft");
  await typeIntoNewest(s);
}

/** The `count`th sheet titled `title`, once it shows, focused. */
async function promptTitled(s: Awaited<ReturnType<typeof session>>, title: string, count: number) {
  await until(
    () => s.recorded.windows.filter((w) => w.title === title).length === count,
    `${title} prompt ${String(count)}`,
  );
  const sheet = s.recorded.windows.filter((w) => w.title === title).at(-1);
  if (!sheet || sheet.disposed) throw new Error(`no ${title} prompt`);
  s.recorded.focus(sheet);
  await Bun.sleep(100);
  return sheet;
}

/** The Save Draft sheet the quit has up, once it shows. */
async function closeDraftPrompt(s: Awaited<ReturnType<typeof session>>, count: number) {
  await until(
    () => s.recorded.windows.filter((w) => w.title === "Save Draft").length === count,
    `Save Draft prompt ${String(count)}`,
  );
  const sheet = s.recorded.windows.filter((w) => w.title === "Save Draft").at(-1);
  if (!sheet || sheet.disposed) throw new Error("no Save Draft prompt");
  s.recorded.focus(sheet);
  await Bun.sleep(100);
  return sheet;
}

/** Presses a key in an OS window (its SDL key code and scancode). */
function press(
  s: Awaited<ReturnType<typeof session>>,
  os: Parameters<typeof s.recorded.push>[0],
  key: number,
  scancode: number,
) {
  const values = { 6: key, 7: scancode, 8: 0, 9: 0, 13: 0, 14: 0 };
  s.recorded.push(os, 6, values);
  s.recorded.push(os, 7, values);
}
const TAB = [9, 43] as const;
const SPACE = [32, 44] as const;
const ESCAPE = [27, 41] as const;

/** Presses the button that gives the work up. The keys start at the default,
 *  the last one, which keeps it: Tab goes on to the first. */
function pressDiscard(
  s: Awaited<ReturnType<typeof session>>,
  sheet: Awaited<ReturnType<typeof closeDraftPrompt>>,
) {
  press(s, sheet, ...TAB);
  press(s, sheet, ...SPACE);
}

test.skipIf(!onMac)(
  "⌘Q with two edited Drafts asks each through the real prompt; Cancel on the second stops the quit",
  async () => {
    const s = await session(undefined, "text", { trash: true });
    try {
      await twoEditedDrafts(s);
      const [first, second] = textWindows();
      // ⌘Q. The first Draft's own prompt: Delete.
      s.recorded.push(null, 1);
      pressDiscard(s, await closeDraftPrompt(s, 1));
      await until(() => first?.lifecycle === "disposed", "the first Draft to close");
      expect(s.trashed()).toHaveLength(1);
      // The second's: Cancel (Escape). The quit stops; the second stays.
      press(s, await closeDraftPrompt(s, 2), ...ESCAPE);
      await until(
        () => s.recorded.windows.filter((w) => w.title === "Save Draft").every((w) => w.disposed),
        "the prompt to go",
      );
      await Bun.sleep(500);
      expect(second?.lifecycle).toBe("mounted");
      expect(s.returned()).toBe(false);
      expect(s.trashed()).toHaveLength(1);

      // Asked again and answered Delete: the app quits.
      s.recorded.push(null, 1);
      pressDiscard(s, await closeDraftPrompt(s, 3));
      await until(() => s.returned(), "the app to quit");
      await s.running;
      expect(s.trashed()).toHaveLength(2);
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "a logout with two edited Drafts cancelled at the first prompt keeps both, and is told no",
  async () => {
    const s = await session(undefined, "text", { trash: true });
    try {
      await twoEditedDrafts(s);
      const windows = textWindows();
      s.recorded.push(null, 37);
      press(s, await closeDraftPrompt(s, 1), ...ESCAPE);
      await until(() => s.recorded.terminateReplies.length === 1, "the answer");
      expect(s.recorded.terminateReplies).toEqual([false]);
      expect(windows.map((win) => win.lifecycle)).toEqual(["mounted", "mounted"]);
      expect(s.recorded.windows.filter((w) => w.title === "Save Draft")).toHaveLength(1);
      expect(s.trashed()).toEqual([]);
      for (const win of textWindows()) setWindowClosePrompt(win, () => Promise.resolve(true));
      for (const win of textWindows()) setWindowCloseAction(win, () => {});
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "a quit that fails (the Draft could not go to the Trash) says so, and the app keeps running",
  async () => {
    const s = await session(undefined, "text");
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      await typeIntoNewest(s);
      const [draft] = textWindows();
      const notices = spyOn(notifications, "notify");
      try {
        s.recorded.push(null, 1);
        pressDiscard(s, await closeDraftPrompt(s, 1));
        await until(() => notices.mock.calls.length > 0, "the failure to be shown");
        expect(String(notices.mock.calls[0]?.[0])).toContain("Could not quit");
        expect(String(notices.mock.calls[0]?.[0])).toContain("No trash in this test");
      } finally {
        notices.mockRestore();
      }
      expect(draft?.lifecycle).toBe("mounted");
      expect(s.returned()).toBe(false);
      for (const win of textWindows()) setWindowClosePrompt(win, () => Promise.resolve(true));
      for (const win of textWindows()) setWindowCloseAction(win, () => {});
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "launched from a document, the packaged app opens that document and no empty Draft",
  async () => {
    const s = await session(undefined, "text", { launchWith: { "letter.txt": "Dear Yore,\n" } });
    try {
      await until(() => textWindows().length >= 1, "Text's first window");
      await until(
        () => s.recorded.windows.some((each) => each.onScreen && !each.disposed),
        "a window on screen",
      );
      await Bun.sleep(1000);
      expect(textWindows()).toHaveLength(1);
      expect(textWindows()[0]?.label()).toContain("letter");
      expect(s.drafts()).toEqual([]);
      for (const win of textWindows()) setWindowClosePrompt(win, () => Promise.resolve(true));
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "launched from a document that will not open, the packaged app opens as it does by itself",
  async () => {
    const drawn = spyOn(drawnNotices, "show");
    const s = await session(undefined, "text", { launchWith: { "gone.txt": null } });
    try {
      await until(() => textWindows().length === 1, "Text's first window");
      // The user is told, in that window: there was none when the file failed.
      await until(() => drawn.mock.calls.length > 0, "the notice");
      expect(drawn.mock.calls).toHaveLength(1);
      expect(drawn.mock.calls[0]?.[0]).toContain("gone.txt” is not there");
      expect(textWindows()[0]?.label()).toBe("Draft");
      expect(s.drafts()).toHaveLength(1);
      for (const win of textWindows()) setWindowClosePrompt(win, () => Promise.resolve(true));
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      drawn.mockRestore();
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "another app's atomic save of an open document: the edits stay, the user is told once, and Save a Copy keeps them",
  async () => {
    const docs = "Documents";
    const s = await session(undefined, "text", {
      launchWith: { "letter.txt": "Dear Yore,\n" },
      panelAnswer: (home) => join(home, "Documents", "rescued.txt"),
    });
    const doc = join(s.home, docs, "letter.txt");
    const copy = join(s.home, docs, "rescued.txt");
    const notices = spyOn(notifications, "notify");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      await until(() => textWindows().length >= 1, "Text's first window");
      const win = textWindows()[0];
      if (!win) throw new Error("no window");
      // TextEdit-style: a new file renamed over the document while it is open.
      const temp = join(s.home, docs, ".theirs");
      await writeFile(temp, "THEIRS\n");
      renameSync(temp, doc);
      await typeIntoNewest(s);
      await until(() => notices.mock.calls.length > 0, "the failed save to be shown");
      const [text, options, onAction] = notices.mock.calls[0] ?? [];
      expect(String(text)).toContain("not saved");
      expect(String(text)).toContain("Save a Copy");
      expect(options?.actions).toEqual(["Save a Copy…"]);
      expect(options?.timeout).toBe(0);
      // The other app's save stands; the window and its edits stay, marked
      // unsaved; another failed save says nothing new.
      expect(await readFile(doc, "utf8")).toBe("THEIRS\n");
      expect(textWindows()).toHaveLength(1);
      expect(windowSystem(win).frameState().visible).toBe(true);
      expect(windowSystem(win).frameState().unsaved).toBe(true);
      await typeIntoNewest(s);
      await Bun.sleep(1000);
      expect(notices.mock.calls).toHaveLength(1);
      // Save a Copy writes the edited text to the path the Save panel gives.
      onAction?.("Save a Copy…");
      await until(() => existsSync(copy), "the copy");
      expect(await readFile(copy, "utf8")).toBe("hellohelloDear Yore,\n");
      expect(await readFile(doc, "utf8")).toBe("THEIRS\n");
      // Quitting asks before losing the edits; Cancel keeps the window.
      s.recorded.push(null, 1);
      press(s, await promptTitled(s, "Unsaved Changes", 1), ...ESCAPE);
      await Bun.sleep(500);
      expect(s.returned()).toBe(false);
      expect(textWindows()).toHaveLength(1);
      s.recorded.push(null, 1);
      pressDiscard(s, await promptTitled(s, "Unsaved Changes", 2));
      await until(() => s.returned(), "the app to quit");
      await s.running;
      expect(await readFile(doc, "utf8")).toBe("THEIRS\n");
    } finally {
      notices.mockRestore();
      errors.mockRestore();
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "with no birth times, listing a folder of 200 files holds none, and the open document still saves",
  async () => {
    const s = await session(undefined, "text", {
      launchWith: { "letter.txt": "Dear Yore,\n" },
      birthless: true,
    });
    const doc = join(s.home, "Documents", "letter.txt");
    try {
      await until(() => textWindows().length >= 1, "Text's first window");
      const many = join(s.home, "Documents", "Many");
      await mkdir(many);
      for (let n = 0; n < 200; n++) await writeFile(join(many, `${String(n)}.txt`), String(n));
      const opened = holds.opened;
      expect(await listFiles(many)).toHaveLength(200);
      expect(holds.opened).toBe(opened);
      expect(holds.most).toBeLessThanOrEqual(2);
      await typeIntoNewest(s);
      await until(() => readFileSync(doc, "utf8").includes("hello"), "the typing to be saved");
      for (const w of textWindows()) setWindowClosePrompt(w, () => Promise.resolve(true));
      s.recorded.push(null, 1);
      await until(() => s.returned(), "the app to quit");
      await s.running;
    } finally {
      await s.dispose();
    }
  },
  60_000,
);

test.skipIf(!onMac)(
  "Settings' Packages installs a disc through Setup into real files, and removes it",
  async () => {
    const carried = await reachedBindings(
      ["apps/settings-packages/manifest.ts", "apps/installer/manifest.ts"],
      SERVICE_BINDINGS,
    );
    const s = await session(undefined, "settings-packages", {
      trash: true,
      // Thumbnails are drawn by the native library, which no test loads.
      bindings: await loadBindings(
        carried.filter(({ binding }) => !binding.endsWith("/thumbnails.ts")),
      ),
    });
    const disc = new Uint8Array(
      await readFile(resolve(repository, "test-fixtures/sample-disc.iso")),
    );
    const fetched = spyOn(globalThis, "fetch").mockImplementation(((url: string | URL) =>
      Promise.resolve(
        String(url).endsWith("/sample/1.iso")
          ? new Response(disc, { headers: { "content-length": String(disc.length) } })
          : new Response(null, { status: 404 }),
      )) as typeof fetch);
    try {
      await until(
        () => s.recorded.windows.some((window) => window.ops.includes("show")),
        "the Packages window",
      );
      const sample = async () => (await packages()).find(({ id }) => id === "sample");
      expect(await sample()).toMatchObject({ state: "missing" });

      const installed = install("sample");
      const press = async (label: string) => {
        const button = () => {
          const [setup] = appWindows("installer");
          return setup
            ? descendants(setup).find(
                (each): each is Button =>
                  each instanceof Button &&
                  each.getText() === label &&
                  each.isEnabled() &&
                  each.measure().width > 0,
              )
            : undefined;
        };
        await until(() => button() !== undefined, `Setup's ${label}`);
        const found = button();
        const os = s.recorded.windows.find(
          (each) => each.title.includes("Setup") && !each.disposed,
        );
        if (!found || !os) throw new Error("no Setup window");
        const at = found.measure();
        const point = { 2: at.left + at.width / 2, 3: at.top + at.height / 2, 8: 0 };
        s.recorded.push(os, 2, point);
        s.recorded.push(os, 3, { ...point, 4: 1 });
        s.recorded.push(os, 4, { ...point, 4: 1 });
        await Bun.sleep(50);
      };
      await press("Install");
      await press("Finish");
      expect(await installed).toBe(true);
      expect(await sample()).toMatchObject({ state: "current", installedVersion: "1" });
      expect((await listFiles("/Discs/Sample Disc")).length).toBeGreaterThan(0);

      expect(await remove("sample")).toBe(true);
      expect(await sample()).toMatchObject({ state: "missing" });
      expect(s.trashed()).toEqual(["sample.iso"]);
      await quit(s);
    } finally {
      fetched.mockRestore();
      await s.dispose();
    }
  },
  60_000,
);
