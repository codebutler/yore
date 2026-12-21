// Native build tooling only: builds the native host's WebRTC library,
// libyore-rtc.dylib — libdatachannel with Mbed TLS (no OpenSSL, no media, no
// WebSocket) and the Rust event-queue shim in sdk/platform/native/yore-native/src/rtc.rs.
// Sources are the exact commits vendor/libdatachannel/manifest.json pins,
// fetched into an external cache (never this checkout); runtime never
// downloads anything.
//
//   bun scripts/native/build-rtc.mjs --cache <dir> --fetch   # first time
//   bun scripts/native/build-rtc.mjs --cache <dir>           # offline rebuild
//
// The library and a provenance file land in `<cache>/lib`.
import { z } from "zod";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const manifestPath = join(repository, "vendor/libdatachannel/manifest.json");
const crateDirectory = join(repository, "sdk/platform/native/yore-native");
const crateManifestPath = join(crateDirectory, "Cargo.toml");
const shimInputs = ["Cargo.toml", "Cargo.lock", "src/lib.rs", "src/rtc.rs"].map((name) =>
  join(crateDirectory, name),
);
/** @import {SpawnSyncOptions} from "node:child_process" */
/** @param {string | NodeJS.ArrayBufferView} bytes */
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {string} command @param {string[]} args @param {SpawnSyncOptions} [options] */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

