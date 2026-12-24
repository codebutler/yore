// A packaged app on Linux: its bundle run by the shared Bun
// (`/usr/lib/yore/apps/<id>/main.mjs`, build-apps.ts), in a process of its
// own, as a Wayland client. The native libraries are the shared ones beside
// `apps/`; the kernel maps them once for every running app.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { linuxInodePath } from "../../../sdk/platform/native/linux/inode-path.ts";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { raiseWithToken } from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { makeUserFolders, xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { linuxWebGLSurfaces } from "../../../sdk/platform/native/linux/webgl-surfaces.ts";
import {
  createMadePictures,
  type MadePictures,
} from "../../../sdk/platform/native/pixels/made-pictures.ts";
import { setOutputDamageDebug } from "../../../sdk/platform/renderer/output-damage-debug.ts";
import { runPackagedAppOn } from "../../../shell/platforms/macos-app/run.ts";
import type { SingleAppBinding } from "../../../shell/platforms/macos-app/runtime.ts";
import { linuxAppRoot } from "../../../shell/platforms/linux-app/root.ts";
import { started, withBunPackagedPlatform } from "../scriptc/standalone/bun-launcher.ts";
import type { AppPackage } from "../scriptc/standalone/package.ts";
import { openAppInstance } from "./instance.ts";

export async function runLinuxPackagedApp(
  pkg: AppPackage,
  bindings: readonly SingleAppBinding[],
  bindWren?: (createWorker: () => Worker) => () => Promise<void>,
) {
  const app = dirname(Bun.main);
  const lib = dirname(process.execPath);
  const skia = join(lib, "libyore-skia.so");
  const made = createMadePictures();
  const pictures: MadePictures = {
    claim: (take, handOver) => made.claim(take, handOver),
    over: (rest, adopt) =>
      made.over(
        linuxWebGLSurfaces({
          library: skia,
          angleDirectory: join(lib, "angle"),
          tryCard: process.env["YORE_WEBGL_CARD"] === "1",
          rest,
          adopt,
        }),
        adopt,
      ),
  };
  const folders = xdgFolders(process.env, homedir());
  makeUserFolders(folders);
  // One that runs from a file goes by that file's name (yore-launch.c).
  const name = process.env["YORE_APP"] ?? pkg.initialApp;
  delete process.env["YORE_APP"];
  delete process.env["YORE_WAP"];
  // Which of two files of one name it is.
  const running = process.env["YORE_INSTANCE"] ?? name;
  delete process.env["YORE_INSTANCE"];
  // As the desktop does (desktop.ts): what is drawn in part is checked.
  if (process.env["YORE_SKIA_OUTPUT_DAMAGE_VERIFY"] === "1") setOutputDamageDebug({ verify: true });
  const told = process.env["YORE_TOLD"] !== undefined;
  delete process.env["YORE_TOLD"];
  const instance = await openAppInstance(folders.runtime, running, process.argv.slice(2), {
    raise(token) {
      if (token)
        connectDBus(sessionBusAddress())
          .then(async (bus) => {
            await raiseWithToken(bus, token);
            bus.close();
          })
          .catch(() => {});
    },
    onlyRun: told,
    beside: process.env["YORE_WALLPAPER"] !== undefined,
  });
  if (!instance) process.exit(0);
  try {
    await withBunPackagedPlatform(
      {
        library: skia,
        yoga: join(lib, "libyore-yoga.so"),
        sdl: join(lib, "libSDL3.so.0"),
        soundAs: {
          name: pkg.catalog[pkg.initialApp]?.label ?? name,
          icon: `computer.yore.${name}`,
        },
        inodePath: linuxInodePath,
        inodePathNeedsHold: true,
        workers: app,
      },
      bindWren,
      (platform, library) =>
        runPackagedAppOn(
          pkg,
          () => started("bidi-worker.mjs", new Worker(join(app, "bidi-worker.mjs"))),
          platform,
          bindings.map(
            (bind): SingleAppBinding =>
              (host) =>
                bind({ ...host, ffiLibrary: library, pictures }),
          ),
          linuxAppRoot(
            folders,
            process.getuid?.() ?? 0,
            { attach: (running) => instance.attach(running), pictures },
            name,
            told,
          ),
        ),
    );
  } finally {
    instance.close();
  }
  // A worker or a socket still winding down does not keep a quit app running.
  process.exit(process.exitCode ?? 0);
}
