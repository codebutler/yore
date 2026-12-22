#!/usr/bin/env bun
// Builds the whole macOS desktop as one executable: compiled by the
// codebutler/bun fork from its template with every native library linked in
// (scripts/native/bun-single-file/build-template.sh), the desktop's workers
// compiled in as entries, and the checkout's resources embedded in the
// executable itself (single-file.ts). Nothing sits beside it.
//
//   <fork bun> scripts/native/scriptc/standalone/build-single-desktop.ts \
//     --template <template> [--sign <identity>] --output <executable> <work dir>
//
// It is packaged the way the iOS desktop is (build-ios-desktop.ts): the
// painter programs, audio tasks and module workers its code starts are read
// from its import graph and compiled in, the app entries its manifests name
// are compiled into the app worker's bundle, and the tracked files under the
// content roots the packaged desktop reads at run time are staged whole, less
// TypeScript. Its launch is the packaged macOS desktop's: a session
// supervisor over sessions in fresh processes (bun-single-desktop.ts).
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { contentFiles } from "./build-ios-desktop.ts";
import { moduleWorkerEntryName, packagedWorkers } from "./module-workers.ts";
import { painterWorkerModules } from "./painter-workers.ts";
import { audioTaskModules } from "./audio-tasks.ts";
import { appWorkerEntries } from "./app-worker-entries.ts";
import { signSingleExecutable, writeEmbeddedResources } from "./single-file.ts";

/** The desktop's launcher, the executable's main entry. */
const LAUNCHER = "scripts/native/scriptc/standalone/bun-single-desktop.ts";
/** What its main thread runs that is not the launcher's own (whose workers
 *  are compiled in by name): the desktop session and its service workers. */
const DESKTOP = ["scripts/native/desktop-session.ts", "scripts/native/service-worker-factories.ts"];

function flags(args: readonly string[]) {
  let template: string | null = null;
  let output: string | null = null;
  let sign: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const value = () => {
      const next = args[++i];
      if (!next) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === "--template") template = resolve(value());
    else if (arg === "--output") output = resolve(value());
    else if (arg === "--sign") sign = value();
    else rest.push(arg);
  }
  const work = rest[0];
  if (!template || !output || !work)
    throw new Error(
      "Usage: build-single-desktop.ts --template <template> [--sign <identity>] --output <executable> <work dir>",
    );
  return { template, output, sign, work: resolve(work) };
}

export async function buildSingleDesktop(args: readonly string[]) {
  const options = flags(args);
  const source = join(options.work, "source");
  // Staged beside the entries, so they embed at the module root's app/.
  const resources = join(source, "app");
  rmSync(source, { recursive: true, force: true });
  mkdirSync(resources, { recursive: true });

  const graph = DESKTOP;
  const painters = painterWorkerModules(graph);
  const tasks = audioTaskModules(graph);
  const apps = appWorkerEntries(graph);
  const packaged = packagedWorkers(graph, [...painters, ...tasks]);
  const workers: ReadonlyMap<string, string> = new Map(
    packaged.programs.map((program) => [program, moduleWorkerEntryName(program)]),
  );
  if (apps.length && !workers.has(APP_WORKER))
    throw new Error(
      `${String(apps.length)} apps name a worker entry, but the desktop starts no ${APP_WORKER}`,
    );
  console.log(
    `[single-desktop] ${String(painters.length)} painter programs, ${String(tasks.length)} audio tasks, ${String(workers.size)} module workers, ${String(apps.length)} app worker entries`,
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
  const embedded = writeEmbeddedResources(source, resources);
  console.log(`[single-desktop] embedding ${String(embedded.length)} resources`);

  await bundleBunSvgRasterWorker(source);
  await bundleBunPainterWorker(source, painters, workers, "single");
  await bundleBunModuleWorkers(
    source,
    workers,
    repository,
    new Map([
      [AUDIO_GRAPH_WORKER, audioGraphWorkerEntry(tasks)],
      [APP_WORKER, appWorkerEntry(apps)],
    ]),
    "single",
  );
  await bundleBunWrenWorker(
    source,
    workers,
    "single",
    fileURLToPath(new URL("./bun-desktop-wren-worker.ts", import.meta.url)),
  );
  const entry = join(source, "main.ts");
  writeFileSync(
    entry,
    [
      ...packagedResourceRootLines("single"),
      'const { embedded } = await import("./resources.ts");',
      'if (embedded.length === 0) throw new Error("No embedded resources");',
      "const { runBunSingleDesktop } = await import(" +
        JSON.stringify(join(repository, LAUNCHER)) +
        ");",
      "await runBunSingleDesktop(process.argv.slice(2));",
      "",
    ].join("\n"),
  );
  const started = performance.now();
  await compileWithBun(
    entry,
    ["svg-raster-worker.mjs", "painter-worker.mjs", "wren-worker.mjs"],
    options.output,
    false,
    workers,
    options.template,
    undefined,
    true,
  );
  console.log(
    `[single-desktop] compiled in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
  signSingleExecutable(options.output, options.sign);
}

if (import.meta.main) await buildSingleDesktop(process.argv.slice(2));
