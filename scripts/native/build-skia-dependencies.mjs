// Build-time tooling only. Runtime consumes local artifacts and never fetches.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
/** @typedef {string | NodeJS.ArrayBufferView} HashInput */
/** @import {SpawnSyncOptions, SpawnSyncReturns} from "node:child_process" */
export const skiaPinSchema = z.looseObject({
  repository: z.string(),
  commit: z.string(),
  patches: z.array(z.object({ path: z.string(), sha256: z.string() })),
  outputs: z.record(z.string(), z.string()),
  dependencies: z.record(z.string(), z.string()),
  gn: z.looseObject({ sha256: z.string() }),
  argsSha256: z.string(),
  targets: z.array(z.string()),
});
export const skiaBuildRecordSchema = z.looseObject({
  schema: z.literal(2),
  kind: z.literal("native-skia"),
  sourceCommit: z.string(),
  patchSha256: z.string(),
  argsSha256: z.string(),
  sourceManifestSha256: z.string(),
  artifacts: z.array(z.looseObject({ path: z.string(), sha256: z.string() })),
});
const graphSchema = z.record(
  z.string(),
  z.looseObject({
    type: z.string().optional(),
    deps: z.array(z.string()).optional(),
    outputs: z.array(z.string()).optional(),
  }),
);
/** @typedef {z.infer<typeof graphSchema>[string]} GnTarget */

export const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** @param {HashInput} bytes */
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** @template {HashInput} T
 * @param {T} bytes
 * @param {string} expected
 * @param {string} label */
export function verifyBytes(bytes, expected, label) {
  if (sha256(bytes) !== expected) throw new Error(`SHA256 mismatch: ${label}`);
  return bytes;
}
/** @param {string} command
 * @param {readonly string[]} args
 * @param {SpawnSyncOptions} [options] */
