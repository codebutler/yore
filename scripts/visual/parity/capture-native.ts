#!/usr/bin/env bun
import { z } from "zod";
import { required as requirePresent } from "../../../sdk/std/testing/required.ts";

// Capture every parity scene on the native Skia/Metal desktop. There is no
// outside control channel, so this script IS the desktop's process (like the
// *-gpu.test.ts children): it starts the desktop, runs scenes.ts in-process
// to open each scene and report window rects, takes ONE whole-desktop
// screenshot per scene and crops each window out of it.
//
// One process hosts one desktop. The script supervises: each scene runs in a
// child process on a fresh desktop (the web drivers reload per scene too),
// all children sharing one profile (as the web's browser session does). A
// child whose desktop crashes or stops making progress has that scene recorded
// as the failure, and the next child carries on after it.
//
//   bun scripts/visual/parity/capture-native.ts --out DIR [--scenes all|a,b] \
//     [--scene-timeout 60] [--timeout SECONDS] [--library PATH]
//
// Needs macOS arm64, a GPU and a display; it opens a visible window. Build the
// Skia cache once per docs/native-desktop-manual.md; the FFI library itself is
// recompiled here whenever this checkout's native inputs changed.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const WIDTH = 1280;
const HEIGHT = 800;

function parseArgs(argv: string[]) {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    if (!key || argv.at(i + 1) === undefined)
      throw new Error(`bad argument near ${String(argv[i])}`);
    args[key] = requirePresent(argv[i + 1], "argv[i + 1]");
  }
  if (!args.out)
    throw new Error(
      "Usage: capture-native.ts --out DIR [--scenes all|a,b] [--scene-timeout SEC] [--timeout SEC] [--library PATH] [--user NAME]",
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
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = [...b].map((x) => x.toString(16).padStart(2, "0"));
      return [h.slice(0, 4), h.slice(4, 6), h.slice(6, 8), h.slice(8, 10), h.slice(10)]
        .map((part) => part.join(""))
        .join("-");
    },
  });
  return reseed;
}

const args = parseArgs(process.argv.slice(2));
// --scene-timeout bounds one scene; --timeout the whole run (scenes not
// started by then are skipped). A child that makes no progress for a scene's
// time plus a margin for the desktop's boot is killed from outside.
const sceneMs = Number(args["scene-timeout"] ?? 60) * 1000;
const deadline = args.deadline
  ? Number(args.deadline)
  : args.timeout
    ? Date.now() + Number(args.timeout) * 1000
    : Infinity;
const STALL_MS = sceneMs + 30_000;
const out = resolve(args.out);
mkdirSync(out, { recursive: true });
const manifestPath = join(out, "manifest.json");
const currentPath = join(out, ".current-scene");
const lastDonePath = join(out, ".last-scene");
/** A child's exit code for "scene done, more to go". */
const NEXT_SCENE = 4;
const recordSchema = z.looseObject({ status: z.string().optional(), error: z.string().optional() });
type SceneRecord = z.infer<typeof recordSchema>;
const manifestSchema = z.looseObject({
  schemaVersion: z.number(),
  renderer: z.string(),
  backend: z.string(),
  viewport: z.looseObject({ width: z.number(), height: z.number() }),
  scale: z.number().nullable(),
  scenes: z.record(z.string(), recordSchema.optional()),
});
type Manifest = z.infer<typeof manifestSchema>;
const readManifest = (): Manifest =>
  existsSync(manifestPath)
    ? manifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")))
    : {
        schemaVersion: 1,
        renderer: "native-skia",
        backend: "metal",
        viewport: { width: WIDTH, height: HEIGHT },
        scale: null,
        scenes: {},
      };
const writeManifest = (manifest: Manifest) => {
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
};

if (args.child) await child();
else await supervise();

