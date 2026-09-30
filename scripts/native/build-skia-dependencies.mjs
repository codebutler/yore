// Build-time tooling only. Runtime consumes local artifacts and never fetches.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repository, run, sha256, verifyBytes, verifySources } from "./vendor-skia-sources.mjs";

const sourceRoot = join(repository, "vendor/skia");
const manifestPath = join(sourceRoot, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const capture = { stdio: ["ignore", "pipe", "pipe"] };
const git = (cwd, ...args) =>
  run("git", args, { cwd, ...capture, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } });

export function verifyNativeSource(skia) {
  if (git(skia, "rev-parse", "HEAD") !== manifest.commit)
    throw new Error("Skia source commit mismatch");
  const modified = git(skia, "diff", "HEAD", "--name-only").split("\n").filter(Boolean).sort();
  if (JSON.stringify(modified) !== JSON.stringify(Object.keys(manifest.patch.outputs).sort()))
    throw new Error("Unexpected Skia source changes");
  for (const [path, hash] of Object.entries(manifest.patch.outputs))
    verifyBytes(readFileSync(join(skia, path)), hash, path);
  for (const [path, pin] of Object.entries(manifest.dependencies)) {
    const commit = pin.slice(pin.lastIndexOf("@") + 1);
    const directory = join(skia, path);
    if (git(directory, "rev-parse", "HEAD") !== commit)
      throw new Error(`Dependency commit mismatch: ${path}`);
    if (path.endsWith("/unicodetools")) {
      for (const file of manifest.unicodeFiles)
        verifyBytes(readFileSync(join(directory, file.path)), file.sha256, file.path);
    } else if (git(directory, "status", "--porcelain", "--untracked-files=no"))
      throw new Error(`Modified dependency: ${path}`);
  }
  verifyBytes(readFileSync(join(skia, "bin/gn")), manifest.gn.sha256, "GN executable");
}

function prepare(cache, fetchAllowed) {
  const skia = join(cache, "skia");
  const patch = join(repository, manifest.patch.path);
  verifyBytes(readFileSync(patch), manifest.patch.sha256, "CSS line-height patch");
  const browser = JSON.parse(
    readFileSync(join(repository, "vendor/canvaskit/manifest.json"), "utf8"),
  );
  if (browser.sourceCommit !== manifest.commit || browser.patchSha256 !== manifest.patch.sha256)
    throw new Error("Browser/native Skia source or CSS patch mismatch");
  if (!existsSync(join(skia, ".git"))) {
    if (!fetchAllowed) throw new Error("Offline cache lacks Skia sources; use --fetch explicitly");
    mkdirSync(skia, { recursive: true });
    run("git", ["init", skia]);
    run("git", ["fetch", "--depth=1", manifest.repository, manifest.commit], { cwd: skia });
    run("git", ["checkout", "--detach", "FETCH_HEAD"], { cwd: skia });
  }
  if (git(skia, "rev-parse", "HEAD") !== manifest.commit)
    throw new Error("Refusing to replace a different Skia checkout");
  if (!git(skia, "diff", "HEAD", "--name-only")) {
    run("git", ["apply", "--check", patch], { cwd: skia });
    run("git", ["apply", patch], { cwd: skia });
  }
  const missing = Object.keys(manifest.dependencies).filter(
    (path) => !existsSync(join(skia, path, ".git")),
  );
  if (missing.length || !existsSync(join(skia, "bin/gn"))) {
    if (!fetchAllowed) throw new Error(`Offline cache lacks dependencies: ${missing.join(", ")}`);
    const deps = Object.fromEntries(
      Object.entries(manifest.dependencies).filter(([path]) => !path.endsWith("/unicodetools")),
    );
    const depsPath = join(skia, ".native-metal.DEPS");
    // Upstream expects a Python dictionary; JSON string syntax is valid here.
    writeFileSync(depsPath, `deps = ${JSON.stringify(deps)}\n`);
    run("python3", ["tools/git-sync-deps"], {
      cwd: skia,
      env: { ...process.env, GIT_SYNC_DEPS_PATH: depsPath, GIT_SYNC_DEPS_SKIP_EMSDK: "1" },
    });
    const unicodePath = "third_party/externals/unicodetools";
    const unicode = join(skia, unicodePath);
    if (!existsSync(join(unicode, ".git"))) {
      mkdirSync(unicode, { recursive: true });
      run("git", ["init", unicode]);
      // Official mirror, same commit; sparse checkout avoids the multi-GB history/data set.
      run("git", ["remote", "add", "origin", "https://github.com/unicode-org/unicodetools.git"], {
        cwd: unicode,
      });
      run("git", ["config", "remote.origin.promisor", "true"], { cwd: unicode });
      run("git", ["config", "remote.origin.partialclonefilter", "blob:none"], { cwd: unicode });
      run("git", ["sparse-checkout", "init", "--no-cone"], { cwd: unicode });
      run(
        "git",
        [
          "sparse-checkout",
          "set",
          "--no-cone",
          ...manifest.unicodeFiles.map((file) => `/${file.path}`),
        ],
        { cwd: unicode },
      );
      const commit = manifest.dependencies[unicodePath].split("@").at(-1);
      run("git", ["fetch", "--depth=1", "--filter=blob:none", "origin", commit], { cwd: unicode });
      run("git", ["checkout", "--detach", "FETCH_HEAD"], { cwd: unicode });
    }
  }
  verifyNativeSource(skia);
  return skia;
}

