#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const expectedVersion = "3.4.16";
const expectedSha256 = "7322236cd12090c3eb40b9728be4d49c76f66ad17d04369584d4ecad5cf77c68";
const upstream =
  "https://github.com/libsdl-org/SDL/releases/download/release-3.4.16/SDL3-3.4.16.tar.gz";

/** @type {string|undefined} */
let sourceTar;
/** @type {string|undefined} */
let outputDirectory;
for (let index = 2; index < process.argv.length; index++) {
  const argument = process.argv[index];
  if (argument === "--source-tar" && index + 1 < process.argv.length)
    sourceTar = resolve(process.argv[++index]);
  else if (argument === "--output" && index + 1 < process.argv.length)
    outputDirectory = resolve(process.argv[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(argument)}`);
}
assert.ok(sourceTar, "--source-tar is required (the script performs no network access)");
assert.ok(outputDirectory, "--output is required");
assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
await mkdir(outputDirectory, { recursive: false });

/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sourceHash = sha256(await readFile(sourceTar));
assert.equal(sourceHash, expectedSha256, "SDL source tarball hash mismatch");

/** @param {string[]} command */
function run(command) {
  const result = Bun.spawnSync(command, {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, TMPDIR: outputDirectory },
  });
  assert.equal(
    result.exitCode,
    0,
    `${command.join(" ")} failed:\n${result.stdout.toString()}${result.stderr.toString()}`,
  );
  return result.stdout.toString().trim();
}

run(["/usr/bin/tar", "-xf", sourceTar, "-C", outputDirectory]);
const source = resolve(outputDirectory, `SDL3-${expectedVersion}`);
const build = resolve(outputDirectory, "build");
const install = resolve(outputDirectory, "install");
const configure = [
  "/opt/homebrew/bin/cmake",
  "-S",
  source,
  "-B",
  build,
  "-G",
  "Ninja",
  "-DCMAKE_BUILD_TYPE=Release",
  `-DCMAKE_INSTALL_PREFIX=${install}`,
  "-DCMAKE_OSX_ARCHITECTURES=arm64",
  "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0",
  "-DCMAKE_INSTALL_NAME_DIR=@rpath",
  "-DCMAKE_DISABLE_FIND_PACKAGE_PkgConfig=TRUE",
  "-DSDL_SHARED=ON",
  "-DSDL_STATIC=OFF",
  "-DSDL_TEST_LIBRARY=OFF",
  "-DSDL_TESTS=OFF",
  "-DSDL_EXAMPLES=OFF",
  "-DSDL_HIDAPI_LIBUSB=OFF",
];
const buildCommand = ["/opt/homebrew/bin/cmake", "--build", build, "--parallel", "8"];
const installCommand = ["/opt/homebrew/bin/cmake", "--install", build];
run(configure);
run(buildCommand);
run(installCommand);

const library = resolve(install, "lib/libSDL3.0.dylib");
const installNames = run(["/usr/bin/otool", "-L", library])
  .split("\n")
  .slice(1)
  .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
  .filter(Boolean);
assert.equal(installNames[0], "@rpath/libSDL3.0.dylib");
for (const dependency of installNames.slice(1)) {
  assert.ok(
    dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/"),
    `SDL has a non-system dependency: ${String(dependency)}`,
  );
}
const buildVersion = run(["/usr/bin/vtool", "-show-build", library]);
assert.match(buildVersion, /platform MACOS/);
assert.match(buildVersion, /minos 14\.0/);

const evidence = {
  schema: 1,
  classification: "pinned-sdl3-source-build",
  version: expectedVersion,
  revision: "SDL-release-3.4.16-0-gfa2c02bb6",
  upstream,
  sourceTar,
  sourceSha256: sourceHash,
  deploymentTarget: "macOS 14.0 arm64",
  library: {
    path: library,
    sha256: sha256(await readFile(library)),
    bytes: (await Bun.file(library).arrayBuffer()).byteLength,
    installNames,
    buildVersion,
  },
  commands: { configure, build: buildCommand, install: installCommand },
  toolchain: {
    cmake: run(["/opt/homebrew/bin/cmake", "--version"]).split("\n")[0],
    clang: run(["/usr/bin/xcrun", "clang", "--version"]).split("\n")[0],
    sdkPath: run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"]),
    sdkVersion: run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"]),
  },
  exclusions: [
    "Scratch feasibility artifact only; not yet a committed vendored dependency.",
    "No CanvasKit, Yoga, or other vendor artifact was changed.",
  ],
};
await writeFile(resolve(outputDirectory, "build.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
