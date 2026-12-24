import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import { madeAppRegistryFields } from "../../../../sdk/system/scripting/internal/droplet-manifest.ts";
import { GENERATED_MODULES } from "../../../../sdk/wren/generated/index.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "../../../../sdk/wren/stdlib-files.ts";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";
import { buildStandalone, repository } from "./build.ts";
import {
  bundleApp,
  bundleManifest,
  bundleVersion,
  manifestOnLinux,
  packagedApp,
} from "./bundle.ts";
import { bundleIosApp, iosIconLibrary, type IosTarget } from "./ios-bundle.ts";
import { compiledResourcePaths } from "../../compiled-resource-paths.mjs";
import { verifiedNativeBuild } from "../../package-compiled-desktop.mjs";
import { verifiedYogaBuild } from "../yoga/verify-build.ts";
import { ALLOW_STALE_FLAG, requireCurrentTemplate } from "../../bun-ios/template-stamp.ts";
import { preparedYogaLibrary } from "../yoga/library.ts";
import { packageRows, reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";
import { closeWrenModules, programWren } from "./wren-modules.ts";
import { painterWorkerModules } from "./painter-workers.ts";
import { audioTaskModules } from "./audio-tasks.ts";
import {
  folderContents,
  moduleWorkerEntryName,
  packagedWorkers,
  type PackagedWorkers,
} from "./module-workers.ts";
import {
  EMBEDDED_ASSET_NAMING,
  signSingleExecutable,
  writeEmbeddedResources,
} from "./single-file.ts";

/** A `.wap` a package can be built from: where the desktop lists it, and
 *  its file. */
export interface PackagedWapFile {
  /** Its path in the desktop's `/Apps` (the made app's installed path). */
  readonly path: string;
  /** Its file, as a `file:` URL. */
  readonly url: string;
  /** The Wrench libraries its project imports: each file's `file:` URL by
   *  the name the imports give it (`@libraries/Card Table.wrench`). The
   *  package carries their texts. */
  readonly libraries?: Readonly<Record<string, string>>;
}

/** What `writeAppPackage` wrote. */
export interface WrittenPackage {
  readonly id: string;
  readonly kind: "manifest" | "wap";
  /** Repository files the bundle carries beside the executable. */
  readonly assets: readonly string[];
  /** The repository-relative modules whose import graph chooses the
   *  package's service bindings (service-bindings.ts): a native app's
   *  manifest; a Wrench package's carried host adapters and its run time. */
  readonly bindingEntries: readonly string[];
}

/** A Wrench package's run time as the emitted package reaches it: the
 *  `.wap` → manifest rows the package registers, whose module loads the
 *  made app (sdk/wren/runtime/made-app.ts). */
const WREN_RUN_ENTRIES = ["shell/wrap-app-manifest.ts"];

/** The id of the package that runs any `.wap` (writeWapRunner). */
export const WAP_RUNNER = "wap";

/** Why a `.wap` entry is not packaged. */
const APPS_ONLY = "standalone packages run apps only";

/** The `.wap` whose entries include `id`, from `waps`. */
function findWap(id: string, waps: readonly PackagedWapFile[]) {
  for (const wap of waps) {
    const body = readFileSync(fileURLToPath(wap.url), "utf8");
    const project = parseProject(body);
    if (project.project.app.entries.some((entry) => entry.id === id)) return { wap, body, project };
  }
  return null;
}

/** The package module of a `.wap` app: its rows (`installedWrapRows`, over
 *  the project text the package carries) as the catalog. Writes the reduced
 *  bindings source beside it (`wren-bindings.ts`). */
async function writeWapPackage(
  id: string,
  destination: string,
  { wap, body, project }: NonNullable<ReturnType<typeof findWap>>,
): Promise<WrittenPackage> {
  const entries = project.project.app.entries;
  const own = entries.find((entry) => entry.id === id);
  if (own && own.kind !== "app") throw new Error(`${id} is a ${own.kind}: ${APPS_ONLY}`);
  for (const entry of entries)
    if (entry.kind === "wallpaper" || entry.kind === "saver")
      console.log(`skipped ${entry.id} (${entry.kind}): ${APPS_ONLY}`);
  // Trusted as a native app is: the desktop's own, and its text is in the
  // program, where only what may replace the program can change it.
  const shipped = SHIPPED_WRAP_PROJECTS.includes(wap);
  const reached = await programWren(
    project,
    Object.fromEntries(
      Object.entries(wap.libraries ?? {}).map(([name, url]) => [
        name,
        readFileSync(fileURLToPath(url), "utf8"),
      ]),
    ),
  );
  const modules = closeWrenModules(reached.imports);
  // The host adapters of the carried generated modules (a module whose
  // classes have no host side, generated so, has none).
  const library = GENERATED_MODULES.map((module) => module.path);
  const carried = modules.filter((module) => library.includes(module));
  const hosts = carried
    .map((module) => `sdk/wren/generated/${module}/host.ts`)
    .filter((host) => existsSync(join(repository, host)));
  writeFileSync(
    join(dirname(destination), "wren-bindings.ts"),
    [
      `// The Wren bindings ${JSON.stringify(own?.label ?? id)} carries: the generated modules its`,
      "// program reaches (wren-modules.ts), their descriptors, and only their host",
      "// adapters. The desktop library's other modules are named, never imported.",
      "import type { GeneratedBindingsSource } from " +
        JSON.stringify(join(repository, "sdk/wren/generated-bindings-source.ts")) +
        ";",
      ...carried.map(
        (module, i) =>
          `import { MODULE as m${String(i)} } from ${JSON.stringify(join(repository, `sdk/wren/generated/${module}/index.ts`))};`,
      ),
      "export const wrenBindings: GeneratedBindingsSource = {",
      `  name: ${JSON.stringify(own?.label ?? id)},`,
      "  complete: false,",
      `  modules: ${JSON.stringify(modules)},`,
      `  generated: [${carried.map((_, i) => `m${String(i)}`).join(", ")}],`,
      `  libraryModules: ${JSON.stringify(library)},`,
      "  async load() {",
      "    const hosts = await Promise.all([",
      ...hosts.map((host) => `      import(${JSON.stringify(join(repository, host))}),`),
      "    ]);",
      "    return hosts.flatMap((host) => host.bindings);",
      "  },",
      "};",
      "",
    ].join("\n"),
  );
  const entryModules = [...hosts, ...WREN_RUN_ENTRIES];
  const companions = await companionApps(entryModules, [INSTALLING]);
  const beside = companionSource(companions);
  writeFileSync(
    destination,
    [
      ...beside.imports,
      "import { parseProject } from " +
        JSON.stringify(join(repository, "sdk/wren/runtime/project-model.ts")) +
        ";",
      "import { installedWrapRows } from " +
        JSON.stringify(join(repository, "shell/wrap-app-manifest.ts")) +
        ";",
      "import type { AppPackage } from " +
        JSON.stringify(fileURLToPath(new URL("./package.ts", import.meta.url))) +
        ";",
      "// The project the app runs and the Wrench libraries it imports, carried in",
      "// the executable.",
      `const body = ${JSON.stringify(body)};`,
      `const libraries: Readonly<Record<string, string>> = ${JSON.stringify(reached.libraries)};`,
      "const carried = { text: () => Promise.resolve(body), libraries };",
      "export const appPackage: AppPackage = {",
      `  initialApp: ${JSON.stringify(id)},`,
      "  catalog: {",
      "    ...Object.fromEntries(",
      `      installedWrapRows(${JSON.stringify(wap.path)}, parseProject(body), carried, ${String(shipped)}).filter(`,
      `        ([entry]) => entry === ${JSON.stringify(id)},`,
      "      ),",
      "    ),",
      ...beside.rows.map((row) => `    ${row},`),
      "  },",
      "};",
      "",
    ].join("\n"),
  );
  return {
    id,
    kind: "wap",
    assets: [
      ...new Set([
        "vendor/wren/wren.wasm",
        ...STDLIB_FILES,
        ...Object.values(STDLIB_MODULE_FILES),
        // Its About dialog's license files, as a native manifest's.
        ...(madeAppRegistryFields(project.project.app, id).credits ?? []).flatMap(
          (credit) => credit.licenseFiles ?? [],
        ),
      ]),
    ].sort(),
    bindingEntries: [...entryModules, ...companions.map((companion) => manifestPath(companion))],
  };
}

/** The package that runs any `.wap` file (`yore-wap`, Linux): the project is
 *  read when it starts, from the file `$YORE_WAP` names, so it carries the
 *  whole desktop library. */
function writeWapRunner(destination: string): WrittenPackage {
  const module = (path: string) => JSON.stringify(join(repository, path));
  writeFileSync(
    join(dirname(destination), "wren-bindings.ts"),
    `export { fullGeneratedBindings as wrenBindings } from ${module("sdk/wren/full-generated-bindings.ts")};\n`,
  );
  writeFileSync(
    destination,
    [
      `import { readWapPackage } from ${module("scripts/native/linux/wap-package.ts")};`,
      `import { manifest as setup } from ${module(manifestPath("installer"))};`,
      "export const appPackage = readWapPackage(process.env, { installer: setup });",
      "",
    ].join("\n"),
  );
  return {
    id: WAP_RUNNER,
    kind: "wap",
    assets: [
      "vendor/wren/wren.wasm",
      ...STDLIB_FILES,
      ...Object.values(STDLIB_MODULE_FILES),
    ].sort(),
    bindingEntries: ["sdk/wren/generated/host.ts", ...WREN_RUN_ENTRIES, manifestPath("installer")],
  };
}

/** What installs disc packages: Setup does it, which ensureDisc opens. */
const INSTALLING = "sdk/system/packages/internal/install.ts";
/** The Wren library, whole: a script may ask for a package
 *  (`Packages.install`, `Program.disc`). A Wrench package carries only the
 *  modules its program imports. */
const WREN_LIBRARY = "sdk/wren/generated-bindings-source.ts";

/** The apps a package carries beside its own, by what its code reaches from
 *  `entries`: one that reaches any of `services` carries Setup. */
async function companionApps(
  entries: readonly string[],
  services: readonly string[],
): Promise<string[]> {
  const setup = services.map((service) => ({ service, binding: "setup" }));
  return (await reachedBindings(entries, setup)).length ? ["installer"] : [];
}

/** The emitted imports of `companions`' manifests, and their catalog rows. */
function companionSource(companions: readonly string[]): { imports: string[]; rows: string[] } {
  return {
    imports: companions.map(
      (companion, i) =>
        `import { manifest as companion${String(i)} } from ${JSON.stringify(join(repository, manifestPath(companion)))};`,
    ),
    rows: companions.map((companion, i) => `${JSON.stringify(companion)}: companion${String(i)}`),
  };
}

/** Where app `id`'s manifest is, in the repository. */
const manifestPath = (id: string, linux = false) =>
  `${packagedApp(id, linux)?.folder ?? `apps/${id}`}/manifest.ts`;

/** Writes the package module of app `id` to `destination`: a native app's
 *  manifest from the desktop catalog, or a Wrench app's `.wap` (from
 *  `waps`, the shipped ones unless given). */
export async function writeAppPackage(
  id: string,
  destination: string,
  {
    waps = SHIPPED_WRAP_PROJECTS,
    linux = false,
  }: { readonly waps?: readonly PackagedWapFile[]; readonly linux?: boolean } = {},
): Promise<WrittenPackage> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("Invalid app ID: " + id);
  const manifest = packagedApp(id, linux)?.manifest;
  if (manifest) {
    const path = manifestPath(id, linux);
    const source = join(repository, path);
    const candidate: unknown = await import(pathToFileURL(source).href);
    if (
      !candidate ||
      typeof candidate !== "object" ||
      !("manifest" in candidate) ||
      candidate.manifest !== manifest
    )
      throw new Error("Manifest does not match the desktop catalog: " + id);
    const differs = linux && manifest.onLinux !== undefined;
    const here = differs ? manifestOnLinux(manifest) : manifest;
    const companions = await companionApps([path], [INSTALLING, WREN_LIBRARY]);
    const beside = companionSource(companions);
    writeFileSync(
      destination,
      [
        "import { manifest } from " + JSON.stringify(source) + ";",
        ...beside.imports,
        "import type { AppPackage } from " +
          JSON.stringify(fileURLToPath(new URL("./package.ts", import.meta.url))) +
          ";",
        `export const appPackage:AppPackage={initialApp:${JSON.stringify(id)},catalog:{${[
          `${JSON.stringify(id)}: ${differs ? "{ ...manifest, ...manifest.onLinux }" : "manifest"}`,
          ...beside.rows,
        ].join(", ")}}};`,
        "",
      ].join("\n"),
    );
    const carried = [here, ...companions.map((companion) => APP_TABLE[companion])];
    const assets = [
      ...new Set([
        ...carried.flatMap((each) =>
          (each?.credits ?? []).flatMap((credit) => credit.licenseFiles ?? []),
        ),
        ...carried.flatMap((each) => declaredContent(each?.content ?? [])),
      ]),
    ].sort();
    return {
      id,
      kind: "manifest",
      assets,
      bindingEntries: [path, ...companions.map((companion) => manifestPath(companion))],
    };
  }
  if (id === WAP_RUNNER) return writeWapRunner(destination);
  const wap = findWap(id, waps);
  if (wap) return writeWapPackage(id, destination, wap);
  throw new Error("Unknown packaged app: " + id);
}

