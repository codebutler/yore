#!/usr/bin/env bun

// Capture every parity scene on the native Skia/Metal desktop. There is no
// outside control channel, so this script IS the desktop's process (like the
// *-gpu.test.ts children): it starts the desktop, runs scenes.ts in-process
// to open each scene and report window rects, takes ONE whole-desktop
// screenshot per scene and crops each window out of it. With no reload between
// scenes, cleanupScene() closes everything a scene opened.
//
//   bun scripts/visual/parity/capture-native.ts --out DIR [--scenes all|a,b] \
//     [--library PATH]
//
// Needs macOS arm64, a GPU and a display; it opens a visible window. Build the
// Skia cache once per docs/native-desktop-manual.md; the FFI library itself is
// recompiled here whenever this checkout's native inputs changed.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const WIDTH = 1280;
const HEIGHT = 800;

function parseArgs(argv: string[]) {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    if (!key || argv[i + 1] === undefined) throw new Error(`bad argument near ${argv[i]}`);
    args[key] = argv[i + 1]!;
  }
  if (!args.out)
    throw new Error(
      "Usage: capture-native.ts --out DIR [--scenes all|a,b] [--library PATH] [--user NAME]",
    );
  return args;
}

// The same clock and RNG pinning the browser init script applies
// (scripts/visual/init-script.mjs), installed before any sdk module loads.
function pinDeterminism() {
  const NativeDate = Date;
  const epoch = NativeDate.UTC(2003, 8, 1, 9, 0, 0, 0);
  class VisualDate extends NativeDate {
    constructor(...args: unknown[]) {
      // @ts-expect-error forwarding Date's overloads
      super(...(args.length ? args : [epoch]));
    }
    static override now() {
      return epoch;
    }
  }
  globalThis.Date = VisualDate as DateConstructor;
  let state = 0;
  const reseed = (seed: number) => {
    state = (0x950c0de ^ Math.imul(seed + 1, 0x9e3779b9)) >>> 0;
  };
  reseed(0);
  const byte = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state & 0xff;
  };
  Object.defineProperty(globalThis.crypto, "getRandomValues", {
    configurable: true,
    value<T extends ArrayBufferView | null>(array: T): T {
      if (!array) return array;
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i++) bytes[i] = byte();
      return array;
    },
  });
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    value() {
      const b = new Uint8Array(16);
      globalThis.crypto.getRandomValues(b);
      b[6] = (b[6]! & 0x0f) | 0x40;
      b[8] = (b[8]! & 0x3f) | 0x80;
      const h = [...b].map((x) => x.toString(16).padStart(2, "0"));
      return [h.slice(0, 4), h.slice(4, 6), h.slice(6, 8), h.slice(8, 10), h.slice(10)]
        .map((part) => part.join(""))
        .join("-");
    },
  });
  return reseed;
}

const args = parseArgs(process.argv.slice(2));
const reseed = pinDeterminism();
const out = resolve(args.out);
mkdirSync(out, { recursive: true });
if (process.platform !== "darwin" || process.arch !== "arm64")
  throw new Error("The native capture needs macOS arm64 (Metal)");
// The launcher's own build step: a library compiled from another checkout
// fails to bind (missing symbols) or, worse, draws an older renderer.
const library =
  args.library ||
  (
    await (
      await import("../../native/prepare-native-desktop-library.mjs")
    ).prepareNativeDesktopLibrary(
      (
        await import("../../native/native-desktop-manual-launch.mjs")
      ).parseNativeDesktopManualArguments([], homedir()),
      resolve(import.meta.dir, "../../.."),
    )
  ).library.path;

const { createNativeStorage, startNativeDesktop } = await import("../../native/desktop.ts");
const { cropPng, deviceRect, dominantShare, readPng, writePng } = await import("./images.mjs");

const profile = mkdtempSync(join(tmpdir(), "yore-parity-native-"));
const storage = createNativeStorage(profile);
storage.local.set("yore.welcome.disabled", "1");
storage.local.set("yore.saver.disabled", "1");
storage.local.set("yore.boot.mobileWarningDismissed", "1");
storage.dispose();

const desktop = await startNativeDesktop({
  library,
  profile,
  bootUser: args.user || "Eric",
  width: WIDTH,
  height: HEIGHT,
  osPreferences: { dark: false, reducedMotion: true },
});
const manifest: {
  schemaVersion: number;
  renderer: string;
  backend: string;
  viewport: { width: number; height: number };
  scale: number | null;
  scenes: Record<string, unknown>;
} = {
  schemaVersion: 1,
  renderer: "native-skia",
  backend: "metal",
  viewport: { width: WIDTH, height: HEIGHT },
  scale: null,
  scenes: {},
};
const writeManifest = () =>
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const errors: string[] = [];
const onError = (error: unknown) =>
  errors.push(error instanceof Error ? error.stack || error.message : String(error));
process.on("unhandledRejection", onError);

try {
  await desktop.ready;
  await Bun.sleep(1000);
  const identity = await import("../../../sdk/system/neighbors/identity.ts");
  await identity.setHostname("VISUAL-PC");
  const probe = await import("./scenes.ts");
  const catalog = await probe.sceneCatalog();
  const wanted =
    !args.scenes || args.scenes === "all"
      ? null
      : new Set(args.scenes.split(",").map((s) => s.trim()));
  const scenes = catalog.filter((scene) => !wanted || wanted.has(scene.name));

  for (const [index, scene] of scenes.entries()) {
    process.stdout.write(`[native-skia] ${index + 1}/${scenes.length} ${scene.name} … `);
    errors.length = 0;
    reseed(1);
    let record: Record<string, unknown>;
    try {
      const result = await Promise.race([
        probe.runScene(scene.name),
        Bun.sleep(90_000).then(() => {
          throw new Error("scene timed out after 90s");
        }),
      ]);
      const desktopFile = `${scene.name}__desktop.png`;
      const bytes = desktop.renderer.screenshot();
      writeFileSync(join(out, desktopFile), bytes);
      const image = readPng(Buffer.from(bytes));
      const scale = image.width / WIDTH;
      manifest.scale ??= scale;
      if (scale !== manifest.scale) throw new Error(`capture scale changed: ${scale}`);
      const windows = result.windows.map((win) => {
        const rect = deviceRect(win.frame, scale, image);
        const crop = cropPng(image, rect);
        const file = `${win.key}.png`;
        writeFileSync(join(out, file), writePng(crop));
        return { ...win, file, deviceRect: rect, suspect: dominantShare(crop) > 0.97 };
      });
      record = { ...result, windows, desktop: desktopFile, pageErrors: [...errors] };
    } catch (error) {
      record = {
        name: scene.name,
        mode: scene.mode,
        status: "error",
        windows: [],
        volatile: Boolean(scene.volatile),
        error: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      const { stragglers } = await probe.cleanupScene(scene.name);
      if (stragglers.length) record.stragglers = stragglers;
    } catch (error) {
      record.cleanupError = error instanceof Error ? error.message : String(error);
    }
    manifest.scenes[scene.name] = record;
    console.log(
      record.status === "ok"
        ? `${(record.windows as unknown[]).length} window(s)`
        : `${record.status}${record.error ? `: ${String(record.error).split("\n")[0]}` : ""}`,
    );
    writeManifest();
  }
} finally {
  writeManifest();
  await desktop.dispose();
  await desktop.closed;
  rmSync(profile, { recursive: true, force: true });
}
process.exit(0);