async function supervise() {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("The native capture needs macOS arm64 (Metal)");
  // The launcher's own build step: a library compiled from another checkout
  // fails to bind (missing symbols) or, worse, draws an older renderer.
  let library = args.library;
  if (!library) {
    const prepared: unknown = await (
      await import("../../native/prepare-native-desktop-library.mjs")
    ).prepareNativeDesktopLibrary(
      (
        await import("../../native/native-desktop-manual-launch.mjs")
      ).parseNativeDesktopManualArguments([], homedir()),
      resolve(import.meta.dir, "../../.."),
    );
    library = z.looseObject({ library: z.looseObject({ path: z.string() }) }).parse(prepared)
      .library.path;
  }
  // A run of chosen scenes updates an earlier capture in place.
  if (!args.scenes || args.scenes === "all") rmSync(manifestPath, { force: true });
  rmSync(currentPath, { force: true });
  rmSync(lastDonePath, { force: true });
  // One profile for the whole run, like the browser session the web drivers
  // reload in; one desktop per scene, like their reload. (Window placement,
  // for one, cascades per desktop: a long-lived desktop would place each
  // later window further down the screen than the web does.)
  const profile = mkdtempSync(join(tmpdir(), "yore-parity-native-"));
  let after = "";
  let crashes = 0;
  try {
    for (;;) {
      const command = [process.execPath, import.meta.path, "--child", "1", "--out", out];
      command.push("--profile", profile);
      command.push("--library", library, "--scenes", args.scenes || "all");
      command.push("--scene-timeout", String(sceneMs / 1000));
      if (Number.isFinite(deadline)) command.push("--deadline", String(deadline));
      if (args.user) command.push("--user", args.user);
      if (after) command.push("--after", after);
      const proc = Bun.spawn(command, { stdout: "inherit", stderr: "inherit" });
      // A scene that spins the desktop's thread never lets the child's own
      // timeout fire: watch for progress from outside and kill a stalled child.
      const started = Date.now();
      const childState = { hung: false };
      const watchdog = setInterval(() => {
        const touched = Math.max(
          started,
          ...[currentPath, manifestPath].filter(existsSync).map((path) => statSync(path).mtimeMs),
        );
        if (Date.now() > deadline + STALL_MS) {
          // Past the run's deadline and still in a scene: stop the run.
          childState.hung = true;
          proc.kill("SIGKILL");
          return;
        }
        if (Date.now() - touched < STALL_MS) return;
        childState.hung = true;
        proc.kill("SIGKILL");
      }, 5_000);
      const exit = await proc.exited;
      clearInterval(watchdog);
      if (exit === 0) {
        rmSync(currentPath, { force: true });
        return;
      }
      if (exit === NEXT_SCENE) {
        after = readFileSync(lastDonePath, "utf8").trim();
        continue;
      }
      if (++crashes > 40) throw new Error("the native desktop died too many times; giving up");
      if (!existsSync(currentPath))
        throw new Error(`the native desktop failed before its first scene (exit ${String(exit)})`);
      const crashed = readFileSync(currentPath, "utf8").trim();
      rmSync(currentPath, { force: true });
      const manifest = readManifest();
      const record = manifest.scenes[crashed];
      if (!record || record.status === "ok")
        manifest.scenes[crashed] = {
          ...(record ?? { name: crashed, windows: [], volatile: false }),
          status: "error",
          windows: [],
          error: childState.hung
            ? `the native desktop stopped responding during this scene (no progress for ${String(STALL_MS / 1000)}s)`
            : `the native desktop crashed during this scene (exit ${String(exit)}); see the capture log`,
        };
      writeManifest(manifest);
      console.log(
        `[native-skia] desktop ${childState.hung ? "hung" : "died"} in ${crashed}; restarting after it`,
      );
      after = crashed;
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
    rmSync(lastDonePath, { force: true });
  }
}

async function child() {
  const reseed = pinDeterminism();
  const { createNativeStorage, startNativeDesktop } = await import("../../native/desktop.ts");
  const { cropPng, deviceRect, dominantShare, readPng, writePng } = await import("./images.mjs");

  const profile = args.profile;
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.boot.mobileWarningDismissed", "1");
  storage.dispose();

  const desktop = await startNativeDesktop({
    library: args.library,
    profile,
    bootUser: args.user || "Eric",
    width: WIDTH,
    height: HEIGHT,
    osPreferences: { dark: false, reducedMotion: true },
  });
  const lifecycle = { alive: true };
  void desktop.closed.then(
    () => (lifecycle.alive = false),
    () => (lifecycle.alive = false),
  );
  const manifest = readManifest();
  const errors: string[] = [];
  const onError = (error: unknown) =>
    errors.push(error instanceof Error ? error.stack || error.message : String(error));
  process.on("unhandledRejection", onError);
  let died = false;
  let more = false;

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
    const all = catalog.filter((scene) => !wanted || wanted.has(scene.name));
    const scenes = args.after ? all.slice(all.findIndex((s) => s.name === args.after) + 1) : all;
    const offset = all.length - scenes.length;

    for (const [index, scene] of scenes.entries()) {
      if (Date.now() > deadline) {
        manifest.scenes[scene.name] = {
          name: scene.name,
          mode: scene.mode,
          status: "skipped",
          windows: [],
          volatile: Boolean(scene.volatile),
          error: "the run's --timeout passed before this scene started",
        };
        continue;
      }
      process.stdout.write(
        `[native-skia] ${String(offset + index + 1)}/${String(all.length)} ${scene.name} … `,
      );
      writeFileSync(currentPath, scene.name);
      errors.length = 0;
      reseed(probe.sceneSeed(scene.name));
      let record: SceneRecord;
      try {
        const result = await Promise.race([
          probe.runScene(scene.name),
          Bun.sleep(sceneMs).then(() => {
            throw new Error(`scene timed out after ${String(sceneMs / 1000)}s`);
          }),
        ]);
        const desktopFile = `${scene.name}__desktop.png`;
        const bytes = desktop.renderer.screenshot();
        writeFileSync(join(out, desktopFile), bytes);
        const image = readPng(Buffer.from(bytes));
        const scale = image.width / WIDTH;
        manifest.scale ??= scale;
        if (scale !== manifest.scale) throw new Error(`capture scale changed: ${String(scale)}`);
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
          pageErrors: [...errors],
        };
      }
      if (lifecycle.alive) {
        try {
          const { stragglers } = await probe.cleanupScene(scene.name);
          if (stragglers.length) record.stragglers = stragglers;
        } catch (error) {
          record.cleanupError = error instanceof Error ? error.message : String(error);
        }
      }
      // A desktop that tore itself down answers every later scene with
      // nonsense ("unknown scene", "window system is not initialized").
      // Record the crash against this scene and let the supervisor restart.
      let registryUp = false;
      try {
        registryUp =
          lifecycle.alive &&
          (await probe.sceneCatalog()).length > 0 &&
          !(await probe.crashScreen());
      } catch {}
      if (!registryUp) {
        died = true;
        // The crash screen stays up until the desktop restarts: everything
        // after it would be a picture of the crash.
        record = {
          ...record,
          status: "error",
          windows: [],
          error:
            record.error && record.error.startsWith("crash screen")
              ? record.error
              : `the native desktop died during this scene${errors.length ? `: ${String(errors[0].split("\n")[0])}` : ""}`,
        };
      }
      manifest.scenes[scene.name] = record;
      writeManifest(manifest);
      console.log(
        record.status === "ok"
          ? `${String((record.windows as unknown[]).length)} window(s)`
          : `${String(record.status)}${record.error ? `: ${String(record.error.split("\n")[0])}` : ""}`,
      );
      if (died) break;
      rmSync(currentPath, { force: true });
      // One scene per desktop: hand the rest to a fresh one.
      if (index < scenes.length - 1) {
        writeFileSync(lastDonePath, scene.name);
        more = true;
        break;
      }
    }
  } finally {
    writeManifest(manifest);
    try {
      await desktop.dispose();
      await desktop.closed;
    } catch {}
  }
  process.exit(died ? 3 : more ? NEXT_SCENE : 0);
}
