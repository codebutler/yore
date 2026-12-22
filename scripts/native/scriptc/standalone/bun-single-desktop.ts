// The whole macOS desktop as one executable (build-single-desktop.ts): the
// fork-Bun template's linked natives (Skia, SDL, ANGLE and WebRTC are all
// `process.execPath`), its resources embedded under `/$bunfs/root/app`, and
// the desktop's workers compiled in. The launch is the packaged desktop's
// (compiled-desktop.mjs): a supervisor that runs each session in a fresh
// process of this same executable (`--session`). A session's drawing workers
// are the packaged apps' (painter-worker.mjs, wren-worker.mjs: the
// executable's own Skia on a command stream); its service workers are module
// workers named by their URLs (service-worker-factories.ts).
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bindDesktopWorkerFactories } from "../../../../shell/desktop-worker-factories.ts";
import { parseNativeSessionConfig, runNativeSession } from "../../desktop-session.ts";
import { nativeServiceWorkerFactories } from "../../service-worker-factories.ts";
import { launchNativeSession, superviseNativeSessions } from "../../session-supervisor.ts";
import {
  commandStreamWrenWorker,
  linkedLibraries,
  withBunPackagedPlatform,
} from "./bun-launcher.ts";

function resourceRoot(): string {
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not set");
  return fileURLToPath(root);
}

const USAGE = "Yore [--app <id>] [--profile <directory>]";

/** One session, in this process: the desktop over the linked natives. */
async function runSession(serialized: string | undefined) {
  const config = parseNativeSessionConfig(serialized);
  await withBunPackagedPlatform(linkedLibraries(), undefined, async (platform) => {
    if (!platform.painterWorker) throw new Error("The desktop needs the packaged painter worker");
    const release = bindDesktopWorkerFactories({
      ...nativeServiceWorkerFactories,
      painter: platform.painterWorker.bind(platform),
      wren: commandStreamWrenWorker,
    });
    try {
      await runNativeSession(config);
    } finally {
      await release();
    }
  });
}

export async function runBunSingleDesktop(argv: readonly string[]) {
  if (argv[0] === "--session") {
    await runSession(argv[1]);
    return;
  }
  let appId: string | undefined;
  let profile = join(homedir(), "Library/Application Support/Yore/desktop-profile");
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    if (option === "--app" && argv[i + 1]) appId = argv[++i];
    else if (option === "--profile" && argv[i + 1]) profile = resolve(argv[++i] ?? "");
    else if (option === "--help") {
      console.log(USAGE);
      return;
    } else throw new Error(`Unknown or incomplete option: ${String(option)}\n${USAGE}`);
  }
  if (appId && !/^[a-z0-9][a-z0-9-]*$/.test(appId)) throw new Error(`Invalid app id: ${appId}`);
  const self = process.execPath;
  const repository = resourceRoot();
  let first = true;
  await superviseNativeSessions({
    profile,
    launch(loggedOut) {
      const initialApp = first ? appId : undefined;
      first = false;
      return launchNativeSession(
        {
          repository,
          profile,
          loggedOut,
          ...(initialApp ? { appId: initialApp } : {}),
          library: self,
          linked: true,
        },
        [self, "--session"],
      );
    },
  });
}
