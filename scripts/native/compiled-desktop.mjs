#!/usr/bin/env bun
// Release entry: all paths are relative to this executable, never the build checkout.
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

const contents = resolve(dirname(process.execPath), "..");
const repository = join(contents, "Resources/runtime");
if (
  !Reflect.set(
    globalThis,
    Symbol.for("yore.packaged.resources"),
    pathToFileURL(repository + "/").href,
  )
)
  throw new TypeError("Cannot install packaged resource root");

const dumpLifetime =
  process.env.YORE_NATIVE_LIFETIME_DEBUG === "1"
    ? (await import("./lifetime-debug.mjs")).installLifetimeDebug()
    : null;

if (process.argv[2] === "--session") {
  const { runNativeSession, parseNativeSessionConfig } = await import("./desktop-session.ts");
  await runNativeSession(parseNativeSessionConfig(process.argv[3]));
} else if (process.argv[2] === "--resize-smoke-test") {
  const { smokePackagedDesktop } = await import("./compiled-desktop-smoke.mjs");
  await smokePackagedDesktop(contents, repository, process.argv[4], process.argv[3]);
} else if (process.argv[2] === "--smoke-test") {
  const { smokePackagedDesktop } = await import("./compiled-desktop-smoke.mjs");
  await smokePackagedDesktop(contents, repository, process.argv[3]);
} else {
  /** @type {string|undefined} */
  let appId;
  let profile = join(homedir(), "Library/Application Support/Yore/desktop-profile");
  for (let i = 2; i < process.argv.length; i++) {
    const option = process.argv[i];
    if (option === "--app" && process.argv[i + 1]) appId = process.argv[++i];
    else if (option === "--profile" && process.argv[i + 1]) profile = resolve(process.argv[++i]);
    else if (option === "--help") {
      console.log(
        "Yore [--app <id>] [--profile <directory>]\nYore --smoke-test <output-directory>",
      );
      process.exit(0);
    } else throw new Error(`Unknown or incomplete option: ${String(option)}`);
  }
  if (appId && !/^[a-z0-9][a-z0-9-]*$/.test(appId)) throw new Error(`Invalid app id: ${appId}`);
  const { launchNativeSession, superviseNativeSessions } = await import("./session-supervisor.ts");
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
          appId: initialApp,
          library: join(contents, "Resources/native/libyore-skia.dylib"),
          rtcLibrary: join(contents, "Resources/native/libyore-rtc.dylib"),
        },
        [process.execPath, "--session"],
      );
    },
  });
}

dumpLifetime?.();
if (dumpLifetime) setTimeout(dumpLifetime, 10_000).unref();
