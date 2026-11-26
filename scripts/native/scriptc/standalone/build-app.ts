import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";
import { buildStandalone, repository } from "./build.ts";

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
        ";",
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
      `export const appPackage:AppPackage={initialApp:${JSON.stringify(id)},catalog:${selected.catalog},bundledWaps:${selected.waps}};`,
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

export async function buildApp(id: string, args: string[]) {
  const destination = args[1];
  if (!args[0] || !destination)
    throw new Error(
      "Expected app ID, renderer FFI profile, output directory and optional Yoga FFI profile",
    );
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
  writeFileSync(
    entry,
    [
      'import { appPackage } from "./package.ts";',
      'import { Worker } from "node:worker_threads";',
      "import { runPackagedApp } from " + JSON.stringify(launchEntryPath()) + ";",
      ...(wren
        ? [
            "import { bindPackagedWren } from " +
              JSON.stringify(fileURLToPath(new URL("./wren.ts", import.meta.url))) +
              ";",
            'const release=bindPackagedWren(()=>new Worker(new URL("./wren-worker.ts",import.meta.url)));',
            "try {",
          ]
        : []),
      'await runPackagedApp(appPackage,()=>new Worker(new URL("./bidi-worker.mjs",import.meta.url)));',
      ...(wren ? ["} finally { await release(); }"] : []),
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(source, "tsconfig.json"),
    JSON.stringify({
      extends: fileURLToPath(new URL("./tsconfig.json", import.meta.url)),
      files: ["main.ts"],
    }),
  );
  buildStandalone({
    name: id,
    entry: pathToFileURL(entry),
    assets: [...sharedUiAssets(), ...selected.assets],
    wren,
    sqlite: true,
    profileArgs: args,
  });
}

if (import.meta.main) await buildApp(process.argv[2] ?? "", process.argv.slice(3));

/** The macOS app root's entry, as the emitted main.ts imports it. */
export function launchEntryPath() {
  return fileURLToPath(new URL("../../../../shell/platforms/macos-app/launch.ts", import.meta.url));
}
