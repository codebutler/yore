// Native build tooling only: builds the native host's WebRTC library,
// libyore-rtc.dylib — libdatachannel with Mbed TLS (no OpenSSL, no media, no
// WebSocket), the Rust event-queue shim in sdk/platform/native/yore-native/src/rtc.rs
// and the C++ beside it that says which certificate a connection was shown.
// Sources are the exact commits vendor/libdatachannel/manifest.json pins,
// fetched into an external cache (never this checkout); runtime never
// downloads anything.
//
//   bun scripts/native/build-rtc.mjs --cache <dir> --fetch   # first time
//   bun scripts/native/build-rtc.mjs --cache <dir>           # offline rebuild
//
// The library and a provenance file land in `<cache>/lib`.
//
// For iOS the same libraries are linked into the Bun template instead
// (scripts/native/bun-ios/build-natives.sh, which builds the shim into
// libyore_native.a with the `rtc` feature): `--target ios-sim|ios` builds only
// the static archives, in `<cache>/build-<target>`, and prints their paths, one
// a line. `--source <dir>` reads the pinned sources from a directory another
// build fetched (`<its cache>/src`).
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
const shimInputs = [
  "Cargo.toml",
  "Cargo.lock",
  "src/lib.rs",
  "src/rtc.rs",
  "src/rtc_shown.cmake",
  "src/rtc_shown.cpp",
].map((name) => join(crateDirectory, name));
/** @import {SpawnSyncOptions} from "node:child_process" */
/** @param {string | NodeJS.ArrayBufferView} bytes */
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Tool output goes to stderr: stdout carries the result (a path, or the
// archive list) for the script that called this one.
/** @param {string} command @param {string[]} args @param {SpawnSyncOptions} [options] */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: ["ignore", 2, 2], ...options });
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
/** What the archives are built for: the macOS host, or iOS (the Simulator or
 *  a device), cross-compiled from it. iOS's deployment target is the
 *  template's (build-natives.sh). */
const TARGETS = {
  macos: { build: "build", cmake: /** @type {string[]} */ ([]), deploymentTarget: null },
  "ios-sim": {
    build: "build-ios-sim",
    cmake: [
      "-DCMAKE_SYSTEM_NAME=iOS",
      "-DCMAKE_OSX_SYSROOT=iphonesimulator",
      "-DCMAKE_OSX_ARCHITECTURES=arm64",
    ],
    deploymentTarget: "18.0",
  },
  ios: {
    build: "build-ios",
    cmake: [
      "-DCMAKE_SYSTEM_NAME=iOS",
      "-DCMAKE_OSX_SYSROOT=iphoneos",
      "-DCMAKE_OSX_ARCHITECTURES=arm64",
    ],
    deploymentTarget: "18.0",
  },
};
/** @typedef {keyof typeof TARGETS} RtcTarget */

/** Quotes one argument for the shell that runs CMake's Ninja compile
 *  commands, so a path with a space stays one argument. Double quotes, not
 *  single: CMake's compiler check drops a single quote that opens or closes
 *  the whole flags string, and then nothing compiles.
 *  @param {string} arg */
const shellQuote = (arg) =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `"${arg.replace(/[\\"$`]/g, "\\$&")}"`;

/** The C and C++ flags both libraries build with: Mbed TLS's user config
 *  header, and the prefix maps that keep this machine's paths out of the
 *  objects (assert messages, lambda type names), so a library or an executable
 *  that links these archives says nothing about where it was built. CMake puts
 *  `CMAKE_C_FLAGS` into each compile command as written, so each flag is
 *  quoted for the shell: a source or cache path may contain spaces
 *  (`~/Library/Caches/Yore Native`).
 *  @param {{config:string,source:string,build:string}} paths */
