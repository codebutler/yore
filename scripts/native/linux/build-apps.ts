// Builds Yore's apps for Linux into a file tree a package holds:
//   bun scripts/native/linux/build-apps.ts --out <root> [--sources <folder>] [--library <libyore-skia.so>] [--globs <globs2>] [<app> …]
//
//   usr/lib/yore/assets/            what every app reads (fonts, icons, wasm)
//   usr/lib/yore/apps/<id>/         one app's bundle: main.mjs and its workers
//                                   (with --sources, only the apps in
//                                   just-in-time.ts: the others' generated
//                                   source goes to <folder>/<id>, for the one
//                                   program build-program.ts compiles)
//   usr/bin/yore-<id>               a link to yore-launch
//   usr/share/applications/, icons/hicolor/, mime/packages/
//
// No executable is compiled per app: they share one Bun, one copy of the
// native libraries and one set of assets. The native parts (Bun, the
// libraries, yore-launch) are staged by stage-natives.sh. With no app named,
// every app Yore ships is built; one that cannot be is reported, and fails
// the build at the end.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compiledResourcePaths } from "../compiled-resource-paths.mjs";
import { APP_TABLE as DESKTOP_APPS } from "../../../shell/app-table.ts";
import { LINUX_PROGRAMS } from "../../../shell/platforms/linux-programs/table.ts";
import { VISUALS } from "../../../shell/platforms/linux-programs/wallpaper/visuals.ts";
import type { AppManifest } from "../../../sdk/system/apps.ts";
import { folderCategory } from "../../../sdk/system/apps/internal/app-categories.ts";
import { madeAppRegistryFields } from "../../../sdk/system/scripting/internal/droplet-manifest.ts";
import { projectResource } from "../../../sdk/wren/runtime/project-model.ts";
import {
  WAP_RUNNER,
  holdsWebAssembly,
  launcherWorkers,
  stageBundleAssets,
  writeSource,
} from "../scriptc/standalone/build-app.ts";
import {
  MODULE,
  runTimeImportsIn,
  trusted,
  valueGraph,
} from "../scriptc/standalone/module-urls.ts";
import { repository } from "../scriptc/standalone/build.ts";
import { bundleManifest, manifestOnLinux, shippedProjects } from "../scriptc/standalone/bundle.ts";
import { writeHicolorIcon } from "../scriptc/standalone/app-icon.ts";
import {
  appDesktopFile,
  applicationName,
  visualDesktopFile,
  defaultApps,
  appDeclarations,
  mimePackage,
  parseGlobs,
  type LinuxManifest,
} from "./desktop-files.ts";
import { writeProgramSource } from "./build-program.ts";
import { JUST_IN_TIME } from "./just-in-time.ts";
import { shareAssets } from "./share-assets.ts";

const APP_TABLE: Readonly<Record<string, AppManifest>> = { ...DESKTOP_APPS, ...LINUX_PROGRAMS };

/** Apps a Linux system does not get yet, and why. Each would open only to say
 *  it cannot work, or show settings that change nothing on this computer. */
export const NOT_ON_LINUX: Readonly<Record<string, string>> = {
  linux: "an emulated Linux, on a Linux: the Terminal is the system's own",
  tic80: "its engine draws with WebGL, which a standalone app has none of",
  classicube: "its engine draws with WebGL, which a standalone app has none of",
  tuxracer: "its engine draws with WebGL, which a standalone app has none of",
  butler: "its models run on WebGPU, which a standalone app has none of",
  "design-notes": "this desktop cannot say yet what is under the pointer, so no note can be taken",
};

/** Schemes an app's manifest claims that it does not claim on Linux yet, and
 *  why: the system must not hand it their links. */
export const NOT_CLAIMED: Readonly<
  Record<string, { readonly schemes: readonly string[]; readonly reason: string }>
> = {
  surf: {
    schemes: ["http", "https"],
    reason: "its page engine has not run on a GPU yet: a web link is the system's browser's",
  },
};

/** Every app that can be packaged: not the wallpapers and savers, which are
 *  one program, `yore-wallpaper`, told which to run. */
export function packagedAppIds(): string[] {
  const native = Object.entries(APP_TABLE)
    .filter(([, manifest]) => manifest.kind === "app" || manifest.kind === "game")
    .map(([id]) => id);
  const waps = shippedProjects()
    .flatMap(({ file }) => file.project.app.entries.filter((entry) => entry.kind === "app"))
    .map((entry) => entry.id);
  return [...new Set([...native, ...waps])].filter((id) => !(id in NOT_ON_LINUX));
}

/** What app `id` declares, its manifest or the `.wap` it is; null when that is
 *  nothing. */
export function declarationsOf(id: string): Record<string, unknown> | null {
  const native = APP_TABLE[id];
  if (native) return appDeclarations(native);
  for (const { file } of shippedProjects()) {
    const { app } = file.project;
    if (app.entries.some((entry) => entry.id === id))
      return appDeclarations(madeAppRegistryFields(app, id));
  }
  return null;
}

