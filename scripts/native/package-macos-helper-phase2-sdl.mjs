#!/usr/bin/env bun
import assert from "node:assert/strict";
import { z } from "zod";
const artifactSchema = z.looseObject({ path: z.string(), sha256: z.string() });
const buildSchema = z.looseObject({
  classification: z.string(),
  outputs: z.looseObject({ helper: artifactSchema, addon: artifactSchema }),
  sdl: z.looseObject({ library: artifactSchema }),
});
import { coreFontFilePaths } from "../../sdk/platform/font-assets.ts";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const outputDirectory = "/private/tmp/yore-native-helper-phase2-sdl";
let bundle = resolve(outputDirectory, "YoreNativeHelperPhase2SDL.app");
let catalogDesktop = false;
let explicitBundle = false;
for (let index = 2; index < process.argv.length; index++) {
  if (process.argv[index] === "--bundle" && index + 1 < process.argv.length) {
    bundle = resolve(process.argv[++index]);
    explicitBundle = true;
  } else if (process.argv[index] === "--catalog-desktop") catalogDesktop = true;
  else throw new Error(`Unknown or incomplete option: ${String(process.argv[index])}`);
}
if (catalogDesktop && !explicitBundle)
  bundle = resolve(outputDirectory, "YoreNativeHelperPhase2SDLCatalog.app");
assert.equal(resolve(bundle, ".."), outputDirectory, "Bundle must be a direct output child");
assert.ok(bundle.endsWith(".app"), "Bundle must have an .app leaf");
const build = buildSchema.parse(
  JSON.parse(await readFile(resolve(outputDirectory, "build.json"), "utf8")),
);
assert.equal(build.classification, "partial-m1-helper-phase2-sdl-build");
try {
  await lstat(bundle);
  assert.fail(`Refusing to overwrite existing bundle: ${bundle}`);
} catch (error) {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT")
    throw error;
}

const staging = await mkdtemp(resolve(outputDirectory, ".sdl-bundle-staging-"));
const contents = resolve(staging, "Contents");
const macos = resolve(contents, "MacOS");
const resources = resolve(contents, "Resources");
const runtime = resolve(resources, "runtime");
const native = resolve(resources, "native");
const frameworks = resolve(contents, "Frameworks");
const canvasKit = resolve(resources, "canvaskit");
const assetFonts = resolve(resources, "assets/fonts");
await mkdir(macos, { recursive: true });
await mkdir(runtime, { recursive: true });
await mkdir(native, { recursive: true });
await mkdir(frameworks, { recursive: true });
await mkdir(canvasKit, { recursive: true });
await mkdir(assetFonts, { recursive: true });

/** @param {string} source
 * @param {string} destination */
async function cloneOrCopy(source, destination) {
  try {
    await copyFile(source, destination, constants.COPYFILE_FICLONE_FORCE);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      typeof error.code !== "string" ||
      !["ENOTSUP", "EINVAL", "EXDEV"].includes(error.code)
    )
      throw error;
    await copyFile(source, destination);
  }
}

const sourceBun = await realpath("/opt/homebrew/bin/bun");
const bundledBun = resolve(runtime, "bun");
const bundledHelper = resolve(macos, "YoreSDLHost");
const bundledAddon = resolve(native, "macos-helper-transport.node");
const bundledSdl = resolve(frameworks, "libSDL3.0.dylib");
await cloneOrCopy(sourceBun, bundledBun);
await copyFile(build.outputs.helper.path, bundledHelper);
await copyFile(build.outputs.addon.path, bundledAddon);
await copyFile(build.sdl.library.path, bundledSdl);
const patternBuild = await Bun.build({
  entrypoints: [resolve(repository, "scripts/native/helper-phase2-pattern-child.mjs")],
  outdir: runtime,
  naming: "helper-phase2-pattern-child.mjs",
  target: "bun",
  format: "esm",
  minify: false,
  sourcemap: "none",
});
assert.equal(
  patternBuild.success,
  true,
  patternBuild.logs.map((value) => value.message).join("\n"),
);
const patternChildSha256 = createHash("sha256")
  .update(await readFile(resolve(runtime, "helper-phase2-pattern-child.mjs")))
  .digest("hex");