export function compilerFlags({ config, source, build }) {
  return [
    `-DMBEDTLS_USER_CONFIG_FILE="${config}"`,
    `-ffile-prefix-map=${source}=rtc`,
    `-ffile-prefix-map=${build}=rtc-build`,
  ]
    .map(shellQuote)
    .join(" ");
}

/** Builds Mbed TLS and libdatachannel (with libjuice and usrsctp) as static
 *  archives for `target`, from the pinned sources; returns the archives,
 *  libdatachannel's first.
 *  @param {{cache:string,fetch?:boolean,target?:RtcTarget,source?:string}} options */
export function buildRtcArchives({ cache, fetch = false, target = "macos", source }) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("The native WebRTC library currently requires macOS arm64");
  const platform = TARGETS[target];
  cache = resolve(cache);
  const pin = manifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  source = source ? resolve(source) : join(cache, "src");
  const build = join(cache, platform.build);
  const prefix = join(build, "prefix");
  const deploymentTarget = platform.deploymentTarget ?? pin.deploymentTarget;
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
  const flags = compilerFlags({ config, source, build });
  const common = [
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${deploymentTarget}`,
    "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
    `-DCMAKE_C_FLAGS=${flags}`,
    `-DCMAKE_CXX_FLAGS=${flags}`,
    `-DCMAKE_PREFIX_PATH=${prefix}`,
    `-DCMAKE_INSTALL_PREFIX=${prefix}`,
    ...platform.cmake,
    // Cross-compiling, CMake looks for packages only under the SDK: the
    // Mbed TLS this build installed is found under its prefix too.
    ...(platform.cmake.length ? [`-DCMAKE_FIND_ROOT_PATH=${prefix}`] : []),
  ];
  // JOBS bounds the compilers at once, as in the other native builds.
  const jobs = process.env.JOBS ? ["-j", process.env.JOBS] : [];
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
  run("ninja", ["-C", mbedtls, ...jobs, "install"], { stdio: ["ignore", "ignore", 2] });
  const datachannel = join(build, "libdatachannel");
  run("cmake", [
    "-S",
    join(source, "libdatachannel"),
    "-B",
    datachannel,
    ...common,
    ...pin.libdatachannelOptions,
    // Adds yrtc_shown_certificate beside the C interface.
    `-DCMAKE_PROJECT_libdatachannel_INCLUDE=${join(crateDirectory, "src/rtc_shown.cmake")}`,
    "-Wno-deprecated",
  ]);
  run("ninja", ["-C", datachannel, ...jobs], { stdio: ["ignore", "ignore", 2] });
  return [
    join(datachannel, "libdatachannel.a"),
    join(datachannel, "deps/libjuice/libjuice.a"),
    join(datachannel, "deps/usrsctp/usrsctplib/libusrsctp.a"),
    join(prefix, "lib/libmbedtls.a"),
    join(prefix, "lib/libmbedx509.a"),
    join(prefix, "lib/libmbedcrypto.a"),
  ];
}

/** Builds the macOS host's libyore-rtc.dylib and its provenance.
 *  @param {{cache:string,fetch?:boolean,source?:string}} options */
export function buildRtc({ cache, fetch = false, source }) {
  cache = resolve(cache);
  const pin = manifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const archives = buildRtcArchives({ cache, fetch, source });
  const build = join(cache, TARGETS.macos.build);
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
  /** @param {string} name */
  const value = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };
  const cache = value("--cache");
  if (!cache)
    throw new Error(
      "Usage: bun scripts/native/build-rtc.mjs --cache <dir> [--fetch] [--target ios-sim|ios] [--source <dir>]",
    );
  const fetch = args.includes("--fetch");
  const target = value("--target");
  const source = value("--source");
  if (target === undefined || target === "macos") console.log(buildRtc({ cache, fetch, source }));
  else if (target === "ios-sim" || target === "ios")
    console.log(buildRtcArchives({ cache, fetch, target, source }).join("\n"));
  else throw new Error(`Unknown --target ${target}: macos, ios-sim or ios`);
}