/** @param {string} directory @param {...string} args */
function git(directory, ...args) {
  const result = spawnSync("git", ["-C", directory, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${directory}`);
  return result.stdout.trim();
}

/** @param {string} directory @param {z.infer<typeof sourcePin>} pin */
function fetchSource(directory, pin) {
  if (existsSync(directory)) return;
  run("git", [
    "-c",
    "advice.detachedHead=false",
    "clone",
    "--quiet",
    "--branch",
    pin.tag,
    "--depth",
    "1",
    pin.url,
    directory,
  ]);
  run("git", [
    "-C",
    directory,
    "-c",
    "advice.detachedHead=false",
    "checkout",
    "--quiet",
    pin.commit,
  ]);
  run("git", ["-C", directory, "submodule", "update", "--quiet", "--init", "--depth", "1"]);
}

/** The checkout is exactly the pinned commit and submodules, unmodified. */
/** @param {string} directory @param {z.infer<typeof sourcePin>} pin */
function verifySource(directory, pin) {
  if (git(directory, "rev-parse", "HEAD") !== pin.commit)
    throw new Error(`${directory} is not at the pinned commit ${pin.commit}`);
  if (git(directory, "status", "--porcelain", "--ignore-submodules=none"))
    throw new Error(`${directory} has local changes`);
  for (const [path, commit] of Object.entries(pin.submodules))
    if (git(join(directory, path), "rev-parse", "HEAD") !== commit)
      throw new Error(`${directory}/${path} is not at the pinned commit ${commit}`);
}

const sourcePin = z.looseObject({
  url: z.string(),
  tag: z.string(),
  commit: z.string(),
  submodules: z.record(z.string(), z.string()),
});
const manifestSchema = z.looseObject({
  sources: z.record(z.string(), sourcePin),
  mbedtlsConfig: z.array(z.string()),
  deploymentTarget: z.string(),
  libdatachannelOptions: z.array(z.string()),
});
/** @param {{cache:string,fetch?:boolean}} options */
export function buildRtc({ cache, fetch = false }) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("The native WebRTC library currently requires macOS arm64");
  cache = resolve(cache);
  const pin = manifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const source = join(cache, "src");
  const build = join(cache, "build");
  const prefix = join(build, "prefix");
  mkdirSync(source, { recursive: true });
  for (const [name, entry] of Object.entries(pin.sources)) {
    const directory = join(source, name);
    if (fetch) fetchSource(directory, entry);
    else if (!existsSync(directory))
      throw new Error(`Missing ${directory}; run once with --fetch (build-time network)`);
    verifySource(directory, entry);
  }

  // Mbed TLS takes its options from a user config header, not edited sources.
  mkdirSync(build, { recursive: true });
  const config = join(build, "yore-mbedtls-config.h");
  writeFileSync(config, pin.mbedtlsConfig.map((name) => `#define ${name}\n`).join(""));
  // The prefix maps keep this machine's paths out of the objects (assert
  // messages, lambda type names), so a library or an executable that links
  // these archives says nothing about where it was built.
  const flags = [
    `-DMBEDTLS_USER_CONFIG_FILE='"${config}"'`,
    `-ffile-prefix-map=${source}=rtc`,
    `-ffile-prefix-map=${build}=rtc-build`,
  ].join(" ");
  const common = [
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${pin.deploymentTarget}`,
    "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
    `-DCMAKE_C_FLAGS=${flags}`,
    `-DCMAKE_CXX_FLAGS=${flags}`,
    `-DCMAKE_PREFIX_PATH=${prefix}`,
    `-DCMAKE_INSTALL_PREFIX=${prefix}`,
  ];
  const mbedtls = join(build, "mbedtls");
  run("cmake", [
    "-S",
    join(source, "mbedtls"),
    "-B",
    mbedtls,
    ...common,
    "-DENABLE_TESTING=OFF",
    "-DENABLE_PROGRAMS=OFF",
    "-Wno-deprecated",
  ]);
  run("ninja", ["-C", mbedtls, "install"], { stdio: ["ignore", "ignore", "inherit"] });
  const datachannel = join(build, "libdatachannel");
  run("cmake", [
    "-S",
    join(source, "libdatachannel"),
    "-B",
    datachannel,
    ...common,
    ...pin.libdatachannelOptions,
    "-Wno-deprecated",
  ]);
  run("ninja", ["-C", datachannel], { stdio: ["ignore", "ignore", "inherit"] });

  const rustTarget = join(build, "yore-native");
  run(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      crateManifestPath,
      "--no-default-features",
      "--features",
      "rtc",
    ],
    {
      env: {
        ...process.env,
        CARGO_TARGET_DIR: rustTarget,
        MACOSX_DEPLOYMENT_TARGET: pin.deploymentTarget,
      },
    },
  );
  const rustArchive = join(rustTarget, "release/libyore_native.a");

  const archives = [
    join(datachannel, "libdatachannel.a"),
    join(datachannel, "deps/libjuice/libjuice.a"),
    join(datachannel, "deps/usrsctp/usrsctplib/libusrsctp.a"),
    join(prefix, "lib/libmbedtls.a"),
    join(prefix, "lib/libmbedx509.a"),
    join(prefix, "lib/libmbedcrypto.a"),
  ];
  const output = join(cache, "lib");
  mkdirSync(output, { recursive: true });
  const library = join(output, "libyore-rtc.dylib");
  const temporary = join(output, `libyore-rtc.${String(process.pid)}.tmp.dylib`);
  rmSync(temporary, { force: true });
  run("clang++", [
    "-dynamiclib",
    "-O2",
    "-arch",
    "arm64",
    `-mmacosx-version-min=${pin.deploymentTarget}`,
    `-Wl,-force_load,${rustArchive}`,
    // libdatachannel's C API is the library's own surface too.
    `-Wl,-force_load,${String(archives[0])}`,
    ...archives.slice(1),
    "-install_name",
    "@rpath/libyore-rtc.dylib",
    "-o",
    temporary,
  ]);
  renameSync(temporary, library);
  const shimHash = createHash("sha256");
  for (const path of shimInputs) shimHash.update(readFileSync(path));
  const provenance = {
    library: "libyore-rtc.dylib",
    sha256: hash(readFileSync(library)),
    manifestSha256: hash(readFileSync(manifestPath)),
    shimSha256: shimHash.digest("hex"),
    sources: Object.fromEntries(
      Object.entries(pin.sources).map(([name, entry]) => [name, entry.commit]),
    ),
  };
  writeFileSync(join(output, "provenance.json"), JSON.stringify(provenance, null, 2) + "\n");
  return library;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--cache");
  if (at < 0 || !args[at + 1])
    throw new Error("Usage: bun scripts/native/build-rtc.mjs --cache <dir> [--fetch]");
  console.log(buildRtc({ cache: args[at + 1], fetch: args.includes("--fetch") }));
}
