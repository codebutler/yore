#!/usr/bin/env bun
// Builds the whole desktop as an iOS app: a Bun executable compiled ahead of
// time from the iOS Bun template (scripts/native/bun-ios/), with the desktop's
// workers compiled in as entries and the checkout's resources beside it.
//
//   <bun-ios macOS bun> scripts/native/scriptc/standalone/build-ios-desktop.ts \
//     --ios-sim <template> --version <version> --bundle <out>/Yore.app <work dir>
//
// The desktop is packaged as a packaged app is (build-app.ts): the painter
// programs, audio tasks and module workers its code starts are read from its
// import graph and compiled in, and the resources its code names by URL are
// staged. The app entries its manifests name (`worker`) are compiled into the
// app worker's bundle (app-worker-entries.ts), so worker apps run in their
// own workers here too. The desktop also reads the checkout's content folders at run time
// (the static volumes, wallpapers, documents, help, Wren sources), so the
// tracked files under the same roots the macOS packaged desktop carries
// (package-compiled-desktop.mjs) are staged whole, less the TypeScript an
// executable never reads.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repository } from "./build.ts";
import {
  APP_WORKER,
  appWorkerEntry,
  AUDIO_GRAPH_WORKER,
  audioGraphWorkerEntry,
  bundleBunModuleWorkers,
  bundleBunPainterWorker,
  bundleBunSvgRasterWorker,
  bundleBunWrenWorker,
  compileWithBun,
  packagedResourceRootLines,
  sharedUiAssets,
  stageBundleAssets,
} from "./build-app.ts";
import { bundleVersion } from "./bundle.ts";
import { bundleIosApp, iosIconLibrary, type IosTarget } from "./ios-bundle.ts";
import { moduleWorkerEntryName, packagedWorkers } from "./module-workers.ts";
import { painterWorkerModules } from "./painter-workers.ts";
import { audioTaskModules } from "./audio-tasks.ts";
import { appWorkerEntries } from "./app-worker-entries.ts";
import { ALLOW_STALE_FLAG, requireCurrentTemplate } from "../../bun-ios/template-stamp.ts";

/** The desktop's launcher, the executable's main entry. */
const LAUNCHER = "scripts/native/scriptc/standalone/bun-ios-desktop.ts";
/** The desktop app's icon glyph. */
const DESKTOP_ICON = "px-computer";
/** What its main thread runs that is not the launcher's own (whose workers
 *  are compiled in by name): the desktop and its service workers. */
const DESKTOP = ["scripts/native/desktop-ios.ts", "scripts/native/service-worker-factories.ts"];

/** The checkout's roots the desktop reads at run time (the macOS packaged
 *  desktop's, package-compiled-desktop.mjs). */
const CONTENT_ROOTS: ReadonlySet<string> = new Set([
  "apps",
  "sdk",
  "shell",
  "vendor",
  "fonts",
  "img",
  "documents",
  "docs",
  "music",
  "roms",
  "data",
  "soundfonts",
  "templates",
  "web",
  "blog",
]);

/** The tracked content files staged whole: no tests, fixtures or
 *  TypeScript (an executable compiled ahead of time reads none). */
export function contentFiles(tracked: readonly string[]): string[] {
  return tracked.filter(
    (path) =>
      CONTENT_ROOTS.has(path.split("/")[0] ?? "") &&
      !/(?:^|\/)(?:test-fixtures|fixtures)\//.test(path) &&
      !/\.(?:test|spec)\.[^/]+$/.test(path) &&
      !/\.tsx?$/.test(path),
  );
}

function flags(args: readonly string[]) {
  let template: string | null = null;
  let target: IosTarget = "simulator";
  let version: string | undefined;
  let bundle: string | null = null;
  let sign: string | undefined;
  let iconLibrary: string | undefined;
  let allowStaleTemplate = false;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const value = () => {
      const next = args[++i];
      if (!next) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === "--ios-sim" || arg === "--ios") {
      template = resolve(value());
      target = arg === "--ios" ? "device" : "simulator";
    } else if (arg === "--version") version = value();
    else if (arg === "--bundle") bundle = resolve(value());
    else if (arg === "--sign") sign = value();
    else if (arg === "--icon-library") iconLibrary = resolve(value());
    else if (arg === ALLOW_STALE_FLAG) allowStaleTemplate = true;
    else rest.push(arg);
  }
  const work = rest[0];
  if (!template || !bundle || !work)
    throw new Error(
      `Usage: build-ios-desktop.ts --ios-sim|--ios <template> [--icon-library <macOS libyore-skia.dylib>] [${ALLOW_STALE_FLAG}] --version <v> --bundle <out.app> <work dir>`,
    );
  return {
    template,
    target,
    version,
    bundle,
    sign,
    iconLibrary,
    allowStaleTemplate,
    work: resolve(work),
  };
}

