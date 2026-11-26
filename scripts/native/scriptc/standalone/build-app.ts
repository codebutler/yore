import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";
import { buildStandalone, repository } from "./build.ts";
import { bundleApp, bundleVersion } from "./bundle.ts";
import { compiledResourcePaths } from "../../compiled-resource-paths.mjs";
import { reachedBindings, SERVICE_BINDINGS } from "./service-bindings.ts";

/** Produce literal module imports for just the selected native catalog entry.
 * Wrench entries use the same package bytes and decoder as an installed .wap. */
async function packageEntry(id: string) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("Invalid app ID: " + id);
  const manifest = APP_TABLE[id];
  if (manifest) {
    const source = join(repository, "apps", id, "manifest.ts");
    const candidate: unknown = await import(pathToFileURL(source).href);
    if (
      !candidate ||
      typeof candidate !== "object" ||
      !("manifest" in candidate) ||
      candidate.manifest !== manifest
    )
      throw new Error("Manifest does not match the desktop catalog: " + id);
    return {
      kind: "manifest" as const,
      imports: "import { manifest } from " + JSON.stringify(source) + ";",
      catalog: `{${JSON.stringify(id)}:manifest}`,
      waps: "[]",
      runtime: null,
      assets: [],
    };
  }
  for (const wap of SHIPPED_WRAP_PROJECTS) {
    const path = fileURLToPath(wap.url);
    const body = readFileSync(path, "utf8");
    if (!parseProject(body).project.app.entries.some((entry) => entry.id === id)) continue;
    const asset = relative(repository, path);
    return {
      kind: "wap" as const,
      imports:
        "import { parseProject } from " +
        JSON.stringify(join(repository, "sdk/wren/runtime/project-read.ts")) +
        ";\nimport { wapPresentation } from " +
        JSON.stringify(join(repository, "shell/wap-presentation.ts")) +
        ";\nimport { startWrenchRuntime } from " +
        JSON.stringify(join(repository, "shell/platforms/macos-app/wrench-runtime.ts")) +
        ";",
      runtime: "startWrenchRuntime",
      catalog: "{}",
      waps: `[{path:${JSON.stringify(wap.path)},url:${JSON.stringify(asset)},icon:${JSON.stringify(wap.icon)},present:(body:string)=>wapPresentation(parseProject(body),${JSON.stringify(wap.icon)})}]`,
      assets: [asset, "vendor/wren/wren.wasm"],
    };
  }
  throw new Error("Unknown packaged app: " + id);
}

export async function writeAppPackage(id: string, destination: string) {
  const selected = await packageEntry(id);
  writeFileSync(
    destination,
    [
      selected.imports,
      "import type { AppPackage } from " +
        JSON.stringify(fileURLToPath(new URL("./package.ts", import.meta.url))) +
        ";",
      `export const appPackage:AppPackage={initialApp:${JSON.stringify(id)},catalog:${selected.catalog},bundledWaps:${selected.waps}${selected.runtime ? `,wrenchRuntime:${selected.runtime}` : ""}};`,
      "",
    ].join("\n"),
  );
  return { kind: selected.kind, assets: selected.assets };
}

function sharedUiAssets() {
  const assets = coreFontFilePaths();
  for (const folder of ["img/icons", "img/cursors"]) {
    for (const entry of readdirSync(join(repository, folder), {
      withFileTypes: true,
      recursive: true,
    })) {
      if (entry.isFile() && /\.(svg|json|png)$/i.test(entry.name))
        assets.push(relative(repository, join(entry.parentPath, entry.name)));
    }
  }
  return assets.sort();
}

/** The bundling flags of a build: `--bundle <out>.app` with the
 *  `--library <libyore-skia.dylib>` (and optional `--rtc <dylib>`) it
 *  carries, `--version <version>` (package.json's when absent; one is
 *  required), and `--bun` for a Bun-compiled executable instead of ScriptC's.
 *  What remains are the positional arguments. */
function bundleFlags(args: readonly string[]) {
  const rest: string[] = [];
  const flags: {
    bundle?: string;
    library?: string;
    rtc?: string;
    version?: string;
    bun: boolean;
  } = { bun: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--bun") flags.bun = true;
    else if (arg === "--version") {
      const value = args[++i];
      if (!value) throw new Error("--version needs a version");
      flags.version = value;
    } else if (arg === "--bundle" || arg === "--library" || arg === "--rtc") {
      const value = args[++i];
      if (!value) throw new Error(`${arg} needs a path`);
      flags[arg.slice(2) as "bundle" | "library" | "rtc"] = resolve(value);
    } else rest.push(arg);
  }
  if (flags.bundle && !flags.library) throw new Error("--bundle needs --library");
  if (flags.bun && !flags.bundle) throw new Error("--bun builds a bundle: give --bundle");
  return { flags, rest };
}