const calcBuild = await Bun.build({
  entrypoints: [resolve(repository, "scripts/native/helper-phase2-calc-child.mjs")],
  outdir: runtime,
  naming: "helper-phase2-calc-child.mjs",
  target: "bun",
  format: "esm",
  minify: false,
  sourcemap: "none",
});
assert.equal(calcBuild.success, true, calcBuild.logs.map((value) => value.message).join("\n"));
/** @type {Array<{path:string,sha256:string}>} */
let desktopOutputs = [];
if (catalogDesktop) {
  const desktopBuild = await Bun.build({
    entrypoints: [resolve(repository, "scripts/native/helper-phase2-desktop-child.ts")],
    outdir: runtime,
    naming: {
      entry: "helper-phase2-desktop-child.mjs",
      chunk: "chunks/[name]-[hash].[ext]",
      asset: "chunks/[name]-[hash].[ext]",
    },
    target: "bun",
    format: "esm",
    splitting: true,
    minify: false,
    sourcemap: "none",
  });
  assert.equal(
    desktopBuild.success,
    true,
    desktopBuild.logs.map((value) => value.message).join("\n"),
  );
  desktopOutputs = await Promise.all(
    desktopBuild.outputs.map(async (output) => ({
      path: output.path.slice(runtime.length + 1),
      sha256: createHash("sha256")
        .update(new Uint8Array(await output.arrayBuffer()))
        .digest("hex"),
    })),
  );
  assert.ok(
    desktopOutputs.some(({ path }) => path === "helper-phase2-desktop-child.mjs"),
    "Catalog build did not emit its finite Bun entry",
  );
  assert.ok(
    desktopOutputs.some(({ path }) => path.startsWith("chunks/")),
    "Catalog build did not emit lazy application chunks",
  );
}
const desktopEntryOutput = desktopOutputs.find(
  ({ path }) => path === "helper-phase2-desktop-child.mjs",
);
function requireDesktopEntry() {
  if (!desktopEntryOutput) throw new Error("Catalog desktop entry output is absent");
  return desktopEntryOutput;
}
const canvasKitManifest = z
  .object({
    version: z.string(),
    sha256: z.record(z.string(), z.string()),
    patches: z.record(z.string(), z.string()).optional(),
    patchSha256: z.string().optional(),
  })
  .parse(JSON.parse(await readFile(resolve(repository, "vendor/canvaskit/manifest.json"), "utf8")));
assert.equal(canvasKitManifest.version, "0.42.0");
for (const name of ["canvaskit.wasm", "manifest.json", "LICENSE"])
  await copyFile(resolve(repository, "vendor/canvaskit", name), resolve(canvasKit, name));
const fontPaths = coreFontFilePaths().map((path) => {
  assert.match(path, /^fonts\/[^/]+$/, "Core font must be a bundled font asset");
  return path.slice("fonts/".length);
});
for (const name of fontPaths)
  await copyFile(resolve(repository, "fonts", name), resolve(assetFonts, name));
await copyFile(
  resolve(build.sdl.library.path, "../../share/licenses/SDL3/LICENSE.txt"),
  resolve(resources, "SDL3-LICENSE.txt"),
);
await writeFile(
  resolve(contents, "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>YoreSDLHost</string><key>CFBundleIdentifier</key><string>${catalogDesktop ? "org.yore.native-helper.phase2-sdl-catalog" : "org.yore.native-helper.phase2-sdl"}</string><key>CFBundleName</key><string>${catalogDesktop ? "Yore Desktop SDL Gate" : "Yore SDL Host Gate"}</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>NSCameraUsageDescription</key><string>Cam uses the camera to show a live preview and take snapshots.</string><key>LSUIElement</key><true/></dict></plist>\n`,
);
await chmod(bundledBun, 0o755);
await chmod(bundledHelper, 0o755);
await rename(staging, bundle);

const packagedBun = resolve(bundle, "Contents/Resources/runtime/bun");
const packagedHelper = resolve(bundle, "Contents/MacOS/YoreSDLHost");
const packagedAddon = resolve(bundle, "Contents/Resources/native/macos-helper-transport.node");
const packagedSdl = resolve(bundle, "Contents/Frameworks/libSDL3.0.dylib");
const packagedCalcChild = resolve(
  bundle,
  "Contents/Resources/runtime/helper-phase2-calc-child.mjs",
);
const packagedDesktopChild = resolve(
  bundle,
  "Contents/Resources/runtime/helper-phase2-desktop-child.mjs",
);

/** @param {string[]} command */
function run(command) {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, `${command.join(" ")} failed: ${result.stderr.toString()}`);
  return `${result.stdout.toString()}${result.stderr.toString()}`.trim();
}

