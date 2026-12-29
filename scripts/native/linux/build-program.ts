// Compiles the Linux desktop and its apps ahead of time, into one program:
//   bun scripts/native/linux/build-program.ts --sources <folder> --out <root>
//
//   usr/lib/yore/yore.aot      the desktop, YoreNet's process and every app
//                              but those in JUST_IN_TIME (just-in-time.ts)
//
// The shared Bun runs it (`bun --aot-program-file=…/yore.aot`, yore-launch.c)
// once for each app, in a process of its own; YORE_PROGRAM says which one. It
// is one file because machine code is about six times the size of its
// JavaScript: compiled apart, the apps took 4 GB, most of it the same toolkit
// 60 times over. Here what they share is there once, on disk and in memory.
//
// It is made in two steps: Bun.build splits the programs into modules they
// share, then the compiler compiles those. `<folder>/<name>/source/` is a
// program's generated source (writeProgramSource). The workers are entries of the
// program, started by the names they have as files.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { compiledResourcePaths } from "../compiled-resource-paths.mjs";
import { packProgram } from "../package-linux-desktop.mjs";
import {
  AUDIO_GRAPH_WORKER,
  RELOCATED_BUILD_PATHS,
  audioGraphWorkerEntry,
  bundleBunModuleWorkers,
  bundleBunPainterWorker,
  webAssemblyImage,
} from "../scriptc/standalone/build-app.ts";
import { repository } from "../scriptc/standalone/build.ts";
import { moduleWorkerEntryName } from "../scriptc/standalone/module-workers.ts";
import { interpretedWebAssembly } from "./just-in-time.ts";

/** What a program's folder says of it (`program.json`). */
export interface ProgramSource {
  /** Its entry, in the folder. */
  readonly entry: string;
  /** The workers its launcher starts by name, files in the folder. */
  readonly named: readonly string[];
  /** The painter programs and audio tasks its workers carry, and the module
   *  workers it starts: all repository paths. */
  readonly painters: readonly string[];
  readonly tasks: readonly string[];
  readonly workers: readonly string[];
  /** The files its code names that hold WebAssembly (`holdsWebAssembly`):
   *  repository paths. */
  readonly webAssembly: readonly string[];
}

export function writeProgramSource(folder: string, program: ProgramSource): void {
  writeFileSync(join(folder, "program.json"), JSON.stringify(program));
}

/** The entry that runs the program YORE_PROGRAM names. */
export function dispatcherSource(entries: ReadonlyMap<string, string>): string {
  return [
    "const programs: Record<string, () => Promise<unknown>> = {",
    ...[...entries].map(
      ([name, entry]) => `  ${JSON.stringify(name)}: () => import(${JSON.stringify(entry)}),`,
    ),
    "};",
    'const name = process.env["YORE_PROGRAM"] ?? "";',
    // What the program starts is not it.
    'delete process.env["YORE_PROGRAM"];',
    "const start = Object.hasOwn(programs, name) ? programs[name] : undefined;",
    "if (!start) {",
    "  console.error(`yore.aot holds no program ${JSON.stringify(name)}`);",
    "  process.exit(64);",
    "}",
    "await start();",
    "",
  ].join("\n");
}

const union = (lists: Iterable<readonly string[]>) => [...new Set([...lists].flat())].sort();

/** The one worker named `name` among `folders`' own, which must be the same but
 *  for its comments: a bundle names the folder it was made in. */
export function sameFile(name: string, folders: readonly string[]): string {
  const found = folders.map((folder) => join(folder, name)).filter((file) => existsSync(file));
  const first = found[0];
  if (!first) throw new Error(`No program has a ${name}`);
  const code = (file: string) => packProgram(readFileSync(file, "utf8"));
  const wanted = code(first);
  for (const other of found.slice(1))
    if (code(other) !== wanted)
      throw new Error(`${first} and ${other} differ, but one program can hold only one ${name}`);
  return first;
}

function succeeded(build: Bun.BuildOutput): Bun.BuildOutput {
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  return build;
}

