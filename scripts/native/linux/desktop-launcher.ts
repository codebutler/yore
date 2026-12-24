// The desktop's process (`/usr/lib/yore/session/compositor/main.mjs`, build-desktop.ts),
// run by the shared Bun as `yore-compositor`: the display's own compositor, or
// a window of the session it is started in.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxInodePath } from "../../../sdk/platform/native/linux/inode-path.ts";
import { openLinuxDisplay } from "../../../sdk/platform/native/linux/display.ts";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { withBunPackagedPlatform } from "../scriptc/standalone/bun-launcher.ts";
import { nativeSystemWorkerFactories } from "../system-worker-factories.ts";
import { runLinuxDesktop } from "./desktop.ts";
import { END_STATUS } from "./ending.ts";
import type { DesktopEnd } from "../../../shell/platforms/linux-desktop/session-end.ts";

/** `--size 1280x800`: the nested window's. */
function windowSize(args: readonly string[]): { width: number; height: number } {
  const given = args[args.indexOf("--size") + 1];
  const match = args.includes("--size") ? /^(\d+)x(\d+)$/.exec(given ?? "") : null;
  return match
    ? { width: Number(match[1]), height: Number(match[2]) }
    : { width: 1280, height: 800 };
}

export async function runLinuxDesktopProcess() {
  const folder = dirname(Bun.main);
  const lib = dirname(process.execPath);
  const resources: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof resources !== "string") throw new Error("The resource root is not set");
  // With no session around it, the desktop takes the display itself.
  const nested = process.env["WAYLAND_DISPLAY"] ?? process.env["DISPLAY"];
  let ended: DesktopEnd = "logoff";
  await withBunPackagedPlatform(
    {
      library: join(lib, "libyore-skia.so"),
      yoga: join(lib, "libyore-yoga.so"),
      sdl: join(lib, "libSDL3.so.0"),
      soundAs: { name: "Yore", icon: "user-desktop" },
      inodePath: linuxInodePath,
      inodePathNeedsHold: true,
      workers: folder,
    },
    undefined,
    async (platform, library) => {
      if (!platform.painterWorker) throw new Error("The desktop needs its painter worker");
      ended = await runLinuxDesktop({
        display: nested ? null : openLinuxDisplay(library),
        platform,
        library,
        resources: fileURLToPath(resources),
        folders: xdgFolders(process.env, homedir()),
        size: windowSize(process.argv.slice(2)),
        workers: {
          ...nativeSystemWorkerFactories,
          app: () => {
            throw new Error("The desktop runs no apps: each has a process of its own");
          },
          painter: platform.painterWorker.bind(platform),
          wren: () => {
            throw new Error("The desktop runs no Wren programs: each has a process of its own");
          },
        },
      });
    },
  );
  process.exit(END_STATUS[ended] || (process.exitCode ?? 0));
}
