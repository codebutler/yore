// The whole desktop run by a Bun executable compiled ahead of time for iOS
// (build-ios-desktop.ts): the iOS template's linked native host (Skia, Yoga
// and SDL are `process.execPath`), the bundle's resources beside it
// (`<App>.app/app`), and the desktop's workers compiled in. The drawing
// workers are the packaged apps' (painter-worker.mjs, wren-worker.mjs: the
// executable's own Skia on a command stream); the service workers are
// module workers named by their URLs (service-worker-factories.ts).
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { runIosDesktop } from "../../desktop-ios.ts";
import { nodeWorker } from "../../node-worker.ts";
import { nativeServiceWorkerFactories } from "../../service-worker-factories.ts";
import type { AssetReader } from "../../../../shell/platforms/macos-app/window.ts";
import { started, withBunPackagedPlatform } from "./bun-launcher.ts";

/** The Wren worker compiled into the executable: worker_threads carries no
 *  OffscreenCanvas, so its VMs draw on a command stream. */
function wrenWorker() {
  const raw = started("wren-worker.mjs", new Worker("./wren-worker.mjs"));
  return nodeWorker<Request, Response>(raw, (message, transfer) => {
    if (
      message.type === "surface" &&
      message.op === "attach" &&
      (message.target.type !== "drawing-command-stream" || message.kitModule)
    )
      throw new Error("Native Wren workers require a command-stream drawing target");
    raw.postMessage(message, [...transfer]);
  });
}

function resourceRoot(): string {
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not set");
  return fileURLToPath(root);
}

export async function runBunIosDesktop() {
  const self = process.execPath;
  await withBunPackagedPlatform(
    {
      library: self,
      yoga: self,
      sdl: self,
      // iOS has no /.vol: where a moved file went is not known.
      inodePath: () => Promise.resolve(null),
    },
    undefined,
    async (platform) => {
      if (!platform.painterWorker || !platform.audio)
        throw new Error("The iOS desktop needs the packaged painter worker and sound");
      const painterWorker = platform.painterWorker.bind(platform);
      const audio = platform.audio.bind(platform);
      const assets: AssetReader = (path) => platform.readAsset(path);
      if (platform.readAssetNow) assets.now = platform.readAssetNow.bind(platform);
      if (platform.rasterizeSvg) assets.rasterizeSvg = platform.rasterizeSvg.bind(platform);
      await runIosDesktop({
        native: () => platform.native(),
        layout: platform.layout,
        assets,
        resources: resourceRoot(),
        // The app's container: iOS gives each app its own.
        profile: join(homedir(), "Library", "Application Support", "Yore", "Desktop"),
        storage: (profile) => platform.storage(profile),
        audio,
        workers: {
          ...nativeServiceWorkerFactories,
          painter: painterWorker,
          wren: wrenWorker,
        },
        // Log On as this user, a launch argument (`SIMCTL_CHILD_YORE_DESKTOP_USER`).
        ...(process.env["YORE_DESKTOP_USER"] ? { user: process.env["YORE_DESKTOP_USER"] } : {}),
      });
    },
  );
}