export async function buildLinuxProgram(sources: string, root: string): Promise<void> {
  const lib = join(resolve(root), "usr/lib/yore");
  const names = readdirSync(sources)
    .filter((name) => existsSync(join(sources, name, "source/program.json")))
    .sort();
  if (!names.length) throw new Error(`No program's source is in ${sources}`);
  const programs = names.map((name) => {
    const folder = resolve(sources, name, "source");
    const program = JSON.parse(readFileSync(join(folder, "program.json"), "utf8")) as ProgramSource;
    return { name, folder, program };
  });
  const folders = programs.map(({ folder }) => folder);
  const work = mkdtempSync(join(tmpdir(), "yore-linux-program-"));
  try {
    const bundle = join(work, "bundle");
    mkdirSync(bundle);
    const began = performance.now();
    const since = () => `${((performance.now() - began) / 1000).toFixed(0)}s`;
    const workers: ReadonlyMap<string, string> = new Map(
      union(programs.map(({ program }) => program.workers)).map((program) => [
        program,
        moduleWorkerEntryName(program),
      ]),
    );
    // Its painter worker and its audio graph worker carry those of every app.
    const tasks = union(programs.map(({ program }) => program.tasks));
    await bundleBunPainterWorker(
      work,
      union(programs.map(({ program }) => program.painters)),
      workers,
      "linux",
    );
    await bundleBunModuleWorkers(
      work,
      workers,
      repository,
      new Map([[AUDIO_GRAPH_WORKER, audioGraphWorkerEntry(tasks)]]),
      "linux",
    );
    const shared = ["painter-worker.mjs", ...workers.values()];
    const own = union(programs.map(({ program }) => program.named)).filter(
      (name) => !shared.includes(name),
    );
    for (const name of shared) copyFileSync(join(work, name), join(bundle, name));
    for (const name of own) copyFileSync(sameFile(name, folders), join(bundle, name));
    const entry = join(work, "main.ts");
    writeFileSync(
      entry,
      dispatcherSource(
        new Map(programs.map(({ name, folder, program }) => [name, join(folder, program.entry)])),
      ),
    );
    const split = succeeded(
      await Bun.build({
        entrypoints: [entry],
        target: "bun",
        format: "esm",
        splitting: true,
        outdir: bundle,
        naming: { entry: "main.mjs", chunk: "chunk-[hash].mjs" },
        define: RELOCATED_BUILD_PATHS,
        plugins: [compiledResourcePaths(repository, workers)],
      }),
    );
    const bytes = split.outputs.reduce((sum, output) => sum + output.size, 0);
    console.log(
      `[linux-program] ${String(names.length)} programs in ${String(split.outputs.length)} modules, ${(bytes / 1e6).toFixed(0)} MB, ${String(shared.length + own.length)} workers (${since()})`,
    );
    // WebAssembly runs in an interpreter unless its code is in the program,
    // which finds it by the module's bytes, whoever reads them.
    const named = union(programs.map(({ program }) => program.webAssembly));
    const interpreted = named.filter(interpretedWebAssembly);
    const image = webAssemblyImage(
      bundle,
      join(lib, "assets"),
      named.filter((path) => !interpretedWebAssembly(path)),
    );
    console.log(
      `[linux-program] ${String(image.modules)} WebAssembly modules, ${(image.bytes / 1e6).toFixed(0)} MB, compiled in; interpreted: ${interpreted.join(", ") || "none"}`,
    );
    const main = join(bundle, "main.mjs");
    writeFileSync(main, [...image.lines, readFileSync(main, "utf8")].join("\n"));
    const compiled = join(work, "yore.aot");
    succeeded(
      await Bun.build({
        entrypoints: [main, ...[...shared, ...own].map((name) => join(bundle, name))],
        root: bundle,
        target: "bun",
        compile: {
          outfile: compiled,
          aot: true,
          // The shared Bun runs it.
          runtime: false,
          // The folder it is started in configures nothing (yore-launch.c).
          autoloadDotenv: false,
          autoloadBunfig: false,
          // Mesa's software renderer compiles its shaders in the app's own
          // process (vendor/bun/build-linux.sh).
          aotAllowExecutableMemory: true,
        },
      }),
    );
    mkdirSync(lib, { recursive: true });
    // Never written over: a program may be running from it.
    const out = join(lib, "yore.aot");
    copyFileSync(compiled, `${out}.new`);
    renameSync(`${out}.new`, out);
    console.log(
      `[linux-program] ${relative(resolve(root), out)}: ${(statSync(out).size / 1e6).toFixed(0)} MB (${since()})`,
    );
  } finally {
    if (!process.env["YORE_KEEP_WORK"]) rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const sources = option("--sources");
  const out = option("--out");
  if (!sources || !out) throw new Error("Expected --sources <folder> --out <root>");
  await buildLinuxProgram(sources, out);
}