export function linuxManifest(id: string): LinuxManifest {
  const listed = APP_TABLE[id];
  const manifest = listed && manifestOnLinux(listed);
  const { schemes, ...bundled } = bundleManifest(id, true);
  const claimed = schemes?.filter((each) => !NOT_CLAIMED[id]?.schemes.includes(each));
  const base = { ...bundled, ...(claimed ? { schemes: claimed } : {}) };
  if (manifest) {
    const said = { ...manifest, ...manifest.linux };
    return {
      ...base,
      label: said.label,
      ...(manifest.category ? { category: manifest.category } : {}),
      ...(said.description ? { description: said.description } : {}),
      ...(said.keywords ? { keywords: said.keywords } : {}),
      ...(manifest.startMenu === undefined ? {} : { startMenu: manifest.startMenu }),
      ...(manifest.help ? { help: `apps/${id}/help.md` } : {}),
      ...(manifest.packages ? { packages: manifest.packages } : {}),
      ...(manifest.linux?.insteadOf ? { insteadOf: manifest.linux.insteadOf } : {}),
    };
  }
  const wap = shippedProjects().find(({ file }) =>
    file.project.app.entries.some((entry) => entry.id === id),
  )?.wap;
  // A shipped `.wap` names no category: the folder it ships in does.
  const category = wap && folderCategory(dirname(wap.path));
  return {
    ...base,
    ...(category ? { category } : {}),
    ...(helpText(id) ? { help: `apps/${id}/help.md` } : {}),
    ...(wap ? { project: projectPath(id) } : {}),
  };
}

/** Where the project of a shipped Wrench app is installed, for Wrench to open. */
const projectPath = (id: string) => `/usr/lib/yore/assets/apps/${id}/${id}.wap`;

/** The help page of app `id`: its manifest's, or the one inside its `.wap`. */
function helpText(id: string): Uint8Array | null {
  const page = APP_TABLE[id]?.help;
  if (page) return readFileSync(join(repository, page));
  for (const { file } of shippedProjects()) {
    if (file.project.app.entries.some((entry) => entry.id === id))
      return projectResource(file, "Help.md") ?? null;
  }
  return null;
}

/** The source files `programs` (the app's workers) load at run time, with all
 *  that those import. Bun runs them from `<lib>/assets` as they are. */
export function runTimeModules(programs: readonly string[]): string[] {
  const files = new Set<string>();
  let entries = [...programs];
  while (entries.length) {
    const named = new Set<string>();
    for (const file of valueGraph(entries, repository).files) {
      if (trusted(file) || !MODULE.test(file)) continue;
      const source = readFileSync(join(repository, file), "utf8");
      for (const module of runTimeImportsIn(file, source, repository))
        if (!files.has(module)) named.add(module);
    }
    entries = [...named];
    for (const file of entries.length ? valueGraph(entries, repository).files : []) files.add(file);
  }
  return [...files].sort();
}

/** Bundles app `id` into `<lib>/apps/<id>`, adding what it reads to
 *  `<lib>/assets`. With `sources`, one that is compiled ahead of time leaves
 *  its source there instead. */
async function buildLinuxApp(id: string, lib: string, sources?: string): Promise<void> {
  const compiled = sources !== undefined && !(id in JUST_IN_TIME);
  const work = compiled ? join(sources, id) : mkdtempSync(join(tmpdir(), `yore-linux-${id}-`));
  if (compiled) rmSync(work, { recursive: true, force: true });
  try {
    const { resources, entry, wren, workers, painters, tasks, named } = await writeSource(
      id,
      work,
      true,
      undefined,
      "linux",
    );
    const source = dirname(entry);
    const out = join(lib, "apps", id);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    if (compiled)
      writeProgramSource(source, {
        entry: basename(entry),
        named: launcherWorkers(wren),
        painters,
        tasks,
        workers: [...workers.keys()],
        webAssembly: named.filter((path) => holdsWebAssembly(path)),
      });
    else {
      const build = await Bun.build({
        entrypoints: [entry],
        target: "bun",
        format: "esm",
        outdir: out,
        naming: "main.mjs",
        // Names are kept and nothing is packed: a trace from a user's machine
        // reads as the source does.
        plugins: [compiledResourcePaths(repository, workers)],
      });
      if (!build.success) throw new Error(build.logs.map(String).join("\n"));
      if (build.outputs.length !== 1)
        throw new Error(`${id} bundled to ${String(build.outputs.length)} files, not one`);
      for (const name of [...launcherWorkers(wren), ...workers.values()])
        cpSync(join(source, name), join(out, name));
    }
    stageBundleAssets(repository, resources, runTimeModules([...workers.keys()]));
    // A vendored engine goes whole: its own files name each other (a game's
    // data, a second module), which no reading of the app's code finds. A program
    // of the desktop's own runs the system's engine, and names what else it needs.
    for (const name of !(id in LINUX_PROGRAMS) && existsSync(join(resources, "vendor"))
      ? readdirSync(join(resources, "vendor"))
      : [])
      cpSync(join(repository, "vendor", name), join(resources, "vendor", name), {
        recursive: true,
        dereference: true,
      });
    shareAssets(resources, join(lib, "assets"));
  } finally {
    rmSync(compiled ? join(work, "resources") : work, { recursive: true, force: true });
  }
}