/** The packaged app's entry (main.ts): its package, the launcher, and the
 *  optional bindings its own code reaches (service-bindings.ts), imported
 *  by path; a Wrench package's full runtime binds its own. */
export async function mainEntrySource(
  id: string,
  { bun, wren }: { bun: boolean; wren: boolean },
): Promise<string> {
  const bindings = wren
    ? []
    : [
        ...new Set(
          (await reachedBindings(`apps/${id}/manifest.ts`, SERVICE_BINDINGS)).map((row) =>
            join(repository, row.binding),
          ),
        ),
      ];
  return bun
    ? [
        // The resource root is set before any module that reads it loads.
        `Reflect.set(globalThis,Symbol.for("yore.packaged.resources"),${JSON.stringify(pathToFileURL(repository).href)});`,
        'const { appPackage } = await import("./package.ts");',
        "const { runBunPackagedApp } = await import(" +
          JSON.stringify(fileURLToPath(new URL("./bun-launcher.ts", import.meta.url))) +
          ");",
        "const bindings = (await Promise.all([" +
          bindings.map((path) => `import(${JSON.stringify(path)})`).join(",") +
          "])).map((module) => module.default);",
        "await runBunPackagedApp(appPackage, bindings);",
        "",
      ].join("\n")
    : [
        'import { appPackage } from "./package.ts";',
        'import { Worker } from "node:worker_threads";',
        "import { runPackagedApp } from " + JSON.stringify(launchEntryPath()) + ";",
        ...bindings.map((path, i) => `import binding${String(i)} from ${JSON.stringify(path)};`),
        ...(wren
          ? [
              "import { bindPackagedWren } from " +
                JSON.stringify(fileURLToPath(new URL("./wren.ts", import.meta.url))) +
                ";",
              'const release=bindPackagedWren(()=>new Worker(new URL("./wren-worker.ts",import.meta.url)));',
              "try {",
            ]
          : []),
        'await runPackagedApp(appPackage,()=>new Worker(new URL("./bidi-worker.mjs",import.meta.url)),[' +
          bindings.map((_, i) => `binding${String(i)}`).join(",") +
          "]);",
        ...(wren ? ["} finally { await release(); }"] : []),
        "",
      ].join("\n");
}

/** Writes the app's source tree (its package, workers and entry) under
 *  `<destination>/source`; returns where it is and what it holds. */
async function writeSource(id: string, destination: string, bun: boolean) {
  const source = join(resolve(destination), "source");
  mkdirSync(source, { recursive: true });
  // ScriptC starts declaration lookup at the generated entry. An external
  // output directory therefore needs access to the project's installed types.
  const entry = join(source, "main.ts");
  try {
    createRequire(entry).resolve("@types/node/package.json");
  } catch {
    symlinkSync(join(repository, "node_modules"), join(source, "node_modules"), "dir");
  }
  const selected = await writeAppPackage(id, join(source, "package.ts"));
  const wren = selected.kind === "wap";
  if (bun && wren) throw new Error("--bun builds native apps only: " + id);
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
  if (wren)
    writeFileSync(
      join(source, "wren-worker.ts"),
      "import " +
        JSON.stringify(fileURLToPath(new URL("./wren-worker.ts", import.meta.url))) +
        ";\n",
    );
  writeFileSync(entry, await mainEntrySource(id, { bun, wren }));
  writeFileSync(
    join(source, "tsconfig.json"),
    JSON.stringify({
      extends: fileURLToPath(new URL("./tsconfig.json", import.meta.url)),
      files: ["main.ts"],
    }),
  );
  // What the bundle carries beside its executable: the bidi worker.
  const resources = join(resolve(destination), "resources");
  mkdirSync(resources, { recursive: true });
  copyFileSync(join(source, "bidi-worker.mjs"), join(resources, "bidi-worker.mjs"));
  return { resources, entry, wren, assets: selected.assets };
}

/** Compiles `entry` with Bun into the executable `out`; its modules read
 *  their resources from the repository checkout. */
async function compileWithBun(entry: string, out: string) {
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    compile: { outfile: out, autoloadDotenv: false, autoloadBunfig: false },
    plugins: [compiledResourcePaths(repository)],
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
  const { resources, entry, wren, assets } = await writeSource(id, destination, flags.bun);
  const executable = join(resolve(destination), id);
  if (flags.bun) await compileWithBun(entry, executable);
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
      out: flags.bundle,
      ...(version ? { version } : {}),
    });
}

if (import.meta.main) await buildApp(process.argv[2] ?? "", process.argv.slice(3));

/** The macOS app root's entry, as the emitted main.ts imports it. */
export function launchEntryPath() {
  return fileURLToPath(new URL("../../../../shell/platforms/macos-app/launch.ts", import.meta.url));
}
