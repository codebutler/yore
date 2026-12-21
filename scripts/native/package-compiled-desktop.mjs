#!/usr/bin/env bun
import { z } from "zod";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { patchSetSha256, skiaPinSchema } from "./build-skia-dependencies.mjs";
import { compiledResourcePaths } from "./compiled-resource-paths.mjs";
import {
  createNativeDesktopPackageRecord,
  serializeNativeDesktopPackageRecord,
  withReleaseVerification,
} from "./native-desktop-package-record.mjs";
import {
  buildReleaseSigningPlan,
  executeReleasePipeline,
  lintEntitlementsPlist,
  loadEntitlementsMetadata,
  resolveReleaseSigningConfig,
} from "./release-signing.mjs";
import { nativeRtcLibrary, DEFAULT_RTC_LIBRARY } from "./rtc-library.ts";
import { verifyAngleArtifacts } from "../../sdk/platform/native/webgl/artifacts.ts";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
/** @param {string} file */
const hash = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
/** @param {string[]} command @param {string} [cwd] */
function run(command, cwd = repository) {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, `${String(command[0])}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

// Copy the entire non-system dependency closure; rewrite every edge to the
// copied sibling and remove developer-machine rpaths before signing.
/**
 * @param {string} source
 * @param {string} directory
 * @param {Map<string,string>} [copied]
 * @param {{ sign?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function copyNativeLibrary(source, directory, copied = new Map(), options = {}) {
  source = await realpath(source);
  const name = basename(source);
  if (copied.has(name)) {
    assert.equal(copied.get(name), source, `Conflicting native library name: ${name}`);
    return join(directory, name);
  }
  copied.set(name, source);
  await mkdir(directory, { recursive: true });
  const target = join(directory, name);
  await copyFile(source, target);
  const load = run(["/usr/bin/otool", "-l", source]);
  const rpaths = [...load.matchAll(/cmd LC_RPATH\s+cmdsize \d+\s+path (.+) \(offset/g)].map(
    (m) => m[1],
  );
  const expand = /** @param {string} path */ (path) =>
    path.replace(/^@loader_path/, dirname(source));
  const dependencies = run(["/usr/bin/otool", "-L", source])
    .split("\n")
    .slice(2)
    .map(/** @param {string} line */ (line) => line.trim().split(" (compatibility version")[0])
    .filter(Boolean);
  for (const dependency of dependencies) {
    if (dependency.startsWith("/usr/lib/") || dependency.startsWith("/System/Library/")) continue;
    const candidates = dependency.startsWith("@rpath/")
      ? rpaths.map((path) => join(expand(path), dependency.slice(7)))
      : [expand(dependency)];
    let selected;
    for (const candidate of candidates) {
      if (!candidate.startsWith("/")) continue;
      try {
        selected = await realpath(candidate);
        break;
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      }
    }
    assert.ok(selected, `Cannot resolve ${String(dependency)} from ${source}`);
    const child = await copyNativeLibrary(selected, directory, copied, options);
    run([
      "/usr/bin/install_name_tool",
      "-change",
      dependency,
      `@loader_path/${basename(child)}`,
      target,
    ]);
  }
  run(["/usr/bin/install_name_tool", "-id", `@rpath/${name}`, target]);
  for (const path of rpaths) run(["/usr/bin/install_name_tool", "-delete_rpath", path, target]);
  if (options.sign !== false) {
    run(["/usr/bin/codesign", "--force", "--sign", "-", target]);
  }
  return target;
}

/** Ad-hoc signs a whole `.app` bundle (its libraries already are), then
 * verifies it strictly. Kept synchronous for standalone app bundle callers.
 * @param {string} bundle */
export function signBundle(bundle) {
  run(["/usr/bin/codesign", "--force", "--sign", "-", bundle]);
  run(["/usr/bin/codesign", "--verify", "--deep", "--strict", bundle]);
}

const libraryRecord = z.looseObject({ path: z.string(), sha256: z.string() });
/** A built libyore-skia.dylib's manifest.json (build-skia-ffi.mjs). */
export const nativeBuildRecord = z.looseObject({
  abi: z.number(),
  skia: z.string(),
  patch: z.string(),
  library: libraryRecord,
  sdl: libraryRecord,
  inputs: z.record(z.string(), z.string()),
  angle: z.looseObject({ cache: z.string() }).optional(),
});
/** A built libyore-skia.dylib's manifest.json, checked against this
 *  checkout: the library and its SDL unchanged since the build, the Skia pin
 *  and patches the checkout's, and every native source it was compiled from
 *  as the checkout has it. A library built from another revision (missing an
 *  export the TypeScript side binds) fails here with the file that differs,
 *  not later at dlopen. Rebuild it with scripts/native/build-skia-ffi.mjs.
 *  @param {string} library */
export async function verifiedNativeBuild(library) {
  const manifest = nativeBuildRecord.parse(
    JSON.parse(await readFile(join(dirname(library), "manifest.json"), "utf8")),
  );
  assert.equal(await hash(library), manifest.library.sha256, "Native library changed since build");
  const pin = skiaPinSchema.parse(
    JSON.parse(await readFile(join(repository, "vendor/skia/manifest.json"), "utf8")),
  );
  assert.equal(manifest.skia, pin.commit, "Native Skia pin differs from checkout");
  assert.equal(manifest.patch, patchSetSha256(pin), "Native Skia patches differ from checkout");
  for (const [path, expected] of Object.entries(manifest.inputs)) {
    const match = path.match(/\/(sdk|vendor)\/(.+)$/);
    assert.ok(match, `Unrecognized native build input: ${path}`);
    assert.equal(
      await hash(join(repository, match[1], match[2])),
      expected,
      `Stale native source: ${path} (rebuild with scripts/native/build-skia-ffi.mjs)`,
    );
  }
  const sdl = resolve(dirname(library), manifest.sdl.path);
  assert.equal(await hash(sdl), manifest.sdl.sha256, "SDL changed since build");
  return manifest;
}

const ANGLE_LIBRARIES = ["libEGL.dylib", "libGLESv2.dylib"];
/** Where the packaged ANGLE libraries sit under Resources/native; the runtime
 *  reads them through `angle/verified-manifest.json` (`verifyAngleArtifacts`). */
const PACKAGED_ANGLE = "angle/angle/out/YoreMetal";

/**
 * What the packaged records say besides the hashes.
 * @typedef {{
 *   abi: number,
 *   skia: string,
 *   patch: string,
 *   sdl: string,
 *   rtcProvenance: Record<string, unknown>,
 *   angle?: Record<string, unknown>,
 * }} PackagedNativeRecords
 */

/**
 * Writes the records the packaged runtime checks its native libraries against —
 * `manifest.json` (Skia and SDL), the WebRTC library's `provenance.json`
 * (`nativeRtcLibrary`) and ANGLE's `verified-manifest.json`
 * (`verifyAngleArtifacts`) — hashing each library as it is in `frameworks`.
 * Call it after the nested code is signed: signing rewrites a library's bytes,
 * so a hash taken before it names a file that never ships.
 * @param {string} frameworks The bundle's `Contents/Resources/native`.
 * @param {PackagedNativeRecords} records
 */
export async function writePackagedNativeRecords(frameworks, records) {
  /** @param {unknown} value */
  const json = (value) => JSON.stringify(value, null, 2) + "\n";
  await writeFile(
    join(frameworks, "provenance.json"),
    json({ ...records.rtcProvenance, sha256: await hash(join(frameworks, "libyore-rtc.dylib")) }),
  );
  if (records.angle) {
    /** @type {Record<string,string>} */
    const libraries = {};
    for (const name of ANGLE_LIBRARIES)
      libraries[name] = await hash(join(frameworks, PACKAGED_ANGLE, name));
    await writeFile(
      join(frameworks, "angle/verified-manifest.json"),
      json({ ...records.angle, libraries }),
    );
  }
  await writeFile(
    join(frameworks, "manifest.json"),
    json({
      schema: 1,
      abi: records.abi,
      skia: records.skia,
      patch: records.patch,
      library: {
        path: "libyore-skia.dylib",
        sha256: await hash(join(frameworks, "libyore-skia.dylib")),
      },
      sdl: { path: records.sdl, sha256: await hash(join(frameworks, records.sdl)) },
      ...(records.angle ? { angle: { cache: "angle" } } : {}),
    }),
  );
}

/**
 * Checks a packaged bundle's native libraries the way its runtime will: ANGLE
 * through `verifyAngleArtifacts`, WebRTC through `nativeRtcLibrary` against the
 * bundled runtime sources, and Skia and SDL against `manifest.json`. A bundle
 * that would not start, or would start with YoreNet off, fails here instead.
 * @param {string} contents The bundle's `Contents`.
 */
export async function verifyPackagedNative(contents) {
  const frameworks = join(contents, "Resources/native");
  const manifest = nativeBuildRecord
    .omit({ inputs: true })
    .parse(JSON.parse(await readFile(join(frameworks, "manifest.json"), "utf8")));
  if (manifest.angle) await verifyAngleArtifacts(join(frameworks, manifest.angle.cache));
  const rtc = nativeRtcLibrary(
    join(contents, "Resources/runtime"),
    join(frameworks, "libyore-rtc.dylib"),
  );
  assert.ok(
    "path" in rtc,
    `Packaged WebRTC library: ${"unavailable" in rtc ? rtc.unavailable : ""}`,
  );
  for (const entry of [manifest.library, manifest.sdl])
    assert.equal(
      await hash(join(frameworks, entry.path)),
      entry.sha256,
      `Packaged ${entry.path} differs from manifest.json`,
    );
}

/**
 * @typedef {{
 *   library?: string,
 *   output: string,
 *   rtc?: string,
 *   sign?: string,
 *   entitlements?: string,
 *   notarize?: boolean,
 *   staple?: boolean,
 *   archive?: "zip" | "dmg",
 *   archiveOutput?: string,
 *   notarizeDmg?: boolean,
 *   verifyGatekeeper?: boolean,
 *   skipGatekeeper?: boolean,
 *   dryRun?: boolean,
 *   record?: string,
 *   keychainProfile?: string,
 *   keychain?: string,
 *   key?: string,
 *   keyId?: string,
 *   issuer?: string,
 *   appleId?: string,
 *   teamId?: string,
 *   password?: string,
 *   env?: Record<string, string | undefined>,
 *   runner?: (command: string[], options?: { cwd?: string }) =>
 *     | { exitCode: number, stdout: string, stderr: string }
 *     | Promise<{ exitCode: number, stdout: string, stderr: string }>,
 * }} PackageCompiledDesktopOptions
 */

/** @param {PackageCompiledDesktopOptions} options */
export async function packageCompiledDesktop(options) {
  const output = resolve(options.output);
  assert.ok(output.endsWith(".app"), "Output must end in .app");

  const signingConfig = resolveReleaseSigningConfig(options, {
    bundlePath: output,
    env: options.env,
  });

  const entitlementsMeta = signingConfig.entitlementsPath
    ? await loadEntitlementsMetadata(signingConfig.entitlementsPath)
    : undefined;

  if (signingConfig.dryRun) {
    if (entitlementsMeta && process.platform === "darwin") {
      await lintEntitlementsPlist(entitlementsMeta.path, { runner: options.runner });
    }
    const plan = buildReleaseSigningPlan({
      bundlePath: output,
      config: signingConfig,
      entitlementsSha256: entitlementsMeta?.sha256,
    });
    return { dryRun: true, output, plan };
  }

  assert.ok(process.platform === "darwin" && process.arch === "arm64", "Requires macOS arm64");
  assert.ok(options.library, "Packaging requires --library <built-libyore-skia.dylib>");
  if (entitlementsMeta) {
    await lintEntitlementsPlist(entitlementsMeta.path, { runner: options.runner });
  }

  try {
    await lstat(output);
    throw new Error(`Output already exists: ${output}`);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }

  const library = resolve(options.library);
  const rtc = options.rtc ?? DEFAULT_RTC_LIBRARY;
  const manifest = await verifiedNativeBuild(library);
  const sdl = resolve(dirname(library), manifest.sdl.path);
  const rtcSelection = nativeRtcLibrary(repository, rtc);
  assert.ok(
    "path" in rtcSelection,
    `WebRTC is required for packaging: ${"unavailable" in rtcSelection ? rtcSelection.unavailable : ""}`,
  );

  await mkdir(dirname(output), { recursive: true });
  const stagingRoot = await mkdtemp(join(dirname(output), ".yore-package-"));
  const stagedBundle = join(stagingRoot, basename(output));
  const contents = join(stagedBundle, "Contents");
  const frameworks = join(contents, "Resources/native");
  const runtime = join(contents, "Resources/runtime");
  let createdArchivePath;
  try {
    await mkdir(join(contents, "MacOS"), { recursive: true });
    await mkdir(runtime, { recursive: true });
    const roots = new Set([
      "apps",
      "sdk",
      "shell",
      "vendor",
      "fonts",
      "img",
      "documents",
      "docs",
      "music",
      "roms",
      "data",
      "soundfonts",
      "templates",
      "web",
      "blog",
    ]);
    // A tracked-file allowlist avoids copying profiles, node_modules, credentials,
    // screenshots and local caches. Worker modules retain their source layout.
    const files = run(["git", "ls-files", "-z"])
      .split("\0")
      .filter(
        (path) =>
          roots.has(path.split("/")[0]) &&
          !/(?:^|\/)(?:test-fixtures|fixtures)\//.test(path) &&
          !/\.(?:test|spec)\.[^/]+$/.test(path),
      );
    for (const path of files) {
      assert.ok(
        (await lstat(join(repository, path))).isFile(),
        `Resource must be a regular file: ${path}`,
      );
      const destination = join(runtime, path);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(repository, path), destination);
    }
    /** @type {Map<string,string>} */
    const copied = new Map();
    const copyOptions = { sign: false };
    const packagedLibrary = await copyNativeLibrary(library, frameworks, copied, copyOptions);
    assert.equal(basename(packagedLibrary), "libyore-skia.dylib");
    const packagedSdl = await copyNativeLibrary(sdl, frameworks, copied, copyOptions);
    const packagedRtc = await copyNativeLibrary(rtc, frameworks, copied, copyOptions);
    assert.equal(basename(packagedRtc), "libyore-rtc.dylib");
    const rtcProvenance = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await readFile(join(dirname(rtc), "provenance.json"), "utf8")));
    /** @type {Record<string, unknown> | undefined} */
    let angle;
    if (manifest.angle?.cache) {
      const cache = resolve(dirname(library), manifest.angle.cache);
      const source = await verifyAngleArtifacts(cache);
      /** @type {Map<string,string>} */
      const angleLibraries = new Map();
      angle = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(await readFile(join(cache, "verified-manifest.json"), "utf8")));
      for (const name of ANGLE_LIBRARIES)
        await copyNativeLibrary(
          join(source, name),
          join(frameworks, PACKAGED_ANGLE),
          angleLibraries,
          copyOptions,
        );
    }
    /** @type {PackagedNativeRecords} */
    const nativeRecords = {
      abi: manifest.abi,
      skia: manifest.skia,
      patch: manifest.patch,
      sdl: basename(packagedSdl),
      rtcProvenance,
      ...(angle ? { angle } : {}),
    };
    const build = await Bun.build({
      entrypoints: [join(repository, "scripts/native/compiled-desktop.mjs")],
      target: "bun",
      compile: {
        outfile: join(contents, "MacOS/Yore"),
        autoloadDotenv: false,
        autoloadBunfig: false,
      },
      plugins: [compiledResourcePaths(repository)],
    });
    assert.ok(build.success, build.logs.map(String).join("\n"));
    await writeFile(
      join(contents, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Yore</string>
<key>CFBundleIdentifier</key><string>computer.yore.desktop</string>
<key>CFBundleName</key><string>Yore</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSCameraUsageDescription</key><string>Yore uses your camera when you open a camera app.</string>
<key>NSMicrophoneUsageDescription</key><string>Yore uses your microphone when you record audio.</string>
</dict></plist>\n`,
    );

    // Contents/Resources/package.json is sealed by codesign, so it captures
    // pre-signing metadata before inside-out signing runs. Post-notarization
    // fields (submissionId, stapled, gatekeeperAssessed, archive) are emitted
    // in the finalized provenance record outside the sealed bundle.
    const preSealRecord = createNativeDesktopPackageRecord({
      bun: Bun.version,
      revision: run(["git", "rev-parse", "HEAD"]).trim(),
      // The working tree is packaged, so HEAD alone does not name it.
      dirty: run(["git", "status", "--porcelain"]).trim() !== "",
      resources: files.length,
      angle: Boolean(angle),
      signing: {
        mode: signingConfig.mode,
        ...(signingConfig.identitySummary !== undefined
          ? { identitySummary: signingConfig.identitySummary }
          : {}),
        hardenedRuntime: signingConfig.hardenedRuntime,
        timestamped: signingConfig.timestamped,
        ...(entitlementsMeta ? { entitlementsSha256: entitlementsMeta.sha256 } : {}),
        notarized: false,
        stapled: false,
        gatekeeperAssessed: false,
      },
    });
    await writeFile(
      join(contents, "Resources/package.json"),
      serializeNativeDesktopPackageRecord(preSealRecord),
    );

    const releaseResult = await executeReleasePipeline({
      bundlePath: stagedBundle,
      config: signingConfig,
      entitlementsSha256: entitlementsMeta?.sha256,
      runner: options.runner,
      cwd: repository,
      // The records hash the libraries as they ship, so they are written once
      // signing has rewritten them, and sealed into the bundle after.
      beforeSeal: () => writePackagedNativeRecords(frameworks, nativeRecords),
    });
    createdArchivePath = releaseResult.archiveOutput;
    await verifyPackagedNative(contents);

    const finalRecord = withReleaseVerification(preSealRecord, {
      notarized: releaseResult.signing.notarized,
      ...(releaseResult.signing.submissionId !== undefined
        ? { submissionId: releaseResult.signing.submissionId }
        : {}),
      stapled: releaseResult.signing.stapled,
      gatekeeperAssessed: releaseResult.signing.gatekeeperAssessed,
      ...(releaseResult.signing.archive !== undefined
        ? { archive: releaseResult.signing.archive }
        : {}),
    });

    await rename(stagedBundle, output);
    await rm(stagingRoot, { recursive: true, force: true });

    const externalRecordPath =
      signingConfig.recordPath ??
      (signingConfig.notarize || signingConfig.archive
        ? `${output.slice(0, -4)}.package-record.json`
        : undefined);
    if (externalRecordPath) {
      await mkdir(dirname(externalRecordPath), { recursive: true });
      await writeFile(externalRecordPath, serializeNativeDesktopPackageRecord(finalRecord));
    }

    console.log(output);
    return {
      dryRun: false,
      output,
      archiveOutput: releaseResult.archiveOutput,
      recordPath: externalRecordPath,
      record: finalRecord,
    };
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true });
    if (createdArchivePath) {
      await rm(createdArchivePath, { force: true });
    }
    throw error;
  }
}