function link(target: string, path: string) {
  rmSync(path, { force: true });
  symlinkSync(target, path);
}

async function main(args: readonly string[]) {
  const ids: string[] = [];
  let out: string | undefined;
  let library: string | undefined;
  let sources: string | undefined;
  let globs = "/usr/share/mime/globs2";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--out") out = args[++i];
    else if (arg === "--library") library = args[++i];
    else if (arg === "--sources") sources = resolve(args[++i] ?? "");
    else if (arg === "--globs") globs = args[++i] ?? "";
    else if (arg.startsWith("--")) throw new Error("Unknown option: " + arg);
    else ids.push(arg);
  }
  if (!out) throw new Error("Expected --out <root>");
  const usr = join(resolve(out), "usr");
  const lib = join(usr, "lib/yore");
  const share = join(usr, "share");
  for (const folder of [
    join(usr, "bin"),
    lib,
    join(share, "applications"),
    join(share, "mime/packages"),
  ])
    mkdirSync(folder, { recursive: true });
  // The build machine's shared-mime-info says which types are not Yore's to
  // define.
  const system = parseGlobs(readFileSync(globs, "utf8"));
  const all = packagedAppIds();
  const failed: string[] = [];
  for (const id of ids.length ? ids : [...all, WAP_RUNNER]) {
    const began = performance.now();
    try {
      if (id === WAP_RUNNER) {
        // It is no app of its own: what it runs brings a `.desktop` file.
        await buildLinuxApp(id, lib, sources);
        link("../../bun", join(lib, "apps", id, `yore-${id}`));
        link("../lib/yore/yore-launch", join(usr, "bin", `yore-${id}`));
        console.log(`[linux] ${id} ${((performance.now() - began) / 1000).toFixed(1)}s`);
        continue;
      }
      if (!all.includes(id)) throw new Error("not an app Linux packages");
      const manifest = linuxManifest(id);
      await buildLinuxApp(id, lib, sources);
      // Help reads every app's page, whichever app it is of.
      const help = manifest.help ? helpText(id) : null;
      if (help) {
        mkdirSync(join(lib, "assets/apps", id), { recursive: true });
        writeFileSync(join(lib, "assets/apps", id, "help.md"), help);
      }
      // The process is named for the app, though it runs the shared Bun.
      link("../../bun", join(lib, "apps", id, `yore-${id}`));
      link("../lib/yore/yore-launch", join(usr, "bin", `yore-${id}`));
      const project = shippedProjects().find(({ file }) =>
        file.project.app.entries.some((entry) => entry.id === id),
      )?.wap;
      if (project && manifest.project) {
        const to = join(resolve(out), manifest.project);
        mkdirSync(dirname(to), { recursive: true });
        cpSync(fileURLToPath(project.url), to);
      }
      const name = applicationName(id);
      const dictionary = declarationsOf(id);
      if (dictionary)
        writeFileSync(join(lib, "apps", id, "scripting.json"), JSON.stringify(dictionary));
      writeFileSync(
        join(share, "applications", `${name}.desktop`),
        appDesktopFile(
          dictionary
            ? { ...manifest, dictionary: `/usr/lib/yore/apps/${id}/scripting.json` }
            : manifest,
          system,
        ),
      );
      if (id === "wallpaper")
        for (const each of Object.keys(VISUALS)) {
          const visual = DESKTOP_APPS[each];
          if (!visual) throw new Error(`${each} is no wallpaper of Yore's`);
          writeFileSync(
            join(share, "applications", `${applicationName(each)}.desktop`),
            visualDesktopFile(each, visual),
          );
        }
      if (library)
        await writeHicolorIcon(manifest.icon, name, join(share, "icons/hicolor"), resolve(library));
      console.log(`[linux] ${id} ${((performance.now() - began) / 1000).toFixed(1)}s`);
    } catch (error) {
      failed.push(id);
      console.error(
        `[linux] ${id} FAILED: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  // Every app's types, whichever were built: the package is one.
  writeFileSync(join(share, "mime/packages/yore.xml"), mimePackage(all.map(linuxManifest), system));
  writeFileSync(
    join(share, "applications/yore-mimeapps.list"),
    defaultApps(all.map(linuxManifest), system),
  );
  // No configuration of the folder an app is started in is read (yore-launch.c).
  writeFileSync(join(lib, "bunfig.toml"), "");
  if (!existsSync(join(lib, "bun"))) console.log("[linux] no Bun staged yet: stage-natives.sh");
  if (failed.length) throw new Error("Not built: " + failed.join(", "));
}

if (import.meta.main) await main(process.argv.slice(2));
