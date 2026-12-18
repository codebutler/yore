// A packaged app run by a Bun executable compiled ahead of time for iOS
// (`build-app.ts --ios-sim` / `--ios`): the Skia host, native Yoga and SDL
// are linked into the executable itself (the iOS Bun template,
// scripts/native/bun-ios/), so every FFI library is `process.execPath`, and
// the resources sit flat in the bundle beside it (`<App>.app/app`). The rest
// is the macOS launcher's (bun-launcher.ts): its workers, its storage, its
// sound; the presentation is the iOS root's (shell/platforms/ios-app/).
import { Worker } from "node:worker_threads";
import { runIosPackagedAppOn } from "../../../../shell/platforms/ios-app/run.ts";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";
import { started, withBunPackagedPlatform } from "./bun-launcher.ts";
import type { AppPackage } from "./package.ts";

export async function runBunIosPackagedApp(
  pkg: AppPackage,
  bindings: readonly SingleAppBinding[],
  bindWren?: (createWorker: () => Worker) => () => Promise<void>,
) {
  const self = process.execPath;
  await withBunPackagedPlatform(
    {
      library: self,
      yoga: self,
      sdl: self,
      // iOS has no /.vol: where a moved file went is not known.
      inodePath: () => Promise.resolve(null),
    },
    bindWren,
    (platform, library) =>
      runIosPackagedAppOn(
        pkg,
        () => started("bidi-worker.mjs", new Worker("./bidi-worker.mjs")),
        platform,
        bindings.map(
          (bind): SingleAppBinding =>
            (host) =>
              bind({ ...host, ffiLibrary: library }),
        ),
      ),
  );
}