function run(command, args, options = {}) {
  // Inherited stdout is null at runtime; preserve that boundary in Node's generic result type.
  /** @type {SpawnSyncReturns<string|Buffer|null>} */
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited ${String(result.status)}`);
  return result.stdout?.toString().trim();
}

const sourceRoot = join(repository, "vendor/skia");
const manifestPath = join(sourceRoot, "manifest.json");
const manifest = skiaPinSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
/** @type {SpawnSyncOptions} */
const capture = { stdio: ["ignore", "pipe", "pipe"] };
/** One hash naming the ordered patch set the native source carries. */
/** @param {{patches:readonly {sha256:string}[]}} [pin] */
export function patchSetSha256(pin = manifest) {
  return sha256(JSON.stringify(pin.patches.map((patch) => patch.sha256)));
}
/** @param {string} cwd
 * @param {string[]} args */
const git = (cwd, ...args) => {
  const output = run("git", args, {
    cwd,
    ...capture,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
  if (output === undefined) throw new Error("Git did not provide captured output");
  return output;
};

/** @param {string} skia
 * @param {boolean} [withGn] GN is the pinned program too; false where the
 *   system's own is used. */
export function verifyNativeSource(skia, withGn = true) {
  if (git(skia, "rev-parse", "HEAD") !== manifest.commit)
    throw new Error("Skia source commit mismatch");
  const modified = git(skia, "diff", "HEAD", "--name-only").split("\n").filter(Boolean).sort();
  if (JSON.stringify(modified) !== JSON.stringify(Object.keys(manifest.outputs).sort()))
    throw new Error("Unexpected Skia source changes");
  for (const [path, hash] of Object.entries(manifest.outputs))
    verifyBytes(readFileSync(join(skia, path)), hash, path);
  for (const [path, pin] of Object.entries(manifest.dependencies)) {
    const commit = pin.slice(pin.lastIndexOf("@") + 1);
    const directory = join(skia, path);
    if (git(directory, "rev-parse", "HEAD") !== commit)
      throw new Error(`Dependency commit mismatch: ${path}`);
    if (git(directory, "status", "--porcelain", "--untracked-files=no"))
      throw new Error(`Modified dependency: ${path}`);
  }
  if (withGn) verifyBytes(readFileSync(join(skia, "bin/gn")), manifest.gn.sha256, "GN executable");
}

/** @param {string} cache
 * @param {boolean} fetchAllowed
 * @param {boolean} [withGn] */
function prepare(cache, fetchAllowed, withGn = true) {
  const skia = join(cache, "skia");
  const patches = manifest.patches.map(({ path, sha256: hash }) => {
    const file = join(repository, path);
    verifyBytes(readFileSync(file), hash, path);
    return file;
  });
  const browser = z
    .object({ sourceCommit: z.string(), patches: z.record(z.string(), z.string()).optional() })
    .parse(JSON.parse(readFileSync(join(repository, "vendor/canvaskit/manifest.json"), "utf8")));
  // The browser build carries more patches (CanvasKit's heap, for one); every
  // Skia source patch native applies is one of them, byte for byte.
  if (
    browser.sourceCommit !== manifest.commit ||
    manifest.patches.some(
      ({ path, sha256: hash }) => browser.patches?.[path.split("/").pop() ?? ""] !== hash,
    )
  )
    throw new Error("Browser/native Skia source or patch mismatch");
  if (!existsSync(join(skia, ".git"))) {
    if (!fetchAllowed) throw new Error("Offline cache lacks Skia sources; use --fetch explicitly");
    mkdirSync(skia, { recursive: true });
    run("git", ["init", skia], { cwd: cache });
    run("git", ["fetch", "--depth=1", manifest.repository, manifest.commit], { cwd: skia });
    run("git", ["checkout", "--detach", "FETCH_HEAD"], { cwd: skia });
  }
  if (git(skia, "rev-parse", "HEAD") !== manifest.commit)
    throw new Error("Refusing to replace a different Skia checkout");
  if (!git(skia, "diff", "HEAD", "--name-only"))
    for (const patch of patches) {
      run("git", ["apply", "--check", patch], { cwd: skia });
      run("git", ["apply", patch], { cwd: skia });
    }
  const missing = Object.keys(manifest.dependencies).filter(
    (path) => !existsSync(join(skia, path, ".git")),
  );
  if (missing.length || (withGn && !existsSync(join(skia, "bin/gn")))) {
    if (!fetchAllowed) throw new Error(`Offline cache lacks dependencies: ${missing.join(", ")}`);
    const depsPath = join(skia, ".native-metal.DEPS");
    // Upstream expects a Python dictionary; JSON string syntax is valid here.
    writeFileSync(depsPath, `deps = ${JSON.stringify(manifest.dependencies)}\n`);
    run("python3", ["tools/git-sync-deps"], {
      cwd: skia,
      env: { ...process.env, GIT_SYNC_DEPS_PATH: depsPath, GIT_SYNC_DEPS_SKIP_EMSDK: "1" },
    });
  }
  verifyNativeSource(skia, withGn);
  return skia;
}

// Collect only the requested GN targets' transitive static-library outputs.
// A reused output directory may still contain archives from an older configuration.
/** @param {unknown} input
 * @param {readonly string[]} targets */
export function archivePathsFromGraph(input, targets) {
  /** @type {Record<string,GnTarget|undefined>} */
  const graph = graphSchema.parse(input);
  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const paths = new Set();
  /** @param {string} label */
  const visit = (label) => {
    if (visited.has(label)) return;
    const target = graph[label];
    if (!target) throw new Error(`Missing GN dependency: ${label}`);
    visited.add(label);
    for (const dependency of target.deps ?? []) visit(dependency);
    if (target.type !== "static_library") return;
    for (const output of target.outputs ?? []) {
      if (!/^\/\/out\/NativeMetal\/[^/]+\.a$/.test(output))
        throw new Error(`Unexpected GN archive output: ${output}`);
      paths.add(`skia/${output.slice(2)}`);
    }
  };
  for (const name of targets) {
    const matches = Object.keys(graph).filter(
      /** @param {string} label */ (label) => label.endsWith(`:${name}`),
    );
    const label = matches.at(0);
    if (matches.length !== 1 || label === undefined)
      throw new Error(`Missing or ambiguous GN target: ${name}`);
    visit(label);
  }
  return [...paths].sort();
}

/** @param {string} cache
 * @param {unknown} input */
export function verifyArtifacts(cache, input) {
  const rebuild = `rebuild it with: bun scripts/native/build-skia-dependencies.mjs --cache "${cache}" --build (compiles what changed: about 10 minutes for new build arguments, an hour for a new source)`;
  const header = z.record(z.string(), z.unknown()).parse(input);
  if (header.schema !== 2 || header.kind !== "native-skia")
    throw new Error("Unsupported native build manifest");
  const evidence = skiaBuildRecordSchema.parse(header);
  if (
    evidence.sourceCommit !== manifest.commit ||
    evidence.patchSha256 !== patchSetSha256() ||
    evidence.argsSha256 !== manifest.argsSha256
  )
    throw new Error(`Native source, patch or build arguments changed; ${rebuild}`);
  if (evidence.sourceManifestSha256 !== sha256(readFileSync(manifestPath)))
    throw new Error(`Native build manifest changed; ${rebuild}`);
  for (const file of evidence.artifacts) {
    if (!/^skia\/out\/NativeMetal\/[^/]+\.a$/.test(file.path))
      throw new Error(`Unexpected native artifact path: ${file.path}`);
    verifyBytes(readFileSync(join(cache, file.path)), file.sha256, file.path);
  }
  if (!evidence.artifacts.some((file) => file.path === "skia/out/NativeMetal/libskia.a"))
    throw new Error("Missing compiled Skia artifact");
  return evidence.artifacts.length;
}

function main() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cache" && args[i + 1]) {
      i++;
      continue;
    }
    if (args[i] !== "--build" && args[i] !== "--fetch" && args[i] !== "--sources")
      throw new Error(`Unknown or incomplete option: ${String(args[i])}`);
  }
  const index = args.indexOf("--cache");
  if (index === -1 || !args[index + 1])
    throw new Error(
      "Usage: bun scripts/native/build-skia-dependencies.mjs --cache <external directory> [--build] [--fetch] [--sources]",
    );
  const cache = resolve(args[index + 1]);
  if (cache === repository || cache.startsWith(`${repository}/`))
    throw new Error("Native build cache must be outside the source checkout");
  // Only the pinned, patched sources: another platform's script builds them
  // (linux/build-skia.sh).
  if (args.includes("--sources")) {
    prepare(cache, args.includes("--fetch"), false);
    return;
  }
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("This pinned native configuration currently supports macOS arm64 only");
  const argsBytes = verifyBytes(
    readFileSync(join(sourceRoot, "native.gn")),
    manifest.argsSha256,
    "GN arguments",
  );
  const evidencePath = join(cache, "verified-manifest.json");
  if (!args.includes("--build")) {
    if (args.includes("--fetch"))
      throw new Error("--fetch requires --build; verification never downloads");
    verifyNativeSource(join(cache, "skia"));
    console.log(
      `Verified ${String(verifyArtifacts(cache, JSON.parse(readFileSync(evidencePath, "utf8"))))} native artifacts`,
    );
    return;
  }
  const skia = prepare(cache, args.includes("--fetch"));
  const output = join(skia, "out/NativeMetal");
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "args.gn"), argsBytes);
  run(join(skia, "bin/gn"), ["gen", "out/NativeMetal"], { cwd: skia });
  run("ninja", ["-C", output, "-j6", ...manifest.targets]);
  const graphOutput = run(join(skia, "bin/gn"), ["desc", "out/NativeMetal", "*", "--format=json"], {
    cwd: skia,
    ...capture,
  });
  if (graphOutput === undefined) throw new Error("GN did not provide a captured build graph");
  /** @type {unknown} */
  const graph = JSON.parse(graphOutput);
  const artifacts = archivePathsFromGraph(graph, manifest.targets).map((path) => {
    const bytes = readFileSync(join(cache, path));
    return { path, bytes: bytes.length, sha256: sha256(bytes) };
  });

  const evidence = {
    schema: 2,
    kind: "native-skia",
    sourceManifestSha256: sha256(readFileSync(manifestPath)),
    sourceCommit: manifest.commit,
    patchSha256: patchSetSha256(),
    argsSha256: manifest.argsSha256,
    compiler: run("clang++", ["--version"], capture),
    sdk: run("xcrun", ["--show-sdk-version"], capture),
    ninja: run("ninja", ["--version"], capture),
    gn: run(join(skia, "bin/gn"), ["--version"], capture),
    artifacts,
  };
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    `Built and verified ${String(verifyArtifacts(cache, evidence))} native artifacts: ${evidencePath}`,
  );
}

if (import.meta.main) main();
