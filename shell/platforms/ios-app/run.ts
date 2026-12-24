// A packaged app's process on iOS: the macOS app's profile, storage and
// workers (../macos-app/run.ts), the iOS root's bindings, and the
// full-screen presentation. The app's data lives in its own container
// (`$HOME/Library/Application Support/Yore`, which iOS gives every app), so
// nothing is shared with another Yore app on the device.
import { homedir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import type { SingleAppBinding } from "../macos-app/runtime.ts";
import {
  lazyAudio,
  openPackagedStorage,
  withPackagedWorkers,
  type PackagedAppPlatform,
} from "../macos-app/run.ts";
import type { AssetReader } from "../macos-app/window.ts";
import { bindIosAppPlatform } from "./bindings.ts";
import { presentIosPackage } from "./presentation.ts";

/** What a toolchain gives the packaged app on iOS: the macOS platform's,
 *  with the native library the presentation draws with. */
export type IosPackagedAppPlatform = Omit<PackagedAppPlatform, "native"> & {
  native(): Parameters<typeof presentIosPackage>[1] & { dispose(): void };
};

export async function runIosPackagedAppOn(
  pkg: AppPackage,
  createBidiWorker: () => Worker,
  platform: IosPackagedAppPlatform,
  bindings: readonly SingleAppBinding[],
) {
  const appDataRoot = join(homedir(), "Library", "Application Support", "Yore");
  const opened = openPackagedStorage(appDataRoot, pkg.initialApp, platform);
  try {
    const { storage, identity, files } = opened;
    let screen: { width: number; height: number } | null = null;
    const unbind = bindIosAppPlatform(
      storage,
      bunRealFileOperations(platform.inodePath, {
        attributes: platform.attributes,
        renameNew: platform.renameNew ?? null,
        exchange: platform.exchange ?? null,
        within: platform.within ?? null,
        openHeld: platform.openHeld,
      }),
      identity,
      () => screen,
    );
    try {
      await withPackagedWorkers(
        {
          bidi: createBidiWorker,
          ...(platform.painterWorker ? { painter: platform.painterWorker.bind(platform) } : {}),
          ...(platform.wren ? { wren: platform.wren.bind(platform) } : {}),
        },
        () => platform.native(),
        async (native) => {
          const audio = platform.audio ? lazyAudio(platform.audio.bind(platform)) : null;
          try {
            await presentIosPackage(
              pkg,
              native,
              platform.layout,
              assetReader(platform),
              { appDataRoot, closed: { yore: [] }, records: files },
              bindings,
              {
                set(size) {
                  screen = { width: size.width, height: size.height };
                },
              },
              audio ? () => audio.open() : null,
            );
          } finally {
            audio?.dispose();
          }
        },
      );
    } finally {
      unbind();
    }
  } finally {
    opened.dispose();
  }
}

function assetReader(platform: IosPackagedAppPlatform): AssetReader {
  const read: AssetReader = (path) => platform.readAsset(path);
  if (platform.readAssetNow) read.now = platform.readAssetNow.bind(platform);
  if (platform.rasterizeSvg) read.rasterizeSvg = platform.rasterizeSvg.bind(platform);
  return read;
}
