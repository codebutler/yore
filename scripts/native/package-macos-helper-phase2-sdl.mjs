#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const outputDirectory = "/private/tmp/yore-native-helper-phase2-sdl";
let bundle = resolve(outputDirectory, "YoreNativeHelperPhase2SDL.app");
for (let index = 2; index < process.argv.length; index++) {
  if (process.argv[index] === "--bundle" && index + 1 < process.argv.length)
    bundle = resolve(process.argv[++index]);
  else throw new Error(`Unknown or incomplete option: ${process.argv[index]}`);
}
assert.equal(resolve(bundle, ".."), outputDirectory, "Bundle must be a direct output child");
assert.ok(bundle.endsWith(".app"), "Bundle must have an .app leaf");
const build = JSON.parse(await readFile(resolve(outputDirectory, "build.json"), "utf8"));
assert.equal(build.classification, "partial-m1-helper-phase2-sdl-build");
try {
  await lstat(bundle);
  assert.fail(`Refusing to overwrite existing bundle: ${bundle}`);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const staging = await mkdtemp(resolve(outputDirectory, ".sdl-bundle-staging-"));
const contents = resolve(staging, "Contents");
const macos = resolve(contents, "MacOS");
const resources = resolve(contents, "Resources");
const runtime = resolve(resources, "runtime");
const native = resolve(resources, "native");
const frameworks = resolve(contents, "Frameworks");
await mkdir(macos, { recursive: true });
await mkdir(runtime, { recursive: true });
await mkdir(native, { recursive: true });
await mkdir(frameworks, { recursive: true });

async function cloneOrCopy(source, destination) {
  try {
    await copyFile(source, destination, constants.COPYFILE_FICLONE_FORCE);
  } catch (error) {
    if (!["ENOTSUP", "EINVAL", "EXDEV"].includes(error.code)) throw error;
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
await copyFile(
  resolve(repository, "scripts/native/helper-phase2-pattern-child.mjs"),
  resolve(runtime, "helper-phase2-pattern-child.mjs"),
);
await copyFile(
  resolve(build.sdl.library.path, "../../share/licenses/SDL3/LICENSE.txt"),
  resolve(resources, "SDL3-LICENSE.txt"),
);
await writeFile(
  resolve(contents, "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>YoreSDLHost</string><key>CFBundleIdentifier</key><string>org.yore.native-helper.phase2-sdl</string><key>CFBundleName</key><string>Yore SDL Host Gate</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>LSUIElement</key><true/></dict></plist>\n`,
);
await chmod(bundledBun, 0o755);
await chmod(bundledHelper, 0o755);
await rename(staging, bundle);

const packagedBun = resolve(bundle, "Contents/Resources/runtime/bun");
const packagedHelper = resolve(bundle, "Contents/MacOS/YoreSDLHost");
const packagedAddon = resolve(bundle, "Contents/Resources/native/macos-helper-transport.node");
const packagedSdl = resolve(bundle, "Contents/Frameworks/libSDL3.0.dylib");

function run(command) {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, `${command.join(" ")} failed: ${result.stderr.toString()}`);
  return `${result.stdout.toString()}${result.stderr.toString()}`.trim();
}

function linked(binary) {
  return run(["/usr/bin/otool", "-L", binary])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" (")[0])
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
    `Unapproved bundled helper dependency: ${dependency}`,
  );
}
assert.ok(helperDependencies.includes("@rpath/libSDL3.0.dylib"));
const sdlDependencies = linked(packagedSdl);
assert.equal(sdlDependencies[0], "@rpath/libSDL3.0.dylib");
for (const dependency of sdlDependencies.slice(1))
  assert.ok(dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"));
const loadCommands = run(["/usr/bin/otool", "-l", packagedHelper]);
assert.match(loadCommands, /@executable_path\/\.\.\/Frameworks/);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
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
  },
  expectedHashes: {
    bun: sha256(await readFile(sourceBun)),
    helper: build.outputs.helper.sha256,
    addon: build.outputs.addon.sha256,
    sdl: build.sdl.library.sha256,
    child: sha256(
      await readFile(resolve(repository, "scripts/native/helper-phase2-pattern-child.mjs")),
    ),
  },
  dependencies: {
    helper: helperDependencies,
    sdl: sdlDependencies,
    rpath: "@executable_path/../Frameworks",
  },
  limitations: [
    "Unsigned local feasibility bundle; no signing, notarization, updater, or clean-machine claim.",
    "Direct executable launch only; LaunchServices and Finder remain untested.",
    "Pattern presentation only; no CanvasKit, production renderer, input, IME, or accessibility.",
  ],
};
assert.deepEqual(evidence.hashes, evidence.expectedHashes);
await writeFile(resolve(outputDirectory, "package.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
