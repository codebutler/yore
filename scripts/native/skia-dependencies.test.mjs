import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript-api";
import {
  inside,
  refreshSources,
  repository,
  sha256,
  verifyBytes,
  verifySources,
} from "./vendor-skia-sources.mjs";

const temporary = [];
const temp = () => {
  const path = mkdtempSync(join(tmpdir(), "yore-skia-test-"));
  temporary.push(path);
  return path;
};
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("pinned native Skia foundation", () => {
  test("binding sources and patch results match the pinned manifests", () => {
    for (const name of ["node-api-jsi", "react-native-skia"]) {
      const root = join(repository, "vendor", name);
      const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
      expect(verifySources(root, manifest)).toBeGreaterThan(20);
    }
  });

  test("native and browser use the same Skia source and CSS patch", () => {
    const native = JSON.parse(readFileSync(join(repository, "vendor/skia/manifest.json"), "utf8"));
    const browser = JSON.parse(
      readFileSync(join(repository, "vendor/canvaskit/manifest.json"), "utf8"),
    );
    expect(native.commit).toBe(browser.sourceCommit);
    expect(native.patch.sha256).toBe(browser.patchSha256);
    verifyBytes(
      readFileSync(join(repository, native.patch.path)),
      native.patch.sha256,
      "CSS patch",
    );
    verifyBytes(
      readFileSync(join(repository, "vendor/skia/native.gn")),
      native.argsSha256,
      "native build arguments",
    );
  });

  test("source refresh fails closed offline instead of fetching missing bytes", async () => {
    const bytes = Buffer.from("source");
    const root = temp();
    const cache = temp();
    const manifest = {
      files: [
        { path: "upstream/source.h", sha256: sha256(bytes), url: "https://invalid.invalid/source" },
      ],
    };
    await expect(refreshSources(root, manifest, cache)).rejects.toThrow(
      "Offline source cache miss",
    );
    writeFileSync(join(cache, sha256(bytes)), bytes);
    await refreshSources(root, manifest, cache);
    expect(readFileSync(join(root, "upstream/source.h"), "utf8")).toBe("source");
    writeFileSync(join(root, "upstream/stale.h"), "not in the manifest");
    await refreshSources(root, manifest, cache);
    expect(existsSync(join(root, "upstream/stale.h"))).toBe(false);
    writeFileSync(join(cache, sha256(bytes)), "tampered");
    await expect(refreshSources(root, manifest, cache)).rejects.toThrow("SHA256 mismatch");
  });

  test("integrity checks reject modified installed files and escaping paths", () => {
    const root = temp();
    writeFileSync(join(root, "source.h"), "modified");
    expect(() =>
      verifySources(root, { files: [{ path: "source.h", sha256: sha256("original") }] }),
    ).toThrow("SHA256 mismatch");
    for (const path of ["../escape", root, "/outside"])
      expect(() => inside(root, path)).toThrow("escapes");
  });

  test("generated web bundle and declarations match their recorded hashes", () => {
    const root = join(repository, "vendor/react-native-skia");
    const generated = JSON.parse(readFileSync(join(root, "generated.json"), "utf8"));
    expect(Object.keys(generated.files).length).toBeGreaterThan(80);
    for (const [path, hash] of Object.entries(generated.inputs)) {
      verifyBytes(readFileSync(join(root, path)), hash, `generated input ${path}`);
    }
    for (const [path, hash] of Object.entries(generated.files))
      verifyBytes(readFileSync(join(root, path)), hash, path);
  });

  test("complete public declarations check strictly without stubs or consumer aliases", () => {
    const program = ts.createProgram(
      [join(repository, "vendor/react-native-skia/react-native-skia.d.mts")],
      {
        noEmit: true,
        strict: true,
        skipLibCheck: false,
        types: [],
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
    );
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
    ).toEqual([]);
  });

  test("bundled maintained browser factory draws through the actual local CanvasKit API", async () => {
    const { default: CanvasKitInit } = await import("../../vendor/canvaskit/canvaskit.cjs");
    const { JsiSkApi, ColorType, AlphaType } =
      await import("../../vendor/react-native-skia/react-native-skia.mjs");
    const canvasKit = await CanvasKitInit({
      wasmBinary: readFileSync(join(repository, "vendor/canvaskit/canvaskit.wasm")),
    });
    const skia = JsiSkApi(canvasKit);
    const surface = skia.Surface.Make(2, 2);
    expect(surface).not.toBeNull();
    const paint = skia.Paint();
    const canvas = surface.getCanvas();
    try {
      canvas.clear(skia.Color("blue"));
      paint.setColor(skia.Color("red"));
      canvas.drawRect(skia.XYWHRect(0, 0, 1, 2), paint);
      surface.flush();
      const image = surface.makeImageSnapshot();
      try {
        expect(
          Array.from(
            image.readPixels(0, 0, {
              width: 2,
              height: 2,
              colorType: ColorType.RGBA_8888,
              alphaType: AlphaType.Unpremul,
            }),
          ),
        ).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255, 0, 0, 255, 255]);
      } finally {
        image.dispose();
      }
    } finally {
      paint.dispose();
      surface.dispose();
    }
  });
});
