import assert from "node:assert/strict";
import { CORE_FONT_FACES } from "../../sdk/platform/font-assets.ts";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

const SHA256 = /^[0-9a-f]{64}$/;
const PACKAGE_CLASSIFICATION = "unsigned-local-helper-phase2-sdl-bundle";
const LAUNCH_MODE = "direct-bundle-main-executable";
const DESKTOP_ENTRY = "helper-phase2-desktop-child.mjs";
const REQUIRED_FONT_NAMES = Object.values(CORE_FONT_FACES).map(({ path }) => {
  assert.match(path, /^fonts\/[^/]+$/, "Core font must be a bundled font asset");
  return path.slice("fonts/".length);
});

function record(value, name) {
  assert.ok(
    value && typeof value === "object" && !Array.isArray(value),
    `${name} must be a record`,
  );
  return value;
}

function sha256(value, name) {
  assert.equal(typeof value, "string", `${name} must be a string`);
  assert.match(value, SHA256, `${name} must be a lowercase SHA-256`);
  return value;
}

function safeOutputPath(value, seen) {
  assert.equal(typeof value, "string", "Catalog output path must be a string");
  assert.ok(value.length > 0 && !isAbsolute(value), "Catalog output path must be relative");
  const normalized = resolve("/runtime", value);
  const fromRoot = relative("/runtime", normalized);
  assert.ok(
    fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot),
    `Catalog output path escaped its runtime root: ${value}`,
  );
  assert.equal(fromRoot, value, `Catalog output path is not normalized: ${value}`);
  assert.ok(!seen.has(value), `Duplicate catalog output path: ${value}`);
  seen.add(value);
  return value;
}

export function validateNativeDesktopPackageRecord(value, bundleOverride) {
  const packaged = record(value, "Native desktop package record");
  assert.equal(packaged.schema, 1, "Unsupported native desktop package schema");
  assert.equal(packaged.classification, PACKAGE_CLASSIFICATION);
  assert.equal(packaged.launchMode, LAUNCH_MODE);
  assert.equal(typeof packaged.bundle, "string", "Package bundle must be a string");
  assert.ok(isAbsolute(packaged.bundle), "Package bundle must be absolute");
  assert.ok(basename(packaged.bundle).endsWith(".app"), "Package bundle must have an .app leaf");
  if (bundleOverride !== undefined)
    assert.equal(
      resolve(bundleOverride),
      packaged.bundle,
      "Explicit bundle does not match the selected package record",
    );

  const hashes = record(packaged.hashes, "Package hashes");
  for (const name of [
    "bun",
    "helper",
    "addon",
    "sdl",
    "child",
    "calcChild",
    "desktopChild",
    "canvasKitWasm",
  ])
    sha256(hashes[name], `Package ${name} hash`);
  const fonts = record(hashes.fonts, "Package font hashes");
  assert.deepEqual(
    Object.keys(fonts).sort(),
    REQUIRED_FONT_NAMES.toSorted(),
    "Package font hash inventory is incomplete",
  );
  for (const name of REQUIRED_FONT_NAMES) sha256(fonts[name], `Package font ${name} hash`);

  const catalogBuild = record(packaged.catalogBuild, "Catalog build");
  assert.equal(
    catalogBuild.entry,
    "Contents/Resources/runtime/helper-phase2-desktop-child.mjs",
    "Catalog package record has the wrong entry",
  );
  assert.ok(Array.isArray(catalogBuild.outputs), "Catalog outputs must be an array");
  assert.ok(catalogBuild.outputs.length > 0, "Catalog outputs must not be empty");
  const seen = new Set();
  const outputs = catalogBuild.outputs.map((entry, index) => {
    const output = record(entry, `Catalog output ${index}`);
    const path = safeOutputPath(output.path, seen);
    return Object.freeze({ path, sha256: sha256(output.sha256, `Catalog output ${path} hash`) });
  });
  assert.ok(
    outputs.some(({ path }) => path === DESKTOP_ENTRY),
    "Catalog entry is absent",
  );
  assert.ok(
    outputs.some(({ path }) => path.startsWith("chunks/")),
    "Catalog chunks are absent",
  );
  return Object.freeze({ packaged, bundle: packaged.bundle, outputs: Object.freeze(outputs) });
}

async function assertRegularFile(path, fileLstat) {
  const facts = await fileLstat(path);
  assert.equal(facts.isFile(), true, `Packaged artifact is not a regular file: ${path}`);
  assert.equal(facts.isSymbolicLink(), false, `Packaged artifact must not be a symlink: ${path}`);
}

export async function selectVerifiedNativeDesktopPackage({
  packageEvidencePath,
  bundleOverride,
  fileRead = readFile,
  fileLstat = lstat,
  fileReaddir = readdir,
}) {
  assert.ok(isAbsolute(packageEvidencePath), "Package evidence path must be absolute");
  const packageBytes = await fileRead(packageEvidencePath);
  const validated = validateNativeDesktopPackageRecord(
    JSON.parse(packageBytes.toString("utf8")),
    bundleOverride,
  );
  const runtime = resolve(validated.bundle, "Contents/Resources/runtime");
  const paths = Object.freeze({
    bun: resolve(runtime, "bun"),
    helper: resolve(validated.bundle, "Contents/MacOS/YoreSDLHost"),
    addon: resolve(validated.bundle, "Contents/Resources/native/macos-helper-transport.node"),
    sdl: resolve(validated.bundle, "Contents/Frameworks/libSDL3.0.dylib"),
    child: resolve(runtime, "helper-phase2-pattern-child.mjs"),
    calcChild: resolve(runtime, "helper-phase2-calc-child.mjs"),
    desktopChild: resolve(runtime, DESKTOP_ENTRY),
    canvasKitWasm: resolve(validated.bundle, "Contents/Resources/canvaskit/canvaskit.wasm"),
  });
  const actual = {};
  for (const [name, path] of Object.entries(paths)) {
    await assertRegularFile(path, fileLstat);
    actual[name] = createHash("sha256")
      .update(await fileRead(path))
      .digest("hex");
    assert.equal(actual[name], validated.packaged.hashes[name], `Packaged ${name} hash mismatch`);
  }
  for (const name of REQUIRED_FONT_NAMES) {
    const path = resolve(validated.bundle, "Contents/Resources/assets/fonts", name);
    await assertRegularFile(path, fileLstat);
    assert.equal(
      createHash("sha256")
        .update(await fileRead(path))
        .digest("hex"),
      validated.packaged.hashes.fonts[name],
      `Packaged font hash mismatch: ${name}`,
    );
  }
  for (const output of validated.outputs) {
    const path = resolve(runtime, output.path);
    await assertRegularFile(path, fileLstat);
    assert.equal(
      createHash("sha256")
        .update(await fileRead(path))
        .digest("hex"),
      output.sha256,
      `Packaged catalog output hash mismatch: ${output.path}`,
    );
  }
  const expectedChunks = validated.outputs
    .filter(({ path }) => path.startsWith("chunks/"))
    .map(({ path }) => path.slice("chunks/".length))
    .sort();
  const actualChunks = (await fileReaddir(resolve(runtime, "chunks"))).sort();
  assert.deepEqual(actualChunks, expectedChunks, "Packaged catalog chunk manifest is not exact");
  return Object.freeze({
    ...validated,
    packageEvidencePath,
    packageRecordSha256: createHash("sha256").update(packageBytes).digest("hex"),
    paths,
    actual: Object.freeze(actual),
    selection: bundleOverride === undefined ? "package-record" : "explicit-matching-record",
  });
}