/** The repository files a manifest's `content` declares: each file, and
 *  every file under each folder (`/`). A declared path that does not exist
 *  fails the build rather than ship an app that fails where it reads it. */
export function declaredContent(content: readonly string[], root = repository): string[] {
  const files: string[] = [];
  for (const path of content) {
    const folder = path.endsWith("/");
    const bare = folder ? path.slice(0, -1) : path;
    const at = resolve(root, bare);
    if (relative(root, at).startsWith("..") || !bare)
      throw new Error(`Declared content escapes the repository: ${path}`);
    if (!existsSync(at)) throw new Error(`Declared content does not exist: ${path}`);
    const isFolder = statSync(at).isDirectory();
    if (isFolder !== folder)
      throw new Error(
        `Declared content ${path} is a ${isFolder ? "folder: end it with /" : "file: drop the /"}`,
      );
    if (folder) files.push(...folderContents(bare, root).files);
    else files.push(bare);
  }
  return files;
}

/** Shared UI assets every standalone app carries: core font faces, icons
 *  (SVGs, manifests, and packed `.picon` icons), and cursors. */
export function sharedUiAssets(): string[] {
  const assets = new Set(coreFontFilePaths());
  for (const folder of ["img/icons", "img/cursors"]) {
    for (const entry of readdirSync(join(repository, folder), {
      withFileTypes: true,
      recursive: true,
    })) {
      if (entry.isFile() && /\.(svg|json|png|picon)$/i.test(entry.name))
        assets.add(relative(repository, join(entry.parentPath, entry.name)));
    }
  }
  return [...assets].sort();
}

