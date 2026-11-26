// The macOS app's presentation with every window an OS window of its own:
// the packaged app runs through the native window host over a recording
// native app (no window server), and closing its last window from the OS
// (the Dock, ⌘W) quits it through the app runtime, as its close box would.

import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { bindRealFileOperations } from "../../../../sdk/platform/real-files.ts";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import type { NativeFilePanels } from "../../../../sdk/platform/native/macos/file-panels.ts";
import { recordingNativeApp } from "../../../../sdk/platform/native/window-host/recording-native-app.ts";
import type { createNativeSkiaFromBindings } from "../../../../sdk/platform/native/skia/objects.ts";
import { wasmYogaEngine } from "../../../../sdk/platform/renderer/yoga-wasm-engine.ts";
import { appWindows } from "../../../../sdk/system/apps.ts";
import { windowSystem } from "../../../../sdk/gui/internal/window-system.ts";
import { presentPackage } from "../../../../shell/platforms/macos-app/presentation.ts";
import { createNativeStorage } from "../../storage.ts";
import type { AppPackage } from "./package.ts";
import { writeAppPackage } from "./build-app.ts";
import { repository } from "./build.ts";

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

test("closing the packaged app's last window from the OS quits it", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-native-windows-")));
  const home = join(root, "home");
  await mkdir(join(home, "Documents"), { recursive: true });
  await mkdir(join(root, "profile"));
  const path = join(root, "package.ts");
  await writeAppPackage("glyphs", path);
  const { appPackage } = (await import(pathToFileURL(path).href)) as { appPackage: AppPackage };
  const storage = createNativeStorage(join(root, "profile"));
  const releaseStorage = bindStorageHost(storage);
  const ops = bunRealFileOperations(() => Promise.resolve(null));
  const releaseFiles = bindRealFileOperations({ ...ops, homeDirectory: () => home });
  const recorded = recordingNativeApp(kit);
  const panels: NativeFilePanels & { windowHandle(): number } = {
    openFilePanel() {
      throw new Error("No file panel in this test");
    },
    filePanelStatus: () => ({ state: "cancelled" }),
    cancelFilePanel: () => false,
    trash: () => {
      throw new Error("No trash in this test");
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
  try {
    let returned = false;
    const running = presentPackage(
      appPackage,
      native,
      { engine: wasmYogaEngine, threaded: false },
      readAsset,
      join(root, "support"),
    ).then(() => {
      returned = true;
    });
    await until(
      () => recorded.windows.some((window) => window.ops.includes("show")),
      "the Glyphs window to show",
    );
    const [window] = appWindows("glyphs");
    if (!window) throw new Error("Glyphs opened no window");
    expect(recorded.windows).toHaveLength(1);
    const os = recorded.windows[0];
    if (!os) throw new Error("no OS window");
    expect(os.options).toMatchObject({ borderless: true });
    expect(os.title).toBe(window.label());
    expect(Math.ceil(window.frame().width)).toBe(os.rect.width);
    expect(windowSystem(window).frameState().visible).toBe(true);

    // The Dock's Close: SDL reports the window's close request, then the
    // app's quit. The window closes as its close box would, which quits
    // the app (its last window), and the presentation returns.
    recorded.push(os, 1);
    recorded.push(null, 1);
    await until(() => returned, "the app to quit");
    await running;
    expect(window.lifecycle).toBe("disposed");
    expect(os.disposed).toBe(true);
  } finally {
    releaseFiles();
    releaseStorage();
    storage.dispose();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