export async function buildIosDesktop(args: readonly string[]) {
  const options = flags(args);
  // A template linked from other native sources is refused before anything
  // is built (template-stamp.ts).
  requireCurrentTemplate(options.template, {
    allowStale: options.allowStaleTemplate,
    target: options.target === "device" ? "device" : "sim",
  });
  const version = bundleVersion(
    options.version,
    JSON.parse(readFileSync(join(repository, "package.json"), "utf8")) as unknown,
  );
  const source = join(options.work, "source");
  const resources = join(options.work, "resources");
  rmSync(source, { recursive: true, force: true });
  rmSync(resources, { recursive: true, force: true });
  mkdirSync(source, { recursive: true });
  mkdirSync(resources, { recursive: true });

  const graph = DESKTOP;
  const painters = painterWorkerModules(graph);
  const tasks = audioTaskModules(graph);
  const apps = appWorkerEntries(graph);
  const packaged = packagedWorkers(graph, [...painters, ...tasks]);
  const workers: ReadonlyMap<string, string> = new Map(
    packaged.programs.map((program) => [program, moduleWorkerEntryName(program)]),
  );
  // Every app whose manifest names a worker entry runs its program in the
  // app worker, so that worker must be compiled in to carry them.
  if (apps.length && !workers.has(APP_WORKER))
    throw new Error(
      `${String(apps.length)} apps name a worker entry, but the desktop starts no ${APP_WORKER}`,
    );
  console.log(
    `[ios-desktop] ${String(painters.length)} painter programs, ${String(tasks.length)} audio tasks, ${String(workers.size)} module workers, ${String(apps.length)} app worker entries`,
  );
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repository, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  stageBundleAssets(repository, resources, [
    ...sharedUiAssets(),
    ...contentFiles(tracked),
    ...packaged.files,
    ...packaged.folders.flatMap((folder) => folder.files),
  ]);

  await bundleBunSvgRasterWorker(source);
  await bundleBunPainterWorker(source, painters, workers, "ios");
  await bundleBunModuleWorkers(
    source,
    workers,
    repository,
    new Map([
      [AUDIO_GRAPH_WORKER, audioGraphWorkerEntry(tasks)],
      [APP_WORKER, appWorkerEntry(apps)],
    ]),
    "ios",
  );
  await bundleBunWrenWorker(
    source,
    workers,
    "ios",
    fileURLToPath(new URL("./bun-desktop-wren-worker.ts", import.meta.url)),
  );
  const entry = join(source, "main.ts");
  writeFileSync(
    entry,
    [
      ...packagedResourceRootLines("ios"),
      "const { runBunIosDesktop } = await import(" +
        JSON.stringify(join(repository, LAUNCHER)) +
        ");",
      "await runBunIosDesktop();",
      "",
    ].join("\n"),
  );
  const executable = join(options.work, "desktop");
  const started = performance.now();
  await compileWithBun(
    entry,
    ["svg-raster-worker.mjs", "painter-worker.mjs", "wren-worker.mjs"],
    executable,
    true,
    workers,
    options.template,
    // Every staged module goes in the image (webAssemblyImage), content
    // folders' included: Machines' QEMU runs from there too.
    {
      resources,
      staged: [
        ...sharedUiAssets(),
        ...contentFiles(tracked),
        ...packaged.files,
        ...packaged.folders.flatMap((folder) => folder.files),
      ],
    },
  );
  console.log(
    `[ios-desktop] compiled ahead of time in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
  const iconLibrary = iosIconLibrary(options.iconLibrary);
  await bundleIosApp({
    manifest: { id: "desktop", label: "Yore" },
    executable,
    resources,
    out: options.bundle,
    target: options.target,
    version,
    // The desktop's own glyph: the computer the favicon and the desktop's
    // Computer icon show.
    ...(iconLibrary ? { icon: { glyph: DESKTOP_ICON, library: iconLibrary } } : {}),
    ...(options.sign ? { sign: options.sign } : {}),
  });
}

if (import.meta.main) await buildIosDesktop(process.argv.slice(2));