export const PACKAGE_CLI_USAGE =
  "Usage: bun run native:package --library <built-libyore-skia.dylib> --output <Yore.app> [options]\n" +
  "Options:\n" +
  "  --rtc <path>                 Path to libyore-rtc.dylib (default: cached build)\n" +
  "  --sign <identity>            Codesign identity or '-' for ad-hoc (env: YORE_CODESIGN_IDENTITY)\n" +
  "  --entitlements <path>        Entitlements plist (default: scripts/native/entitlements/yore-desktop.plist for Developer ID)\n" +
  "  --archive <zip|dmg>          Create distributable .zip or .dmg archive (env: YORE_RELEASE_ARCHIVE)\n" +
  "  --archive-output <path>      Override archive output path\n" +
  "  --notarize                   Submit signed archive to Apple notarytool (requires Developer ID + credentials)\n" +
  "  --notarize-dmg               Shorthand for --notarize --archive dmg (staples both .app and .dmg)\n" +
  "  --staple / --no-staple       Staple & validate notarization ticket (default: true with --notarize)\n" +
  "  --verify-gatekeeper          Run spctl --assess (default: true with --notarize; rejected for ad-hoc)\n" +
  "  --skip-gatekeeper            Skip spctl --assess (only permitted for ad-hoc / non-notarized builds)\n" +
  "  --keychain-profile <name>    notarytool keychain profile (env: YORE_NOTARY_KEYCHAIN_PROFILE)\n" +
  "  --keychain <path>            Optional keychain path for --keychain-profile (env: YORE_NOTARY_KEYCHAIN)\n" +
  "  --key <path>                 ASC API key .p8 path (env: YORE_NOTARY_KEY_PATH)\n" +
  "  --key-id <id>                ASC API key ID (env: YORE_NOTARY_KEY_ID)\n" +
  "  --issuer <uuid>              ASC API issuer UUID (env: YORE_NOTARY_ISSUER)\n" +
  "  --apple-id <email>           Apple ID for notarytool (env: YORE_NOTARY_APPLE_ID)\n" +
  "  --team-id <id>               Apple Developer Team ID (env: YORE_NOTARY_TEAM_ID)\n" +
  "  --password <secret>          App-specific password (env: YORE_NOTARY_PASSWORD)\n" +
  "  --record <path>              Write finalized release package record JSON to <path>\n" +
  "  --dry-run                    Print redacted signing/notarization plan JSON without building or calling Apple tools\n" +
  "  --help                       Show this help text";

