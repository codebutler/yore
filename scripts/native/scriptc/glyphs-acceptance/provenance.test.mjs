import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileRecord, verifyBuildManifest } from "./provenance.mjs";

/** @type {string[]} */
const temporary = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "glyphs-provenance-test-")));
  temporary.push(root);
  const assetsRoot = join(root, "assets");
  mkdirSync(assetsRoot);
  const files = [
    "entry.ts",
    "project.json",
    "ffi.json",
    "native.a",
    "launcher.js",
    "compiler.js",
    "helper",
    "runtime.a",
    "binary",
  ];
  for (const file of files) writeFileSync(join(root, file), `test fixture ${file}\n`);
  writeFileSync(
    join(root, "ffi.json"),
    JSON.stringify({ ffi_format: 7, libraries: ["./native.a"] }),
  );
  writeFileSync(join(assetsRoot, "icon.svg"), "<svg/>\n");
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "add", "entry.ts"]);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  ]);
  const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  /** @param {string} file @param {string} [kind] */
  const record = (file, kind) => ({
    path: file,
    sha256: fileRecord(join(root, file)).sha256,
    ...(kind ? { kind } : {}),
  });
  const icon = { path: "icon.svg", sha256: fileRecord(join(assetsRoot, "icon.svg")).sha256 };
  const assets = { sha256: icon.sha256, files: [icon] };
  const manifest = {
    schema: 1,
    source: { root, commit, files: [record("entry.ts")] },
    assets: { root: assetsRoot, files: [icon] },
    binary: fileRecord(join(root, "binary")),
    compiler: {
      sourceRoot: root,
      sourceCommit: commit,
      artifacts: [
        record("launcher.js", "launcher"),
        record("compiler.js", "compiler"),
        record("helper", "llvm-helper"),
        record("runtime.a", "runtime"),
      ],
    },
    inputs: {
      entry: "entry.ts",
      configuration: [record("project.json")],
      ffi: [record("ffi.json")],
      nativeArchives: [record("native.a")],
    },
    command: {
      executable: "/usr/bin/node",
      argv: [
        join(root, "launcher.js"),
        "build",
        join(root, "entry.ts"),
        "--project",
        join(root, "project.json"),
        "--ffi",
        join(root, "ffi.json"),
      ],
      cwd: root,
    },
  };
  return {
    root,
    manifest,
    options: { sourceRoot: root, assetRoot: assetsRoot, binary: manifest.binary.path, assets },
  };
}

test("a matching build record identifies explicit roots, compiler route and required inputs", () => {
  const { manifest, options } = fixture();
  expect(verifyBuildManifest(manifest, options).origin).toBe("build-manifest-inputs-match");
  manifest.command.argv = ["build"];
  expect(() => verifyBuildManifest(manifest, options)).toThrow(
    "does not name a recorded compiler artifact",
  );
});

for (const [name, path, message] of [
  ["source", "entry.ts", "source hash mismatch"],
  ["binary", "binary", "Binary hash mismatch"],
  ["asset", "assets/icon.svg", "asset hash mismatch"],
  ["compiler", "compiler.js", "compiler hash mismatch"],
]) {
  test(`a changed ${String(name)} invalidates the build record`, () => {
    const { root, manifest, options } = fixture();
    writeFileSync(join(root, path), "changed after build\n");
    expect(() => verifyBuildManifest(manifest, options)).toThrow(message);
  });
}

test("empty/incomplete inventories and the wrong worktree are rejected", () => {
  const { root, manifest, options } = fixture();
  manifest.source.files = [];
  expect(() => verifyBuildManifest(manifest, options)).toThrow("Empty source inventory");
  manifest.source.files = [{ path: "entry.ts", sha256: fileRecord(join(root, "entry.ts")).sha256 }];
  manifest.compiler.artifacts = manifest.compiler.artifacts.filter(
    (file) => file.kind !== "llvm-helper",
  );
  expect(() => verifyBuildManifest(manifest, options)).toThrow("missing llvm-helper");
  expect(() =>
    verifyBuildManifest(manifest, { ...options, sourceRoot: join(root, "assets") }),
  ).toThrow("Source root mismatch");
});

test("implicit entry-selected tsconfig is verified without inventing a compiler flag", () => {
  const { root, manifest, options } = fixture();
  const config = join(root, "tsconfig.json");
  const base = join(root, "base.json");
  writeFileSync(base, JSON.stringify({ compilerOptions: { strict: true } }));
  writeFileSync(config, JSON.stringify({ extends: "./base.json" }));
  manifest.inputs.configuration = [
    { ...fileRecord(config), implicit: true },
    { ...fileRecord(base), implicit: true },
  ];
  manifest.command.argv = manifest.command.argv.filter(
    (arg) => arg !== "--project" && arg !== join(root, "project.json"),
  );
  expect(verifyBuildManifest(manifest, options).inputs.implicitConfiguration).toBe(config);
  manifest.inputs.configuration = [{ ...fileRecord(config), implicit: true }];
  expect(() => verifyBuildManifest(manifest, options)).toThrow("Consumed tsconfig missing");
  manifest.inputs.configuration = [{ ...fileRecord(join(root, "project.json")), implicit: true }];
  expect(() => verifyBuildManifest(manifest, options)).toThrow(
    "entry-selected tsconfig is missing",
  );
});