function buildBindings(cache, skia) {
  const nodeRoot = join(repository, "vendor/node-api-jsi");
  const rnRoot = join(repository, "vendor/react-native-skia");
  for (const root of [nodeRoot, rnRoot])
    verifySources(root, JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")));
  const node = join(nodeRoot, "upstream");
  const cpp = join(rnRoot, "upstream/packages/skia/cpp");
  const react = join(nodeRoot, "support/react-native/packages/react-native/ReactCommon");
  const output = join(cache, "bindings");
  mkdirSync(output, { recursive: true });
  const includes = [
    skia,
    join(skia, "include/core"),
    join(skia, "include/effects"),
    join(skia, "include/pathops"),
    join(skia, "include/utils"),
    join(skia, "include/gpu"),
    cpp,
    node,
    join(node, "jsi"),
    join(node, "node-api"),
    react,
    join(react, "callinvoker"),
  ];
  const flags = [
    "-std=c++20",
    "-O2",
    "-DNDEBUG",
    "-Wno-invalid-offsetof",
    "-fPIC",
    "-fexceptions",
    "-frtti",
    "-DSK_GANESH",
    "-DSK_METAL",
    ...includes.flatMap((path) => ["-I", path]),
  ];
  const groups = {
    "node-api-jsi": [
      "src/NodeApiJsiRuntime.cpp",
      "src/ApiLoaders/NodeApi.cpp",
      "src/ApiLoaders/JSRuntimeApi.cpp",
      "jsi/jsi/jsi.cpp",
    ].map((path) => join(node, path)),
    "react-native-skia": [
      "jsi/JSICache.cpp",
      "jsi/JsiPromises.cpp",
      "jsi/Promise.cpp",
      "api/JsiSkDispatcher.cpp",
      "api/third_party/CSSColorParser.cpp",
      "api/third_party/base64.cpp",
      "api/third_party/SkottieUtils.cpp",
    ].map((path) => join(cpp, path)),
  };
  for (const [name, sources] of Object.entries(groups)) {
    const objects = sources.map((source, index) => {
      const object = join(output, `${name}-${index}.o`);
      run("clang++", [...flags, "-c", source, "-o", object]);
      return object;
    });
    run("libtool", ["-static", "-o", join(output, `lib${name}.a`), ...objects]);
  }
  return {
    flags,
    sources: Object.values(groups)
      .flat()
      .map((path) => ({
        path: path.slice(repository.length + 1),
        sha256: sha256(readFileSync(path)),
      })),
  };
}

export function verifyArtifacts(cache, evidence, { bindingsProof = false } = {}) {
  const proof = evidence.schema === 1 || evidence.kind === "native-skia-bindings-proof";
  if (
    evidence.schema !== 1 &&
    (evidence.schema !== 2 ||
      !["native-skia", "native-skia-bindings-proof"].includes(evidence.kind))
  )
    throw new Error("Unsupported native build manifest");
  if (bindingsProof && !proof) throw new Error("Missing explicit bindings proof");
  if (
    evidence.sourceCommit !== manifest.commit ||
    evidence.patchSha256 !== manifest.patch.sha256 ||
    evidence.argsSha256 !== manifest.argsSha256
  )
    throw new Error("Native source, patch or build arguments changed");
  for (const file of evidence.artifacts)
    verifyBytes(readFileSync(join(cache, file.path)), file.sha256, file.path);
  if (!evidence.artifacts.some((file) => file.path.endsWith("/libskia.a")))
    throw new Error("Missing compiled Skia artifact");
  if (evidence.sourceManifestSha256 !== sha256(readFileSync(manifestPath)))
    throw new Error("Native build manifest changed; rebuild required");
  if (proof) {
    if (
      !evidence.bindings ||
      !evidence.linkCheck ||
      JSON.stringify(Object.keys(evidence.bindingManifests ?? {}).sort()) !==
        JSON.stringify(["node-api-jsi", "react-native-skia"])
    )
      throw new Error("Incomplete bindings proof provenance");
    for (const [name, hash] of Object.entries(evidence.bindingManifests)) {
      const root = join(repository, "vendor", name);
      const bytes = verifyBytes(
        readFileSync(join(root, "manifest.json")),
        hash,
        `${name} manifest`,
      );
      verifySources(root, JSON.parse(bytes));
    }
    verifyBytes(
      readFileSync(join(cache, "bindings/link-check")),
      evidence.linkCheck.sha256,
      "linked API check",
    );
  }
  return evidence.artifacts.length;
}

function main() {
  const args = process.argv.slice(2);
  const index = args.indexOf("--cache");
  if (index === -1 || !args[index + 1])
    throw new Error(
      "Usage: bun scripts/native/build-skia-dependencies.mjs --cache <external directory> [--build] [--fetch] [--bindings-proof]",
    );
  const cache = resolve(args[index + 1]);
  if (cache === repository || cache.startsWith(`${repository}/`))
    throw new Error("Native build cache must be outside the source checkout");
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("This pinned native configuration currently supports macOS arm64 only");
  const argsBytes = verifyBytes(
    readFileSync(join(sourceRoot, "native.gn")),
    manifest.argsSha256,
    "GN arguments",
  );
  const bindingsProof = args.includes("--bindings-proof");
  const evidencePath = join(
    cache,
    bindingsProof ? "verified-bindings-manifest.json" : "verified-manifest.json",
  );
  if (!args.includes("--build")) {
    if (args.includes("--fetch"))
      throw new Error("--fetch requires --build; verification never downloads");
    verifyNativeSource(join(cache, "skia"));
    console.log(
      `Verified ${verifyArtifacts(cache, JSON.parse(readFileSync(evidencePath, "utf8")), { bindingsProof })} native artifacts`,
    );
    return;
  }
  const skia = prepare(cache, args.includes("--fetch"));
  const output = join(skia, "out/NativeMetal");
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "args.gn"), argsBytes);
  run(join(skia, "bin/gn"), ["gen", "out/NativeMetal"], { cwd: skia });
  run("ninja", ["-C", output, "-j6", ...manifest.targets]);
  const bindings = bindingsProof ? buildBindings(cache, skia) : undefined;
  const artifacts = ["skia/out/NativeMetal", ...(bindingsProof ? ["bindings"] : [])].flatMap(
    (directory) =>
      readdirSync(join(cache, directory))
        .filter((name) => name.endsWith(".a"))
        .sort()
        .map((name) => {
          const path = `${directory}/${name}`;
          const bytes = readFileSync(join(cache, path));
          return { path, bytes: bytes.length, sha256: sha256(bytes) };
        }),
  );
  // Force every actual JsiSkApi factory to instantiate and resolve against this
  // exact native library. This executable does not construct a host or draw.
  const checkSource = join(cache, "bindings/link-check.cpp");
  const checkBinary = join(cache, "bindings/link-check");
  if (bindingsProof) {
    writeFileSync(
      checkSource,
      '#include <cstdarg>\n#include "api/JsiSkApi.h"\nfacebook::jsi::Value instantiateActualApi(facebook::jsi::Runtime& runtime, std::shared_ptr<RNSkia::RNSkPlatformContext> context) { return RNSkia::JsiSkApi::create(runtime, std::make_shared<RNSkia::JsiSkApi>(context)); }\nint main() { return 0; }\n',
    );
    run("clang++", [
      ...bindings.flags,
      checkSource,
      ...artifacts.map((file) => join(cache, file.path)),
      ...[
        "ApplicationServices",
        "AppKit",
        "Metal",
        "MetalKit",
        "Foundation",
        "QuartzCore",
        "CoreText",
        "CoreGraphics",
        "ImageIO",
      ].flatMap((name) => ["-framework", name]),
      "-ldl",
      "-o",
      checkBinary,
    ]);
    run(checkBinary, []);
  }
  const evidence = {
    schema: 2,
    kind: bindingsProof ? "native-skia-bindings-proof" : "native-skia",
    sourceManifestSha256: sha256(readFileSync(manifestPath)),
    sourceCommit: manifest.commit,
    patchSha256: manifest.patch.sha256,
    argsSha256: manifest.argsSha256,
    compiler: run("clang++", ["--version"], capture),
    sdk: run("xcrun", ["--show-sdk-version"], capture),
    ninja: run("ninja", ["--version"], capture),
    gn: run(join(skia, "bin/gn"), ["--version"], capture),
    bindings,
    artifacts,
    linkCheck: bindingsProof
      ? {
          sha256: sha256(readFileSync(checkBinary)),
          sourceSha256: sha256(readFileSync(checkSource)),
          exitCode: 0,
        }
      : undefined,
    bindingManifests: bindingsProof
      ? Object.fromEntries(
          ["node-api-jsi", "react-native-skia"].map((name) => [
            name,
            sha256(readFileSync(join(repository, "vendor", name, "manifest.json"))),
          ]),
        )
      : undefined,
  };
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    `Built and verified ${verifyArtifacts(cache, evidence)} native artifacts: ${evidencePath}`,
  );
}

if (import.meta.main) main();