/** @param {string} binary */
function linked(binary) {
  return run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
    .filter(Boolean);
}
for (const binary of [packagedBun, packagedAddon]) {
  for (const dependency of linked(binary))
    assert.ok(dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"));
}
const helperDependencies = linked(packagedHelper);
for (const dependency of helperDependencies) {
  assert.ok(
    dependency === "@rpath/libSDL3.0.dylib" ||
      dependency.startsWith("/System/Library/") ||
      dependency.startsWith("/usr/lib/"),
    `Unapproved bundled helper dependency: ${String(dependency)}`,
  );
}
assert.ok(helperDependencies.includes("@rpath/libSDL3.0.dylib"));
const sdlDependencies = linked(packagedSdl);
assert.equal(sdlDependencies[0], "@rpath/libSDL3.0.dylib");
for (const dependency of sdlDependencies.slice(1))
  assert.ok(dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"));
const loadCommands = run(["/usr/bin/otool", "-l", packagedHelper]);
assert.match(loadCommands, /@executable_path\/\.\.\/Frameworks/);

/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const calcEntrySourceSha256 = sha256(
  await readFile(resolve(repository, "scripts/native/helper-phase2-calc-child.mjs")),
);
const calcFrameQueueSourceSha256 = sha256(
  await readFile(resolve(repository, "scripts/native/calc-frame-queue.mjs")),
);
const desktopEntrySource = catalogDesktop
  ? await readFile(resolve(repository, "scripts/native/helper-phase2-desktop-child.ts"))
  : null;
if (desktopEntrySource) {
  const source = desktopEntrySource.toString();
  assert.doesNotMatch(source, /(?:js\/apps\/calc|mountCalc|\bEngine\b)/);
  assert.match(source, /NativeDesktopCatalogChild/);
}
const canvasKitGlueSha256 = sha256(
  await readFile(resolve(repository, "vendor/canvaskit/canvaskit.cjs")),
);
const canvasKitPatchSha256 = sha256(
  await readFile(resolve(repository, "vendor/canvaskit/patches/css-line-height.patch")),
);
assert.equal(canvasKitGlueSha256, canvasKitManifest.sha256["canvaskit.cjs"]);
assert.equal(
  canvasKitPatchSha256,
  canvasKitManifest.patches?.["css-line-height.patch"] ?? canvasKitManifest.patchSha256,
);
const evidence = {
  schema: 1,
  classification: "unsigned-local-helper-phase2-sdl-bundle",
  launchMode: "direct-bundle-main-executable",
  bundle,
  deploymentTarget: "macOS 14.0 arm64",
  hashes: {
    bun: sha256(await readFile(packagedBun)),
    helper: sha256(await readFile(packagedHelper)),
    addon: sha256(await readFile(packagedAddon)),
    sdl: sha256(await readFile(packagedSdl)),
    child: sha256(
      await readFile(resolve(bundle, "Contents/Resources/runtime/helper-phase2-pattern-child.mjs")),
    ),
    calcChild: sha256(await readFile(packagedCalcChild)),
    ...(catalogDesktop ? { desktopChild: sha256(await readFile(packagedDesktopChild)) } : {}),
    canvasKitWasm: sha256(
      await readFile(resolve(bundle, "Contents/Resources/canvaskit/canvaskit.wasm")),
    ),
    fonts: Object.fromEntries(
      await Promise.all(
        fontPaths.map(
          /** @returns {Promise<[string,string]>} */ async (name) => [
            name,
            sha256(await readFile(resolve(bundle, "Contents/Resources/assets/fonts", name))),
          ],
        ),
      ),
    ),
  },
  expectedHashes: {
    bun: sha256(await readFile(sourceBun)),
    helper: build.outputs.helper.sha256,
    addon: build.outputs.addon.sha256,
    sdl: build.sdl.library.sha256,
    child: patternChildSha256,
    calcChild: sha256(await readFile(packagedCalcChild)),
    ...(catalogDesktop ? { desktopChild: requireDesktopEntry().sha256 } : {}),
    canvasKitWasm: canvasKitManifest.sha256["canvaskit.wasm"],
    fonts: Object.fromEntries(
      await Promise.all(
        fontPaths.map(
          /** @returns {Promise<[string,string]>} */ async (name) => [
            name,
            sha256(await readFile(resolve(repository, "fonts", name))),
          ],
        ),
      ),
    ),
  },
  inputs: {
    patternEntrySourceSha256: sha256(
      await readFile(resolve(repository, "scripts/native/helper-phase2-pattern-child.mjs")),
    ),
    transportSourceSha256: sha256(
      await readFile(resolve(repository, "scripts/native/helper-phase2-transport.mjs")),
    ),
    calcEntrySourceSha256,
    calcFrameQueueSourceSha256,
    ...(desktopEntrySource
      ? {
          desktopEntrySourceSha256: sha256(desktopEntrySource),
          desktopEntryOwnershipSourceSha256: sha256(
            await readFile(resolve(repository, "scripts/native/native-desktop-entry-ownership.ts")),
          ),
          nativeDesktopCatalogChildSourceSha256: sha256(
            await readFile(resolve(repository, "scripts/native/native-desktop-catalog-child.ts")),
          ),
          nativeDesktopInputAcceptanceSourceSha256: sha256(
            await readFile(
              resolve(repository, "scripts/native/native-desktop-input-acceptance.ts"),
            ),
          ),
          appCatalogSourceSha256: sha256(
            await readFile(resolve(repository, "shell", "app-table.ts")),
          ),
        }
      : {}),
    canvasKitGlueSha256,
    canvasKitPatchSha256,
  },
  dependencies: {
    helper: helperDependencies,
    sdl: sdlDependencies,
    rpath: "@executable_path/../Frameworks",
  },
  ...(catalogDesktop
    ? {
        catalogBuild: {
          entry: "Contents/Resources/runtime/helper-phase2-desktop-child.mjs",
          outputs: desktopOutputs,
        },
      }
    : {}),
  limitations: [
    "Unsigned local feasibility bundle; no signing, notarization, updater, or clean-machine claim.",
    "Direct executable launch only; LaunchServices and Finder remain untested.",
    ...(catalogDesktop
      ? [
          "Preserves the pattern and direct Calculator launch modes as separate regression fixtures; their prior evidence is not catalog-mode evidence.",
          "Includes every Bun-generated lazy chunk reachable from the actual APPS catalog; private acceptance selection opens apps only through createDesktopAppRuntime.",
          "Package construction alone proves composition and provenance; each app still requires its own real packaged capability gate.",
          "No claim is made for browser-only services, storage, workers, media, IME, accessibility, keyboard delivery, or complete application capability coverage.",
        ]
      : [
          "Includes the bounded production Calculator/CanvasKit child; it is not the normal desktop bootstrap.",
        ]),
    "Includes a private synthetic raw-input gate; no physical input, IME, accessibility, or full-desktop-completion claim.",
  ],
};
assert.deepEqual(evidence.hashes, evidence.expectedHashes);
if (catalogDesktop) {
  for (const output of desktopOutputs)
    assert.equal(
      sha256(await readFile(resolve(bundle, "Contents/Resources/runtime", output.path))),
      output.sha256,
      `Packaged catalog output hash mismatch: ${output.path}`,
    );
  const packagedRuntimeEntries = await readdir(
    resolve(bundle, "Contents/Resources/runtime/chunks"),
  );
  assert.equal(
    packagedRuntimeEntries.length,
    desktopOutputs.filter(({ path }) => path.startsWith("chunks/")).length,
    "Packaged catalog chunk inventory is incomplete",
  );
}
await writeFile(
  resolve(outputDirectory, catalogDesktop ? "package-catalog.json" : "package.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));
