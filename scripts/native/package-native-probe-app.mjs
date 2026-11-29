#!/usr/bin/env bun
import assert from "node:assert/strict";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
let addonPath = "/private/tmp/yore-native-host/macos-host.node";
let bundlePath = "/private/tmp/yore-native-host/YoreNativeProbeFeasibility.app";
let output = "/private/tmp/yore-native-host/native-bundle.json";
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--bundle" && args[index + 1]) bundlePath = resolve(args[++index]);
  else if (args[index] === "--out" && args[index + 1]) output = resolve(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(bundlePath.startsWith("/private/tmp/"), "Probe bundle must stay beneath /private/tmp");
assert.equal(
  dirname(bundlePath),
  "/private/tmp/yore-native-host",
  "Probe bundle must be a direct child of the owned temporary output directory",
);
assert.ok(
  basename(bundlePath).endsWith(".app") && basename(bundlePath) !== ".app",
  "Probe bundle must be a named .app leaf",
);
assert.ok(output.startsWith("/private/tmp/"), "Probe evidence must stay beneath /private/tmp");

const bunSource = await realpath(process.execPath);
const runnerSource = resolve(repository, "scripts/native/bundle-probe-runner.mjs");
const ownershipMarker = "yore-native-probe-feasibility-v1\n";
const existingMarker = resolve(bundlePath, "Contents/Resources/.yore-native-probe-owner");
let existing = false;
let existingMetadata;
try {
  existingMetadata = await lstat(bundlePath);
} catch (error) {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT")
    throw error;
}
if (existingMetadata) {
  assert.ok(
    existingMetadata.isDirectory() && !existingMetadata.isSymbolicLink(),
    "Existing bundle is not a directory",
  );
  assert.equal(
    await readFile(existingMarker, "utf8"),
    ownershipMarker,
    "Refusing to overwrite a .app without the native-probe ownership marker",
  );
  existing = true;
}
const stagingPath = `${bundlePath}.staging-${String(process.pid)}-${String(Date.now())}`;
const stagingContents = resolve(stagingPath, "Contents");
const stagingMacos = resolve(stagingContents, "MacOS");
const stagingResources = resolve(stagingContents, "Resources");
const runnerEvidence = resolve(dirname(output), "native-bundle-runner.json");

await mkdir(stagingMacos, { recursive: true });
await mkdir(stagingResources, { recursive: true });
await copyFile(bunSource, resolve(stagingMacos, "bun"));
await copyFile(addonPath, resolve(stagingResources, "macos-host.node"));
const runnerBuild = await Bun.build({
  entrypoints: [runnerSource],
  outdir: stagingResources,
  naming: "bundle-probe-runner.mjs",
  target: "bun",
  format: "esm",
  minify: false,
  sourcemap: "none",
});
assert.equal(runnerBuild.success, true, runnerBuild.logs.map((log) => log.message).join("\n"));
await copyFile(`${addonPath}.build.json`, resolve(stagingResources, "macos-host.node.build.json"));
await writeFile(
  resolve(stagingMacos, "YoreNativeProbe"),
  `#!/bin/sh\nset -eu\nAPP_ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"\nexec "$APP_ROOT/MacOS/bun" "$APP_ROOT/Resources/bundle-probe-runner.mjs" "$@"\n`,
);
await chmod(resolve(stagingMacos, "YoreNativeProbe"), 0o755);
await chmod(resolve(stagingMacos, "bun"), 0o755);
await writeFile(resolve(stagingResources, ".yore-native-probe-owner"), ownershipMarker);
await writeFile(
  resolve(stagingContents, "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>YoreNativeProbe</string><key>CFBundleIdentifier</key><string>org.yore.native-probe</string><key>CFBundleName</key><string>Yore Native Probe</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>14.0</string></dict></plist>\n`,
);
if (existing) await rm(bundlePath, { recursive: true });
await rename(stagingPath, bundlePath);

const contents = resolve(bundlePath, "Contents");
const macos = resolve(contents, "MacOS");
const resources = resolve(contents, "Resources");
const bundledBun = resolve(macos, "bun");
const launcher = resolve(macos, "YoreNativeProbe");
const bundledAddon = resolve(resources, "macos-host.node");
const bundledRunner = resolve(resources, "bundle-probe-runner.mjs");

/** @param {string[]} command */
const spawnText = (command) => {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  assert.equal(
    result.exitCode,
    0,
    `${command.join(" ")} failed:\n${result.stdout.toString()}${result.stderr.toString()}`,
  );
  return `${result.stdout.toString()}${result.stderr.toString()}`.trim();
};
const bunLibraries = spawnText(["/usr/bin/otool", "-L", bundledBun]);
const addonLibraries = spawnText(["/usr/bin/otool", "-L", bundledAddon]);
/** @param {string} binary
 * @param {string} otoolOutput */
const classifyDependencies = async (binary, otoolOutput) => {
  const paths = otoolOutput
    .split("\n")
    .slice(1)
    .map(/** @param {string} line */ (line) => line.trim().split(" (")[0])
    .filter(Boolean);
  const classified = [];
  for (const path of paths) {
    if (path.startsWith("/System/Library/") || path.startsWith("/usr/lib/")) {
      classified.push({ path, classification: "system" });
      continue;
    }
    let resolvedPath;
    if (path.startsWith("@loader_path/"))
      resolvedPath = resolve(dirname(binary), path.slice("@loader_path/".length));
    else if (path.startsWith("@executable_path/"))
      resolvedPath = resolve(macos, path.slice("@executable_path/".length));
    else assert.fail(`Unapproved dynamic dependency in ${binary}: ${String(path)}`);
    const metadata = await lstat(resolvedPath);
    assert.ok(metadata.isFile(), `Bundle-relative dependency is not a file: ${resolvedPath}`);
    assert.ok(
      resolvedPath.startsWith(`${bundlePath}/`),
      `Bundle-relative dependency escaped the bundle: ${resolvedPath}`,
    );
    classified.push({ path, classification: "bundle-resolved", resolvedPath });
  }
  return classified;
};
const bunDependencies = await classifyDependencies(bundledBun, bunLibraries);
const addonDependencies = await classifyDependencies(bundledAddon, addonLibraries);
const launcherSource = await readFile(launcher, "utf8");
const runnerSourceText = await readFile(bundledRunner, "utf8");
const sourceReferenceInspection = {
  launcherContainsRepositoryPath: launcherSource.includes(repository),
  runnerContainsRepositoryPath: runnerSourceText.includes(repository),
  launcherContainsHomebrewPrefix: launcherSource.includes("/opt/homebrew"),
  runnerContainsHomebrewPrefix: runnerSourceText.includes("/opt/homebrew"),
};
assert.deepEqual(sourceReferenceInspection, {
  launcherContainsRepositoryPath: false,
  runnerContainsRepositoryPath: false,
  launcherContainsHomebrewPrefix: false,
  runnerContainsHomebrewPrefix: false,
});

const child = Bun.spawn([launcher, "--out", runnerEvidence], {
  cwd: bundlePath,
  env: {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: "/private/tmp",
  },
  stdout: "pipe",
  stderr: "pipe",
});
const stdoutPromise = new Response(child.stdout).text();
const stderrPromise = new Response(child.stderr).text();
const watchdogMilliseconds = 8_000;
const outcome = await Promise.race([
  child.exited.then((exitCode) => ({ kind: "exit", exitCode })),
  Bun.sleep(watchdogMilliseconds).then(() => ({ kind: "timeout" })),
]);
if (outcome.kind === "timeout") {
  child.kill("SIGKILL");
  await child.exited;
}
const stdout = await stdoutPromise;
const stderr = await stderrPromise;
assert.ok("exitCode" in outcome, "Bundled native launcher exceeded its watchdog");
assert.equal(outcome.exitCode, 0, `Bundled native launcher failed:\n${stderr}${stdout}`);
const runner = z
  .looseObject({
    executable: z.string(),
    addonPath: z.string(),
    afterDispose: z.looseObject({ disposed: z.boolean() }),
    capabilities: z.looseObject({
      firstResponderAccepted: z.boolean(),
      accessibilityChildPublished: z.boolean(),
    }),
  })
  .parse(JSON.parse(await readFile(runnerEvidence, "utf8")));
assert.equal(runner.executable, bundledBun);
assert.equal(runner.addonPath, bundledAddon);
assert.equal(runner.afterDispose.disposed, true);
assert.equal(runner.capabilities.firstResponderAccepted, true);
assert.equal(runner.capabilities.accessibilityChildPublished, true);

/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const evidence = {
  schema: 1,
  classification: "unsigned-local-feasibility-bundle",
  launchMode: "direct-bundle-relative-executable",
  bundlePath,
  launcher,
  sourceRuntime: bunSource,
  runtimeSha256: sha256(await readFile(bundledBun)),
  sourceRuntimeSha256: sha256(await readFile(bunSource)),
  addonSha256: sha256(await readFile(bundledAddon)),
  sourceAddonSha256: sha256(await readFile(addonPath)),
  dependencies: { bun: bunDependencies, addon: addonDependencies },
  launchEnvironment: {
    cwd: bundlePath,
    path: "/usr/bin:/bin:/usr/sbin:/sbin",
    sourceReferenceInspection,
  },
  watchdog: { timeoutMilliseconds: watchdogMilliseconds, fired: false },
  runner,
  limitations: [
    "Local unsigned feasibility bundle only; codesigning, notarization, updater, and clean-machine release validation remain open.",
    "The recorded launch directly executed the bundle-relative launcher; LaunchServices and Finder launch remain untested.",
    "Structural NSTextInputClient and accessibility publication are not real IME or VoiceOver interaction proof.",
  ],
};
assert.equal(evidence.runtimeSha256, evidence.sourceRuntimeSha256);
assert.equal(evidence.addonSha256, evidence.sourceAddonSha256);
await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
