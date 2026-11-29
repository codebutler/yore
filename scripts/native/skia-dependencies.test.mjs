import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  skiaPinSchema,
  repository,
  sha256,
  patchSetSha256,
  verifyBytes,
  verifyArtifacts,
  archivePathsFromGraph,
} from "./build-skia-dependencies.mjs";

/** @type {string[]} */
const temporary = [];
const temp = () => {
  const path = mkdtempSync(join(tmpdir(), "yore-skia-test-"));
  temporary.push(path);
  return path;
};
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const cache = temp();
  const pinPath = join(repository, "vendor/skia/manifest.json");
  const pin = skiaPinSchema.parse(JSON.parse(readFileSync(pinPath, "utf8")));
  const path = "skia/out/NativeMetal/libskia.a";
  mkdirSync(join(cache, "skia/out/NativeMetal"), { recursive: true });
  const bytes = Buffer.from("integrity fixture, not a compiled library");
  writeFileSync(join(cache, path), bytes);
  return {
    cache,
    path,
    evidence: {
      schema: 2,
      kind: "native-skia",
      sourceManifestSha256: sha256(readFileSync(pinPath)),
      sourceCommit: pin.commit,
      patchSha256: patchSetSha256(pin),
      argsSha256: pin.argsSha256,
      artifacts: [{ path, bytes: bytes.length, sha256: sha256(bytes) }],
    },
  };
}

describe("pinned native Skia dependencies", () => {
  test("artifact collection follows the requested closure and excludes stale libraries", () => {
    const graph = {
      "//:skia": {
        type: "static_library",
        outputs: ["//out/NativeMetal/libskia.a"],
        deps: ["//third_party:codec"],
      },
      "//third_party:codec": { type: "static_library", outputs: ["//out/NativeMetal/libcodec.a"] },
      "//modules:unused": { type: "static_library", outputs: ["//out/NativeMetal/libunused.a"] },
    };
    expect(archivePathsFromGraph(graph, ["skia"])).toEqual([
      "skia/out/NativeMetal/libcodec.a",
      "skia/out/NativeMetal/libskia.a",
    ]);
    expect(() => archivePathsFromGraph(graph, ["missing"])).toThrow(
      "Missing or ambiguous GN target",
    );
    expect(() =>
      archivePathsFromGraph({ ...graph, "//other:skia": graph["//:skia"] }, ["skia"]),
    ).toThrow("Missing or ambiguous GN target");
    expect(() => archivePathsFromGraph({ "//:skia": graph["//:skia"] }, ["skia"])).toThrow(
      "Missing GN dependency",
    );
    expect(() =>
      archivePathsFromGraph(
        { "//:skia": { type: "static_library", outputs: ["//out/NativeMetal/../../outside.a"] } },
        ["skia"],
      ),
    ).toThrow("Unexpected GN archive output");
  });
  test("artifact verification rejects changed provenance and compiled bytes", () => {
    const { cache, path, evidence } = fixture();
    expect(verifyArtifacts(cache, evidence)).toBe(1);
    for (const field of ["sourceCommit", "patchSha256", "argsSha256"])
      expect(() => verifyArtifacts(cache, { ...evidence, [field]: "different" })).toThrow(
        "Native source, patch or build arguments changed",
      );
    expect(() =>
      verifyArtifacts(cache, { ...evidence, sourceManifestSha256: "different" }),
    ).toThrow("Native build manifest changed");
    expect(() => verifyArtifacts(cache, { ...evidence, schema: 1 })).toThrow(
      "Unsupported native build manifest",
    );
    writeFileSync(join(cache, path), "tampered");
    expect(() => verifyArtifacts(cache, evidence)).toThrow("SHA256 mismatch");
  });

  test("artifact records require the native Skia library and reject foreign/escaping paths", () => {
    const { cache, evidence } = fixture();
    expect(() => verifyArtifacts(cache, { ...evidence, artifacts: [] })).toThrow(
      "Missing compiled Skia",
    );
    for (const path of [
      "../outside.a",
      "/outside.a",
      "skia/out/NativeMetal/../../outside.a",
      "other/lib.a",
    ])
      expect(() =>
        verifyArtifacts(cache, { ...evidence, artifacts: [{ ...evidence.artifacts[0], path }] }),
      ).toThrow("Unexpected native artifact path");
  });

  test("native and browser use the same Skia source and source patches", () => {
    const native = skiaPinSchema.parse(
      JSON.parse(readFileSync(join(repository, "vendor/skia/manifest.json"), "utf8")),
    );
    const browser = z
      .object({ sourceCommit: z.string(), patches: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync(join(repository, "vendor/canvaskit/manifest.json"), "utf8")));
    expect(native.commit).toBe(browser.sourceCommit);
    expect(native.patches.map((patch) => patch.path.split("/").pop())).toEqual([
      "css-line-height.patch",
      "paragraph-cache-unresolved.patch",
    ]);
    for (const patch of native.patches) {
      expect(patch.sha256).toBe(browser.patches[patch.path.split("/").pop() ?? ""]);
      verifyBytes(readFileSync(join(repository, patch.path)), patch.sha256, patch.path);
    }
    verifyBytes(
      readFileSync(join(repository, "vendor/skia/native.gn")),
      native.argsSha256,
      "native build arguments",
    );
  });

  test("dependency CLI rejects obsolete proof mode and unknown flags before touching a cache", () => {
    const cache = temp();
    for (const flag of ["--bindings-proof", "--unknown"]) {
      const result = Bun.spawnSync(
        [
          process.execPath,
          join(repository, "scripts/native/build-skia-dependencies.mjs"),
          "--cache",
          cache,
          flag,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(`Unknown or incomplete option: ${flag}`);
      expect(readdirSync(cache)).toEqual([]);
    }
  });

  const nativeCliTest =
    process.platform === "darwin" && process.arch === "arm64" ? test : test.skip;
  nativeCliTest(
    "an offline native build with missing sources fails without initializing or fetching",
    () => {
      const cache = temp();
      const result = Bun.spawnSync(
        [
          process.execPath,
          join(repository, "scripts/native/build-skia-dependencies.mjs"),
          "--cache",
          cache,
          "--build",
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(
        "Offline cache lacks Skia sources; use --fetch explicitly",
      );
      expect(readdirSync(cache)).toEqual([]);
    },
  );
});