/**
 * Parse CLI arguments for `package-compiled-desktop.mjs`.
 * @param {readonly string[]} argv
 */
export function parsePackageCliArgs(argv) {
  /** @type {PackageCompiledDesktopOptions & { help?: boolean }} */
  const options = { output: "", rtc: DEFAULT_RTC_LIBRARY };

  /** @param {number} index @param {string} flag */
  function requireValue(index, flag) {
    const value = argv[index + 1];
    assert.ok(value !== undefined && !value.startsWith("--"), `Missing value for option: ${flag}`);
    return value;
  }

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--library":
        options.library = resolve(requireValue(i, flag));
        i++;
        break;
      case "--output":
        options.output = resolve(requireValue(i, flag));
        i++;
        break;
      case "--rtc":
        options.rtc = resolve(requireValue(i, flag));
        i++;
        break;
      case "--sign": {
        const value = argv[i + 1];
        assert.ok(
          value !== undefined && !value.startsWith("--"),
          "Missing value for option: --sign",
        );
        options.sign = value;
        i++;
        break;
      }
      case "--entitlements":
        options.entitlements = resolve(requireValue(i, flag));
        i++;
        break;
      case "--archive": {
        const value = requireValue(i, flag);
        assert.ok(
          value === "zip" || value === "dmg",
          `Invalid --archive format: ${value} (expected "zip" or "dmg")`,
        );
        options.archive = value;
        i++;
        break;
      }
      case "--archive-output":
        options.archiveOutput = resolve(requireValue(i, flag));
        i++;
        break;
      case "--notarize":
        options.notarize = true;
        break;
      case "--notarize-dmg":
        options.notarizeDmg = true;
        break;
      case "--staple":
        options.staple = true;
        break;
      case "--no-staple":
        options.staple = false;
        break;
      case "--verify-gatekeeper":
        options.verifyGatekeeper = true;
        break;
      case "--skip-gatekeeper":
        options.skipGatekeeper = true;
        break;
      case "--keychain-profile":
        options.keychainProfile = requireValue(i, flag);
        i++;
        break;
      case "--keychain":
        options.keychain = resolve(requireValue(i, flag));
        i++;
        break;
      case "--key":
        options.key = resolve(requireValue(i, flag));
        i++;
        break;
      case "--key-id":
        options.keyId = requireValue(i, flag);
        i++;
        break;
      case "--issuer":
        options.issuer = requireValue(i, flag);
        i++;
        break;
      case "--apple-id":
        options.appleId = requireValue(i, flag);
        i++;
        break;
      case "--team-id":
        options.teamId = requireValue(i, flag);
        i++;
        break;
      case "--password":
        options.password = requireValue(i, flag);
        i++;
        break;
      case "--record":
        options.record = resolve(requireValue(i, flag));
        i++;
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      default:
        throw new Error(`Unknown or incomplete option: ${String(flag)}`);
    }
  }

  return options;
}

if (import.meta.main) {
  const options = parsePackageCliArgs(process.argv.slice(2));
  if (options.help) {
    console.log(PACKAGE_CLI_USAGE);
    process.exit(0);
  }
  assert.ok(options.output && (options.library || options.dryRun), PACKAGE_CLI_USAGE);
  const result = await packageCompiledDesktop(options);
  if (result.dryRun) {
    console.log(JSON.stringify(result.plan, null, 2));
  }
}