/** Copies every repo-relative asset in `assets` from `root` into `destination`
 *  preserving its path so `Contents/Resources/app` is self-contained without
 *  the build checkout. */
export function stageBundleAssets(
  root: string,
  destination: string,
  assets: readonly string[],
): void {
  const base = resolve(root);
  const out = resolve(destination);
  for (const asset of new Set(assets)) {
    const source = resolve(base, asset);
    const rel = relative(base, source);
    if (!rel || rel.startsWith("..") || rel.includes("\0"))
      throw new Error(`Bundled asset escapes repository root: ${asset}`);
    const target = join(out, rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}

/** Where a Bun-compiled app's bundle keeps its parts: a macOS `.app`
 *  (`Contents/MacOS/<id>`, `Contents/Resources/app`, the Skia library in
 *  `Contents/Resources/native`), an iOS `.app`, flat (`<App>.app/<id>`,
 *  `<App>.app/app`, Skia linked into the executable), a single macOS
 *  executable (`single`): the resources embedded in it (`/$bunfs/root/app`,
 *  beside its compiled entries) and every native library linked into it, or
 *  Linux's shared runtime, where no executable is compiled: one Bun
 *  (`<root>/bun`) runs each app, from the one program compiled ahead of time
 *  (`<root>/yore.aot`) or a bundle of its own (`<root>/apps/<id>/main.mjs`),
 *  and every app reads the same resources (`<root>/assets`) and native
 *  library (`<root>/libyore-skia.so`), beside that Bun. */
export type PackagedLayout = "macos" | "ios" | "single" | "linux";

/** Prelude emitted at the top of Bun-compiled standalone entries (main.ts and
 *  each worker's entry): installs the bundle's resource folder (`layout`'s)
 *  as `Symbol.for("yore.packaged.resources")` and its Skia library as
 *  `Symbol.for("yore.packaged.native")` before any module that reads them
 *  loads, never baking in the build checkout; and the executable's module
 *  root, where its compiled entries are, as
 *  `Symbol.for("yore.packaged.modules")` (a module worker's URL names its
 *  entry there, compiled-resource-paths.mjs). Every entry sits at that root,
 *  and `Bun.main` is the running realm's entry. */
export function packagedResourceRootLines(layout: PackagedLayout = "macos"): string[] {
  if (layout === "linux")
    return packagedRootLines(
      '__yoreJoin(__yoreDirname(process.execPath), "assets")',
      '__yoreJoin(__yoreDirname(process.execPath), "libyore-skia.so")',
    );
  const resources =
    layout === "single"
      ? '__yoreJoin(__yoreDirname(Bun.main), "app")'
      : layout === "ios"
        ? '__yoreJoin(__yoreDirname(process.execPath), "app")'
        : '__yoreJoin(__yoreResolve(__yoreDirname(process.execPath), ".."), "Resources/app")';
  const native =
    layout === "ios" || layout === "single"
      ? "process.execPath"
      : '__yoreJoin(__yoreResolve(__yoreDirname(process.execPath), ".."), "Resources/native/libyore-skia.dylib")';
  return packagedRootLines(resources, native);
}

/** The prelude itself, over the expressions of the two paths. */
function packagedRootLines(resources: string, native: string): string[] {
  return [
    'import { dirname as __yoreDirname, join as __yoreJoin, resolve as __yoreResolve } from "node:path";',
    'import { pathToFileURL as __yorePathToFileURL } from "node:url";',
    `if (!Reflect.set(globalThis, Symbol.for("yore.packaged.resources"), __yorePathToFileURL(${resources} + "/").href)) throw new TypeError("Cannot install packaged resource root");`,
    `if (!Reflect.set(globalThis, Symbol.for("yore.packaged.native"), ${native})) throw new TypeError("Cannot install packaged native library");`,
    'if (!Reflect.set(globalThis, Symbol.for("yore.packaged.modules"), new URL(".", __yorePathToFileURL(Bun.main)).href)) throw new TypeError("Cannot install packaged module root");',
  ];
}

/** The bundling flags of a build: `--bundle <out>.app` with the
 *  `--library <libyore-skia.dylib>` (and optional `--rtc <dylib>`) it
 *  carries, `--version <version>` (package.json's when absent; one is
 *  required), `--bun` for a Bun-compiled executable instead of ScriptC's, and
 *  `--aot` (with `--bun`) to have Bun compile it to machine code ahead of time.
 *  A `--bun` bundle always carries native Yoga (libyore-yoga.dylib): built
 *  from the checkout by the repository's route (yoga/library.ts) unless
 *  `--yoga <libyore-yoga.dylib>` names a build, which must match the
 *  checkout. `--yoga-source <archive>` gives the route Yoga's pinned source
 *  archive the first time. `--loop appkit` (with `--bun`) bakes
 *  `YORE_NATIVE_LOOP=appkit` into the app and refuses a Bun without the
 *  idle-wait hook (vendor/bun/README.md). What remains are the positional
 *  arguments. */
function bundleFlags(args: readonly string[]) {
  const rest: string[] = [];
  const flags: {
    bundle?: string;
    library?: string;
    rtc?: string;
    yoga?: string;
    yogaSource?: string;
    version?: string;
    bun: boolean;
    aot: boolean;
    loop?: "appkit";
    /** An iOS app (`--ios-sim <template>` / `--ios <template>`): made from
     *  the iOS Bun template the native host is linked into. */
    ios?: { readonly target: IosTarget; readonly template: string };
    /** A single macOS executable (`--single <template>`): made from the
     *  fork-Bun template the native host is linked into
     *  (scripts/native/bun-single-file/build-template.sh), written to
     *  `--output <file>`. */
    single?: string;
    output?: string;
    /** `--allow-stale-template`: build against an iOS template whose stamp
     *  names other native sources than the checkout's (template-stamp.ts),
     *  printing what differs. */
    allowStaleTemplate?: boolean;
    sign?: string;
    /** The macOS Skia library an iOS build draws its app icon with. */
    iconLibrary?: string;
  } = { bun: false, aot: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--ios-sim" || arg === "--ios") {
      const value = args[++i];
      if (!value) throw new Error(`${arg} needs the iOS Bun template`);
      flags.ios = { target: arg === "--ios" ? "device" : "simulator", template: resolve(value) };
    } else if (arg === "--single" || arg === "--output") {
      const value = args[++i];
      if (!value) throw new Error(`${arg} needs a path`);
      flags[arg.slice(2) as "single" | "output"] = resolve(value);
    } else if (arg === ALLOW_STALE_FLAG) {
      flags.allowStaleTemplate = true;
    } else if (arg === "--sign") {
      const value = args[++i];
      if (!value) throw new Error("--sign needs a codesign identity");
      flags.sign = value;
    } else if (arg === "--icon-library") {
      const value = args[++i];
      if (!value) throw new Error("--icon-library needs a macOS libyore-skia.dylib");
      flags.iconLibrary = resolve(value);
    } else if (arg === "--bun") flags.bun = true;
    else if (arg === "--aot") flags.aot = true;
    else if (arg === "--loop") {
      const value = args[++i];
      if (value !== "appkit") throw new Error("--loop takes appkit (the default loop polls)");
      flags.loop = value;
    } else if (arg === "--version") {
      const value = args[++i];
      if (!value) throw new Error("--version needs a version");
      flags.version = value;
    } else if (arg === "--yoga-source") {
      const value = args[++i];
      if (!value) throw new Error("--yoga-source needs a path");
      flags.yogaSource = resolve(value);
    } else if (arg === "--bundle" || arg === "--library" || arg === "--rtc" || arg === "--yoga") {
      const value = args[++i];
      if (!value) throw new Error(`${arg} needs a path`);
      flags[arg.slice(2) as "bundle" | "library" | "rtc" | "yoga"] = resolve(value);
    } else rest.push(arg);
  }
  if (flags.ios) {
    // The native host, Yoga and SDL are linked into the template: there is
    // no library to carry, and an iOS loop polls.
    if (!flags.bun || !flags.aot)
      throw new Error("An iOS app is a Bun build compiled ahead of time: give --bun --aot");
    if (!flags.bundle) throw new Error("An iOS app builds a bundle: give --bundle");
    if (flags.library || flags.rtc || flags.yoga || flags.yogaSource || flags.loop)
      throw new Error(
        "An iOS app's native code is linked into its template: drop --library, --rtc, --yoga, --yoga-source and --loop",
      );
    return { flags, rest };
  }
  if (flags.single) {
    // One file: no bundle, no library beside it, nothing to carry.
    if (!flags.bun) throw new Error("A single executable is a Bun build: give --bun");
    if (!flags.output) throw new Error("A single executable needs --output <file>");
    if (flags.bundle || flags.library || flags.rtc || flags.yoga || flags.yogaSource)
      throw new Error(
        "A single executable's native code is linked into its template: drop --bundle, --library, --rtc, --yoga and --yoga-source",
      );
    if (flags.allowStaleTemplate || flags.iconLibrary)
      throw new Error(
        `${ALLOW_STALE_FLAG} and --icon-library are about an iOS app: drop them from a single executable`,
      );
    return { flags, rest };
  }
  if (flags.output) throw new Error("--output names a single executable: give --single");
  if (flags.sign) throw new Error("--sign signs an iOS app or a single executable");
  if (flags.allowStaleTemplate)
    throw new Error(`${ALLOW_STALE_FLAG} is about an iOS template: give --ios-sim or --ios`);
  if (flags.iconLibrary) throw new Error("--icon-library draws an iOS app's icon: give --ios");
  if (flags.bundle && !flags.library) throw new Error("--bundle needs --library");
  if (flags.bun && !flags.bundle) throw new Error("--bun builds a bundle: give --bundle");
  if (flags.aot && !flags.bun) throw new Error("--aot is a Bun build: give --bun");
  if (flags.loop && !flags.bun) throw new Error("--loop appkit is a Bun build: give --bun");
  if (flags.yoga && !flags.bun) throw new Error("--yoga is for a Bun build: give --bun");
  if (flags.yogaSource && (!flags.bun || flags.yoga))
    throw new Error("--yoga-source is for a Bun build's own native Yoga: give --bun, not --yoga");
  return { flags, rest };
}

/** The packaged app's entry (main.ts): its package, the launcher, and the
 *  optional bindings its code reaches (service-bindings.ts), imported by
 *  path. A Wrench package's entry also binds its reduced bindings source
 *  and its Wren worker. */
export async function mainEntrySource(
  written: WrittenPackage,
  { bun, loop, layout = "macos" }: { bun: boolean; loop?: "appkit"; layout?: PackagedLayout },
): Promise<string> {
  const wren = written.kind === "wap";
  const bindings = [
    ...new Set(
      packageRows(await reachedBindings(written.bindingEntries, SERVICE_BINDINGS), {
        kind: written.kind,
        bun,
        linux: layout === "linux",
      }).map((row) => join(repository, row.binding)),
    ),
  ];
  return bun
    ? [
        // The loop's mode (`--loop appkit`), before the macOS loop's module
        // reads it; the environment may still choose another.
        ...(loop ? [`process.env["YORE_NATIVE_LOOP"] ??= ${JSON.stringify(loop)};`] : []),
        // The resource root is set from the bundle's resource folder before
        // any module that reads it loads.
        ...packagedResourceRootLines(layout),
        // A single executable embeds its resources: importing them puts
        // them in the executable (single-file.ts).
        ...(layout === "single"
          ? [
              'const { embedded } = await import("./resources.ts");',
              'if (embedded.length === 0) throw new Error("No embedded resources");',
            ]
          : []),
        'const { appPackage } = await import("./package.ts");',
        ...(wren
          ? [
              'const { wrenBindings } = await import("./wren-bindings.ts");',
              "const { bindPackagedWren } = await import(" +
                JSON.stringify(fileURLToPath(new URL("./wren.ts", import.meta.url))) +
                ");",
            ]
          : []),
        layout === "linux"
          ? "const { runLinuxPackagedApp: runBunPackagedApp } = await import(" +
            JSON.stringify(join(repository, "scripts/native/linux/launcher.ts")) +
            ");"
          : layout === "ios"
            ? "const { runBunIosPackagedApp: runBunPackagedApp } = await import(" +
              JSON.stringify(fileURLToPath(new URL("./bun-ios-launcher.ts", import.meta.url))) +
              ");"
            : "const { runBunPackagedApp, linkedLibraries } = await import(" +
              JSON.stringify(fileURLToPath(new URL("./bun-launcher.ts", import.meta.url))) +
              ");",
        "const bindings = (await Promise.all([" +
          bindings.map((path) => `import(${JSON.stringify(path)})`).join(",") +
          "])).map((module) => module.default);",
        `await runBunPackagedApp(appPackage, bindings${wren ? ", (createWorker) => bindPackagedWren(createWorker, wrenBindings)" : layout === "single" ? ", undefined" : ""}${layout === "single" ? ", linkedLibraries()" : ""});`,
        "",
      ].join("\n")
    : [
        'import { appPackage } from "./package.ts";',
        'import { Worker } from "node:worker_threads";',
        "import { runPackagedApp } from " + JSON.stringify(launchEntryPath()) + ";",
        ...bindings.map((path, i) => `import binding${String(i)} from ${JSON.stringify(path)};`),
        ...(wren
          ? [
              'import { wrenBindings } from "./wren-bindings.ts";',
              "import { bindPackagedWren } from " +
                JSON.stringify(fileURLToPath(new URL("./wren.ts", import.meta.url))) +
                ";",
            ]
          : []),
        // A Wrench package's Wren workers go to the launcher, which stops
        // them before the static Skia they draw with is disposed.
        'await runPackagedApp(appPackage,()=>new Worker(new URL("./bidi-worker.mjs",import.meta.url)),[' +
          bindings.map((_, i) => `binding${String(i)}`).join(",") +
          "]" +
          (wren
            ? ',()=>bindPackagedWren(()=>new Worker(new URL("./wren-worker.ts",import.meta.url)),wrenBindings)'
            : "") +
          ");",
        "",
      ].join("\n");
}

/** What a bundled worker's CommonJS modules see as `__dirname` and
 *  `__filename`. A worker is bundled before the executable is compiled, and
 *  Bun writes a module's own absolute path into the bundle for them
 *  (canvaskit.cjs's shim reads both), in the workers bundled first and in
 *  the executable's own graph, so every packaged executable carried the
 *  build machine's checkout path. The executable's module root says the
 *  same thing a compiled module's would, and nothing reads the files there. */
export const RELOCATED_BUILD_PATHS: Readonly<Record<string, string>> = {
  __dirname: JSON.stringify("/$bunfs/root"),
  __filename: JSON.stringify("/$bunfs/root/index.js"),
};

/** Bundles the Bun build's Wren worker (bun-wren-worker.ts) into
 *  `<source>/wren-worker.mjs`. A worker is a realm of its own, so its entry
 *  sets the resource root before anything that reads it loads, as main.ts
 *  does; its modules read their resources (wren.wasm, the hand-written
 *  library modules) from that root. */
export async function bundleBunWrenWorker(
  source: string,
  workers: ReadonlyMap<string, string> = new Map(),
  layout: PackagedLayout = "macos",
  /** The worker's composition (a desktop's carries the debugger). */
  program = fileURLToPath(new URL("./bun-wren-worker.ts", import.meta.url)),
) {
  const entry = join(source, "wren-worker-entry.ts");
  writeFileSync(
    entry,
    [
      ...packagedResourceRootLines(layout),
      "await import(" + JSON.stringify(program) + ");",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    define: RELOCATED_BUILD_PATHS,
    outdir: source,
    naming: "wren-worker.mjs",
    plugins: [compiledResourcePaths(repository, workers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  // One file: the bundle carries only it, so a split-off chunk would be lost.
  if (build.outputs.length !== 1)
    throw new Error(`The Wren worker bundled to ${String(build.outputs.length)} files, not one`);
  return join(source, "wren-worker.mjs");
}

/** Bundles the Bun build's painter worker (bun-painter-worker.ts) into
 *  `<source>/painter-worker.mjs`, with `programs` (the repo-relative painter
 *  programs the app can start, painter-workers.ts) compiled in: an executable
 *  runs no code from disk, so the program a canvas names is looked up in it.
 *  The worker sets the resource root first, as main.ts does. */
export async function bundleBunPainterWorker(
  source: string,
  programs: readonly string[],
  workers: ReadonlyMap<string, string> = new Map(),
  layout: PackagedLayout = "macos",
) {
  const entry = join(source, "painter-worker-entry.ts");
  writeFileSync(
    entry,
    [
      ...packagedResourceRootLines(layout),
      "const { servePackagedPainterWorker } = await import(" +
        JSON.stringify(fileURLToPath(new URL("./bun-painter-worker.ts", import.meta.url))) +
        ");",
      "servePackagedPainterWorker({",
      ...programs.map(
        (program) =>
          `  ${JSON.stringify(program)}: () => import(${JSON.stringify(join(repository, program))}),`,
      ),
      "});",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    define: RELOCATED_BUILD_PATHS,
    outdir: source,
    naming: "painter-worker.mjs",
    plugins: [compiledResourcePaths(repository, workers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  // One file: the bundle carries only it, so a split-off chunk would be lost.
  if (build.outputs.length !== 1)
    throw new Error(`The painter worker bundled to ${String(build.outputs.length)} files, not one`);
  return join(source, "painter-worker.mjs");
}

/** Bundles each module worker the app can start (module-workers.ts) into
 *  `<source>/<entry>` (`workers`: program → entry file name), one file
 *  apiece the executable carries as an entry point: an executable runs no
 *  code from disk, and the URL that names a program names its entry
 *  (compiled-resource-paths.mjs). Each entry imports the roots prelude
 *  first, as a module of its own rather than through `await`: an ordinary
 *  worker has no ready message, and one whose graph awaits at the top
 *  level drops what it is posted before it settles. `root` is the
 *  repository the programs are under; `served` gives a program the build
 *  serves another way (the audio graph worker, with its tasks compiled in)
 *  its entry's lines in place of importing the program; `layout` is the
 *  bundle's, where the prelude finds its resources. Returns the entries'
 *  paths. */
export async function bundleBunModuleWorkers(
  source: string,
  workers: ReadonlyMap<string, string>,
  root = repository,
  served: ReadonlyMap<string, readonly string[]> = new Map(),
  layout: PackagedLayout = "macos",
): Promise<string[]> {
  const prelude = join(source, "packaged-roots.ts");
  writeFileSync(prelude, [...packagedResourceRootLines(layout), ""].join("\n"));
  const entries: string[] = [];
  for (const [program, name] of workers) {
    const entry = join(source, name.replace(/\.mjs$/, ".entry.ts"));
    writeFileSync(
      entry,
      [
        'import "./packaged-roots.ts";',
        // A worker may import it instead (`workerModule`).
        ...(served.get(program) ?? [`export * from ${JSON.stringify(join(root, program))};`]),
        "",
      ].join("\n"),
    );
    const build = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "esm",
      define: RELOCATED_BUILD_PATHS,
      outdir: source,
      naming: name,
      plugins: [compiledResourcePaths(root, workers)],
    });
    if (!build.success)
      throw new Error(
        `The module worker ${program} does not bundle:\n${build.logs.map(String).join("\n")}`,
      );
    // One file: the bundle carries only it, so a split-off chunk would be lost.
    if (build.outputs.length !== 1)
      throw new Error(
        `The module worker ${program} bundled to ${String(build.outputs.length)} files, not one`,
      );
    entries.push(join(source, name));
  }
  return entries;
}

/** The program the native audio tasks start their graph worker with
 *  (sdk/platform/native/audio/tasks.ts). */
export const AUDIO_GRAPH_WORKER = "sdk/platform/native/audio/graph-worker.ts";

/** The packaged audio graph worker's entry lines (after the roots
 *  prelude): the graph runtime serving `tasks` (repo-relative audio-task
 *  modules, audio-tasks.ts), each compiled in and loaded when a task starts
 *  (bun-audio-graph-worker.ts). */
export function audioGraphWorkerEntry(tasks: readonly string[], root = repository): string[] {
  return [
    "import { servePackagedAudioGraph } from " +
      JSON.stringify(fileURLToPath(new URL("./bun-audio-graph-worker.ts", import.meta.url))) +
      ";",
    "servePackagedAudioGraph({",
    ...tasks.map(
      (task) => `  ${JSON.stringify(task)}: () => import(${JSON.stringify(join(root, task))}),`,
    ),
    "});",
  ];
}

/** The program the desktop starts an app's own worker with
 *  (sdk/system/apps/internal/app-runtime.ts, via the `app` worker factory). */
export const APP_WORKER = "sdk/system/apps/internal/worker/app-worker.ts";

/** The packaged app worker's entry lines (after the roots prelude): the app
 *  worker, with every app entry in `entries` (repo-relative, from the
 *  manifests' `worker` fields, app-worker-entries.ts) compiled into the same
 *  bundle, so an app's program shares the worker's toolkit and bound seams,
 *  and loaded when an app starts (bun-app-worker.ts). */
export function appWorkerEntry(entries: readonly string[], root = repository): string[] {
  return [
    "import { servePackagedAppEntries } from " +
      JSON.stringify(fileURLToPath(new URL("./bun-app-worker.ts", import.meta.url))) +
      ";",
    `import ${JSON.stringify(join(root, APP_WORKER))};`,
    "servePackagedAppEntries({",
    ...entries.map(
      (entry) => `  ${JSON.stringify(entry)}: () => import(${JSON.stringify(join(root, entry))}),`,
    ),
    "});",
  ];
}

/** Bundles the Bun build's SVG raster worker (svg-raster-worker.ts) into
 *  `<source>/svg-raster-worker.mjs`: one file the executable carries as an
 *  entry point (bun-launcher.ts starts it by that name). */
export async function bundleBunSvgRasterWorker(source: string) {
  const build = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./svg-raster-worker.ts", import.meta.url))],
    target: "bun",
    format: "esm",
    define: RELOCATED_BUILD_PATHS,
    outdir: source,
    naming: "svg-raster-worker.mjs",
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  if (build.outputs.length !== 1)
    throw new Error(
      `The SVG raster worker bundled to ${String(build.outputs.length)} files, not one`,
    );
  return join(source, "svg-raster-worker.mjs");
}

/** Whether `dir` or a directory above it holds `node_modules/@types/node`,
 *  where ScriptC's declaration lookup looks. Looked for on disk: Bun's module
 *  resolution also finds packages in its global install cache, which ScriptC
 *  never reads, so `createRequire(...).resolve` answers yes for a directory
 *  ScriptC finds no types in. */
export function installedNodeTypes(dir: string): boolean {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, "node_modules", "@types", "node", "package.json"))) return true;
    if (dirname(at) === at) return false;
  }
}

/** Why a ScriptC (non-`--bun`) build of app `id` is refused, or null: it
 *  carries none of what `packaged` says the app needs. ScriptC compiles no
 *  module worker into the executable (its lowering refuses a Worker whose
 *  URL arrives through a parameter, SC2020, and workerHost and
 *  createModuleWorker take theirs so), and its modules' URLs are not
 *  rewritten to staged resources: it reads only the assets it packs into
 *  the binary (`carried`). So an app that starts a module worker, or names
 *  a folder or a file it does not carry, would build and then fail where it
 *  reaches them; it is refused here instead. */
export function scriptcRefusal(
  id: string,
  packaged: PackagedWorkers,
  carried: readonly string[],
): string | null {
  const have = new Set(carried);
  const needs = [
    ...packaged.programs.map((program) => `module worker ${program}`),
    ...packaged.folders.map((folder) => `folder ${folder.path}/`),
    ...packaged.files.filter((file) => !have.has(file)).map((file) => `file ${file}`),
  ];
  return needs.length
    ? `A ScriptC build of ${id} cannot carry what its code starts and names by URL ` +
        "(ScriptC compiles in no module worker and stages no named file): build it with --bun.\n" +
        needs.join("\n")
    : null;
}

/** What a Bun build of `selected` runs and carries, read from all the app
 *  code its executable holds (the package and the service bindings it
 *  reaches): its painter programs, audio tasks, module workers, and the
 *  files staged beside it (`assets`, repo-relative): the shared UI assets,
 *  the package's own (credits, declared content, the Wren stdlib), and what
 *  its code names by URL. */
export async function packageContents(
  selected: WrittenPackage,
  { bun = true, linux = false }: { readonly bun?: boolean; readonly linux?: boolean } = {},
) {
  const services = packageRows(await reachedBindings(selected.bindingEntries, SERVICE_BINDINGS), {
    kind: selected.kind,
    bun,
    linux,
  });
  const graph = [...selected.bindingEntries, ...services.map((row) => row.binding)];
  // Its launcher gives an app's workers WebGL (linux/launcher.ts).
  if (linux) graph.push("sdk/platform/native/linux/webgl-surfaces.ts");
  // The painter worker's programs: every app has one at least (the
  // desktop's picture worker, which sdk/gui/internal/picture-thread.ts
  // names).
  const painters = painterWorkerModules(graph);
  // The audio tasks the app starts (audio-tasks.ts), compiled into its
  // audio graph worker.
  const tasks = audioTaskModules(graph);
  // The module workers the app, its painter programs and its audio tasks
  // start, each an entry of its own, and the data files they all name.
  const packaged = packagedWorkers(graph, [...painters, ...tasks]);
  // The files the app's code and manifest name, then everything staged.
  const named = [
    ...new Set([
      ...selected.assets,
      ...services.flatMap((row) => row.assets?.() ?? []),
      ...packaged.files,
      ...packaged.folders.flatMap((folder) => folder.files),
    ]),
  ].sort();
  const assets = [...new Set([...sharedUiAssets(), ...named])].sort();
  return { graph, painters, tasks, packaged, named, assets };
}

/** Writes the app's source tree (its package, workers and entry) under
 *  `<destination>/source`; returns where it is and what it holds. */
export async function writeSource(
  id: string,
  destination: string,
  bun: boolean,
  loop: "appkit" | undefined,
  layout: PackagedLayout = "macos",
) {
  const source = join(resolve(destination), "source");
  mkdirSync(source, { recursive: true });
  // ScriptC starts declaration lookup at the generated entry. An external
  // output directory therefore needs access to the project's installed types.
  const entry = join(source, "main.ts");
  if (!installedNodeTypes(source))
    symlinkSync(join(repository, "node_modules"), join(source, "node_modules"), "dir");
  const selected = await writeAppPackage(id, join(source, "package.ts"), {
    linux: layout === "linux",
  });
  const wren = selected.kind === "wap";
  const worker = fileURLToPath(new URL("./bidi-worker.ts", import.meta.url));
  execFileSync(
    process.execPath,
    [
      "build",
      worker,
      "--target=node",
      "--format=esm",
      "--outfile=" + join(source, "bidi-worker.mjs"),
    ],
    { stdio: "inherit" },
  );
  // What the bundle carries beside its executable (`Contents/Resources/app`):
  // for a Bun build, the shared UI assets (fonts, icons, cursors) plus the
  // package's own assets (credits, and for Wrench apps wren.wasm and the Wren
  // stdlib sources), while its workers compile into the executable
  // (compileWithBun). For a ScriptC build, the bidi worker (its assets are
  // packed into the binary by buildStandalone).
  // A single executable's resources are staged beside its entries, so they
  // embed at the module root's app/ (packagedResourceRootLines).
  const resources =
    layout === "single" ? join(source, "app") : join(resolve(destination), "resources");
  rmSync(resources, { recursive: true, force: true });
  mkdirSync(resources, { recursive: true });
  const {
    painters,
    tasks,
    packaged,
    named: packagedNames,
    assets,
  } = await packageContents(selected, { bun, linux: layout === "linux" });
  let workers: ReadonlyMap<string, string> = new Map();
  // The staged files the app's code names (its WebAssembly goes in the image).
  let named: string[] = [];
  if (bun) {
    workers = new Map(
      packaged.programs.map((program) => [program, moduleWorkerEntryName(program)]),
    );
    if (tasks.length && !workers.has(AUDIO_GRAPH_WORKER))
      throw new Error(
        `${id} starts audio tasks (${tasks.join(", ")}) but no audio graph worker: ` +
          "its service bindings do not reach the native audio tasks",
      );
    // A named folder goes whole; what it weighs is said, since its reader
    // may open only part of it.
    for (const folder of packaged.folders)
      console.log(
        `[build-app] staging ${folder.path}/: ${String(folder.files.length)} files, ${(folder.bytes / 1048576).toFixed(1)} MB`,
      );
    named = packagedNames;
    stageBundleAssets(repository, resources, assets);
    if (layout === "single") writeEmbeddedResources(source, resources);
    await bundleBunSvgRasterWorker(source);
    await bundleBunPainterWorker(source, painters, workers, layout);
    await bundleBunModuleWorkers(
      source,
      workers,
      repository,
      new Map([[AUDIO_GRAPH_WORKER, audioGraphWorkerEntry(tasks)]]),
      layout,
    );
  } else {
    const refusal = scriptcRefusal(id, packaged, [...sharedUiAssets(), ...selected.assets]);
    if (refusal) throw new Error(refusal);
    copyFileSync(join(source, "bidi-worker.mjs"), join(resources, "bidi-worker.mjs"));
  }
  if (wren && bun) await bundleBunWrenWorker(source, workers, layout);
  else if (wren)
    writeFileSync(
      join(source, "wren-worker.ts"),
      "import " +
        JSON.stringify(fileURLToPath(new URL("./wren-worker.ts", import.meta.url))) +
        ";\n",
    );
  writeFileSync(entry, await mainEntrySource(selected, { bun, layout, ...(loop ? { loop } : {}) }));
  writeFileSync(
    join(source, "tsconfig.json"),
    JSON.stringify({
      extends: fileURLToPath(new URL("./tsconfig.json", import.meta.url)),
      files: ["main.ts"],
    }),
  );
  return { resources, entry, wren, assets: selected.assets, workers, named, painters, tasks };
}

/** Whether the Bun whose `build --help` this is compiles ahead of time
 *  (`--aot`). An older Bun ignores flags it does not know, so asking for
 *  `--aot` there would quietly build a JIT executable. */
export function bunCompilesAheadOfTime(buildHelp: string): boolean {
  return /^\s*--aot\s/m.test(buildHelp);
}

/** The runtime export the AppKit loop installs its idle wait through
 *  (native_loop.rs `HOOK`; the codebutler/bun fork's). */
export const IDLE_WAIT_HOOK = "_us_loop_set_idle_wait_v2";

/** Whether `dyld_info -exports` output lists the idle-wait hook. `nm` sees
 *  nothing in a stripped release Bun; the export trie is what dlsym reads. */
export function exportsIdleWaitHook(exports: string): boolean {
  return exports.split("\n").some((line) => line.trim().split(/\s+/).at(-1) === IDLE_WAIT_HOOK);
}

/** Whether the Bun at `bin` exports the idle-wait hook. */
function bunHasIdleWaitHook(bin: string): boolean {
  return exportsIdleWaitHook(execFileSync("dyld_info", ["-exports", bin], { encoding: "utf8" }));
}

/** The workers a packaged app's launcher starts by name (bun-launcher.ts),
 *  bundled beside its main.ts. */
export function launcherWorkers(wren: boolean): string[] {
  return [
    "bidi-worker.mjs",
    "svg-raster-worker.mjs",
    "painter-worker.mjs",
    ...(wren ? ["wren-worker.mjs"] : []),
  ];
}

const SCRIPT = /\.[cm]?js$/;

/** The WebAssembly modules a script carries as `data:` URLs. */
function embeddedWebAssembly(script: string): Buffer[] {
  // The magic number and the version, in base64.
  return [...script.matchAll(/data:[a-z/-]+;base64,(AGFzbQEA[A-Za-z0-9+/]+=*)/g)].map((found) =>
    Buffer.from(found[1] ?? "", "base64"),
  );
}

/** Whether a repository file holds WebAssembly: a module, or a script that
 *  carries one. */
export function holdsWebAssembly(path: string, root = repository): boolean {
  return (
    path.endsWith(".wasm") ||
    (SCRIPT.test(path) && embeddedWebAssembly(readFileSync(join(root, path), "latin1")).length > 0)
  );
}

/** The WebAssembly modules an executable compiled ahead of time puts in its
 *  image: those among `staged` (repository paths, staged under `resources`),
 *  which an entry in `entryDir` names to Bun.
 *
 *  An executable compiled ahead of time (iOS, which forbids a JIT) runs
 *  WebAssembly through JavaScriptCore's interpreter unless the module's code
 *  is in the executable's image, where Bun puts the code of every `.wasm` its
 *  program names by a relative path. The run time finds that code by the
 *  module's bytes, whichever path read them and whichever worker compiled
 *  them, so naming each module once from the entry is enough, and its bytes
 *  stay in the resources. Measured on the iPad Simulator: fib(27) 0.7 ms from
 *  the image against 19 ms interpreted.
 *
 *  The desktop passes every module it stages, content folders included: the
 *  bun-ios compiler compiles one module at a time and bounds B3's SSA for
 *  QEMU's Asyncify functions (codebutler/WebKit#1), so all 53 (250 MB,
 *  QEMU's three included) peak at a 6.1 GB footprint. Before those fixes the
 *  same set took 50.7 GB and crashed, and one QEMU module alone 17.9 GB.
 *
 *  A script that carries its module as text (libfluidsynth) has it written out
 *  beside the entry, for the entry to name. Measured on an M1 Pro: loading the
 *  MIDI synthesizer's SoundFont takes 76 s interpreted, 2 s from the image. */
export function webAssemblyImage(
  entryDir: string,
  resources: string,
  staged: readonly string[],
): { lines: string[]; modules: number; bytes: number } {
  const files = [...new Set(staged)].sort();
  const modules = files.filter((path) => path.endsWith(".wasm"));
  const names = modules.map((path) => {
    const named = relative(entryDir, join(resources, path));
    return named.startsWith(".") ? named : `./${named}`;
  });
  let bytes = modules.reduce((sum, path) => sum + statSync(join(resources, path)).size, 0);
  for (const path of files.filter((name) => SCRIPT.test(name)))
    for (const module of embeddedWebAssembly(readFileSync(join(resources, path), "latin1"))) {
      const name = `embedded-${String(names.length)}.wasm`;
      writeFileSync(join(entryDir, name), module);
      names.push(`./${name}`);
      bytes += module.length;
    }
  if (!names.length) return { lines: [], modules: 0, bytes: 0 };
  return {
    lines: [
      `const __yoreImageWebAssembly = ${JSON.stringify(names)};`,
      'if (!Reflect.set(globalThis, Symbol.for("yore.packaged.imageWebAssembly"), __yoreImageWebAssembly)) throw new TypeError("Cannot record the image WebAssembly");',
    ],
    modules: names.length,
    bytes,
  };
}

/** Compiles `entry` with Bun into the executable `out`; its modules read
 *  their resources from the bundle's `Contents/Resources/app`. The workers
 *  written beside it (`named`, started by those names) are entry points
 *  too, so the executable carries them (`moduleWorkers`, the module
 *  workers' entries by program, are started by the URLs that name them).
 *  `aot` compiles it to machine code ahead of time (Bun's
 *  `--compile --aot`). */
export async function compileWithBun(
  entry: string,
  named: readonly string[],
  out: string,
  aot: boolean,
  moduleWorkers: ReadonlyMap<string, string>,
  /** The Bun runtime the executable is made from, when not this Bun (the
   *  iOS template, scripts/native/bun-ios/). */
  template?: string,
  /** Compiled ahead of time: the WebAssembly modules among `staged` (staged
   *  under `resources`) that its program names, which go in its image
   *  (webAssemblyImage). */
  image?: { readonly resources: string; readonly staged: readonly string[] },
  /** The executable embeds the resources staged under `<source>/app`
   *  (a single executable): each keeps its path there. */
  embed = false,
) {
  if (
    aot &&
    !bunCompilesAheadOfTime(
      execFileSync(process.execPath, ["build", "--help"], { encoding: "utf8" }),
    )
  )
    throw new Error(
      `--aot needs a Bun that compiles ahead of time (1.4.6 canary or later); this is Bun ${Bun.version}`,
    );
  const source = dirname(entry);
  if (aot && image) {
    const named = webAssemblyImage(source, image.resources, image.staged);
    console.log(
      `[build-app] ${String(named.modules)} WebAssembly modules (${(named.bytes / 1048576).toFixed(1)} MB) compiled into the image`,
    );
    if (named.lines.length)
      writeFileSync(entry, [...named.lines, readFileSync(entry, "utf8")].join("\n"));
  }
  const workers = [...named, ...moduleWorkers.values()];
  const build = await Bun.build({
    entrypoints: [entry, ...workers.map((name) => join(source, name))],
    // Every entry at the executable's module root, by its own name, whatever
    // the working directory: the workers are started by those names, and
    // Bun otherwise lays the entries out from a root of its own choosing
    // (with enough of them, a directory above the checkout).
    root: source,
    target: "bun",
    // Compiling writes a CommonJS module's own path in too (canvaskit.cjs).
    define: RELOCATED_BUILD_PATHS,
    // A single executable also drops the bundler's per-module path comments:
    // they are relative to the working directory, so each embedded resource
    // carried the build's work directory (`// ../scratch/work/source/app/…`).
    ...(embed ? { naming: { asset: EMBEDDED_ASSET_NAMING }, minify: { whitespace: true } } : {}),
    compile: {
      outfile: out,
      autoloadDotenv: false,
      autoloadBunfig: false,
      ...(aot ? { aot } : {}),
      ...(template ? { executablePath: template } : {}),
    },
    plugins: [compiledResourcePaths(repository, moduleWorkers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
}

export async function buildApp(id: string, args: string[]) {
  const { flags, rest } = bundleFlags(args);
  const destination = flags.bun ? rest[0] : rest[1];
  if ((!flags.bun && !rest[0]) || !destination)
    throw new Error(
      flags.bun
        ? "Expected app ID and output directory"
        : "Expected app ID, renderer FFI profile, output directory and optional Yoga FFI profile",
    );
  // A bundle without a version is refused before anything is built.
  const version = flags.bundle
    ? bundleVersion(
        flags.version,
        JSON.parse(readFileSync(join(repository, "package.json"), "utf8")) as unknown,
      )
    : undefined;
  if (flags.single) {
    await buildSingleApp(id, destination, flags.single, flags.output ?? "", flags.sign);
    return;
  }
  if (flags.ios) {
    // A template linked from other native sources is refused before anything
    // is built (template-stamp.ts).
    requireCurrentTemplate(flags.ios.template, {
      allowStale: flags.allowStaleTemplate ?? false,
      target: flags.ios.target === "device" ? "device" : "sim",
    });
    await buildIosApp(id, destination, flags.ios, {
      out: flags.bundle ?? "",
      version: version ?? "",
      ...(flags.sign ? { sign: flags.sign } : {}),
      ...(flags.iconLibrary ? { iconLibrary: flags.iconLibrary } : {}),
    });
    return;
  }
  // So is a library built from another revision, before the long compile.
  if (flags.bundle && flags.library) await verifiedNativeBuild(resolve(flags.library));
  // A Bun bundle lays out with native Yoga: an executable compiled ahead of
  // time interprets wasm, ~50x slower a relayout. Ready (and verified)
  // before the long compile.
  let yoga: string | undefined;
  if (flags.bun && flags.bundle) {
    if (flags.yoga) await verifiedYogaBuild(flags.yoga);
    yoga =
      flags.yoga ??
      (await preparedYogaLibrary(flags.yogaSource ? { source: flags.yogaSource } : {}));
  }
  // The executable embeds the Bun running this build: its loop can sleep in
  // AppKit only if that Bun has the idle-wait hook. Checked before the long
  // compile; never a silent fallback.
  if (flags.bun && !bunHasIdleWaitHook(process.execPath)) {
    const why = `Bun ${Bun.version} (${process.execPath}) has no ${IDLE_WAIT_HOOK}: the app's loop will poll. Build with vendor/bun/build.sh's Bun (vendor/bun/README.md).`;
    if (flags.loop) throw new Error(`--loop appkit: ${why}`);
    console.error(`[build-app] WARNING: ${why}`);
  }
  const { resources, entry, wren, assets, workers } = await writeSource(
    id,
    destination,
    flags.bun,
    flags.loop,
  );
  const executable = join(resolve(destination), id);
  if (flags.bun) await compileWithBun(entry, launcherWorkers(wren), executable, flags.aot, workers);
  else
    buildStandalone({
      name: id,
      entry: pathToFileURL(entry),
      assets: [...sharedUiAssets(), ...assets],
      wren,
      sqlite: true,
      profileArgs: rest,
    });
  if (flags.bundle && flags.library)
    await bundleApp({
      id,
      executable,
      resources,
      library: flags.library,
      ...(flags.rtc ? { rtc: flags.rtc } : {}),
      ...(yoga ? { yoga } : {}),
      out: flags.bundle,
      ...(version ? { version } : {}),
      // Which Bun the executable embeds, for anyone reading the bundle.
      ...(flags.bun ? { info: { YoreBunRevision: Bun.revision } } : {}),
    });
}

/** Builds app `id` for iOS: its source under `destination`, the executable
 *  made from `ios.template` ahead of time, then the flat `.app`. */
async function buildIosApp(
  id: string,
  destination: string,
  ios: { readonly target: IosTarget; readonly template: string },
  bundle: {
    readonly out: string;
    readonly version: string;
    readonly sign?: string;
    readonly iconLibrary?: string;
  },
) {
  const { resources, entry, wren, workers, named } = await writeSource(
    id,
    destination,
    true,
    undefined,
    "ios",
  );
  const executable = join(resolve(destination), id);
  await compileWithBun(entry, launcherWorkers(wren), executable, true, workers, ios.template, {
    resources,
    staged: named,
  });
  const manifest = bundleManifest(id);
  const iconLibrary = iosIconLibrary(bundle.iconLibrary);
  await bundleIosApp({
    manifest,
    executable,
    resources,
    out: bundle.out,
    target: ios.target,
    version: bundle.version,
    ...(iconLibrary ? { icon: { glyph: manifest.icon, library: iconLibrary } } : {}),
    ...(bundle.sign ? { sign: bundle.sign } : {}),
  });
}

/** Builds app `id` as one macOS executable: its source under `destination`,
 *  compiled from the `template` its native host is linked into, its
 *  resources embedded, then signed with the hardened runtime. */
async function buildSingleApp(
  id: string,
  destination: string,
  template: string,
  output: string,
  sign: string | undefined,
) {
  const { entry, wren, workers } = await writeSource(id, destination, true, undefined, "single");
  await compileWithBun(
    entry,
    launcherWorkers(wren),
    output,
    false,
    workers,
    template,
    undefined,
    true,
  );
  signSingleExecutable(output, sign);
}

/** What `--help` (or no arguments) prints. */
const USAGE = `Usage:
  build-app.ts <app> --bun [--aot] [--loop appkit] --library <libyore-skia.dylib>
               [--rtc <libyore-rtc.dylib>] [--yoga <libyore-yoga.dylib> | --yoga-source <archive>]
               --version <v> --bundle <out>.app <work dir>
  build-app.ts <app> --bun --aot --ios-sim|--ios <iOS Bun template> [--sign <identity>]
               [--icon-library <macOS libyore-skia.dylib>] [--allow-stale-template]
               --version <v> --bundle <out>.app <work dir>
  build-app.ts <app> --bun --single <macOS Bun template> [--sign <identity>]
               --output <executable> <work dir>
  build-app.ts <app> <renderer FFI profile> <output dir> [Yoga FFI profile]   (ScriptC)
A bundle needs --version while package.json has none. See docs/native-desktop-manual.md.`;

if (import.meta.main) {
  const id = process.argv[2] ?? "";
  if (id === "" || id === "--help" || id === "-h") {
    console.log(USAGE);
    if (id === "") process.exitCode = 1;
  } else await buildApp(id, process.argv.slice(3));
}

/** The macOS app root's entry, as the emitted main.ts imports it. */
export function launchEntryPath() {
  return fileURLToPath(new URL("../../../../shell/platforms/macos-app/launch.ts", import.meta.url));
}
