import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import {
  selectVerifiedNativeDesktopPackage,
  validateNativeDesktopPackageRecord,
} from "./native-desktop-package-record.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const bundle = "/private/tmp/native-package-record-fixture/Yore.app";
const files = new Map([
  [`${bundle}/Contents/Resources/runtime/bun`, Buffer.from("bun")],
  [`${bundle}/Contents/MacOS/YoreSDLHost`, Buffer.from("helper")],
  [`${bundle}/Contents/Resources/native/macos-helper-transport.node`, Buffer.from("addon")],
  [`${bundle}/Contents/Frameworks/libSDL3.0.dylib`, Buffer.from("sdl")],
  [`${bundle}/Contents/Resources/runtime/helper-phase2-pattern-child.mjs`, Buffer.from("pattern")],
  [`${bundle}/Contents/Resources/runtime/helper-phase2-calc-child.mjs`, Buffer.from("calc")],
  [`${bundle}/Contents/Resources/runtime/helper-phase2-desktop-child.mjs`, Buffer.from("entry")],
  [`${bundle}/Contents/Resources/runtime/chunks/app-one.js`, Buffer.from("chunk")],
  [`${bundle}/Contents/Resources/canvaskit/canvaskit.wasm`, Buffer.from("canvaskit")],
  [`${bundle}/Contents/Resources/assets/fonts/gf-22.woff2`, Buffer.from("ui")],
  [`${bundle}/Contents/Resources/assets/fonts/gf-19.woff2`, Buffer.from("technical")],
  [`${bundle}/Contents/Resources/assets/fonts/MonaspaceKryptonVar.woff2`, Buffer.from("krypton")],
  [
    `${bundle}/Contents/Resources/assets/fonts/IosevkaTermSlab-Regular.woff2`,
    Buffer.from("iosevka"),
  ],
  [`${bundle}/Contents/Resources/assets/fonts/gf-02.woff2`, Buffer.from("mono")],
  [`${bundle}/Contents/Resources/assets/fonts/NotoSansSymbols-Regular.ttf`, Buffer.from("display")],
  [`${bundle}/Contents/Resources/assets/fonts/NotoSansSymbols2-Regular.ttf`, Buffer.from("mac")],
]);

function packageRecord(overrides = {}) {
  return {
    schema: 1,
    classification: "unsigned-local-helper-phase2-sdl-bundle",
    launchMode: "direct-bundle-main-executable",
    bundle,
    hashes: {
      bun: digest(files.get(`${bundle}/Contents/Resources/runtime/bun`)),
      helper: digest(files.get(`${bundle}/Contents/MacOS/YoreSDLHost`)),
      addon: digest(files.get(`${bundle}/Contents/Resources/native/macos-helper-transport.node`)),
      sdl: digest(files.get(`${bundle}/Contents/Frameworks/libSDL3.0.dylib`)),
      child: digest(
        files.get(`${bundle}/Contents/Resources/runtime/helper-phase2-pattern-child.mjs`),
      ),
      calcChild: digest(
        files.get(`${bundle}/Contents/Resources/runtime/helper-phase2-calc-child.mjs`),
      ),
      desktopChild: digest(
        files.get(`${bundle}/Contents/Resources/runtime/helper-phase2-desktop-child.mjs`),
      ),
      canvasKitWasm: digest(files.get(`${bundle}/Contents/Resources/canvaskit/canvaskit.wasm`)),
      fonts: {
        "MonaspaceKryptonVar.woff2": digest(
          files.get(`${bundle}/Contents/Resources/assets/fonts/MonaspaceKryptonVar.woff2`),
        ),
        "IosevkaTermSlab-Regular.woff2": digest(
          files.get(`${bundle}/Contents/Resources/assets/fonts/IosevkaTermSlab-Regular.woff2`),
        ),
        "gf-19.woff2": digest(files.get(`${bundle}/Contents/Resources/assets/fonts/gf-19.woff2`)),
        "gf-22.woff2": digest(files.get(`${bundle}/Contents/Resources/assets/fonts/gf-22.woff2`)),
        "gf-02.woff2": digest(files.get(`${bundle}/Contents/Resources/assets/fonts/gf-02.woff2`)),
        "NotoSansSymbols-Regular.ttf": digest(
          files.get(`${bundle}/Contents/Resources/assets/fonts/NotoSansSymbols-Regular.ttf`),
        ),
        "NotoSansSymbols2-Regular.ttf": digest(
          files.get(`${bundle}/Contents/Resources/assets/fonts/NotoSansSymbols2-Regular.ttf`),
        ),
      },
    },
    catalogBuild: {
      entry: "Contents/Resources/runtime/helper-phase2-desktop-child.mjs",
      outputs: [
        { path: "helper-phase2-desktop-child.mjs", sha256: digest(Buffer.from("entry")) },
        { path: "chunks/app-one.js", sha256: digest(Buffer.from("chunk")) },
      ],
    },
    ...overrides,
  };
}

describe("native desktop package record", () => {
  test("rejects a bundle missing the current system monospace face", () => {
    const value = packageRecord();
    delete value.hashes.fonts["IosevkaTermSlab-Regular.woff2"];
    expect(() => validateNativeDesktopPackageRecord(value)).toThrow(
      "font hash inventory is incomplete",
    );
  });

  test("selects only the record bundle and verifies every recorded artifact", async () => {
    const record = packageRecord();
    const evidence = Buffer.from(JSON.stringify(record));
    const selected = await selectVerifiedNativeDesktopPackage({
      packageEvidencePath: "/private/tmp/package-catalog.json",
      fileRead: async (path) =>
        path === "/private/tmp/package-catalog.json" ? evidence : files.get(path),
      fileLstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }),
      fileReaddir: async () => ["app-one.js"],
    });
    expect(selected.bundle).toBe(bundle);
    expect(selected.selection).toBe("package-record");
    expect(selected.outputs).toHaveLength(2);
    expect(selected.packageRecordSha256).toBe(digest(evidence));
  });

  test("requires an explicit bundle to match its evidence record", () => {
    expect(() =>
      validateNativeDesktopPackageRecord(packageRecord(), "/private/tmp/Other.app"),
    ).toThrow("Explicit bundle does not match");
  });

  test("rejects missing, duplicate, escaping, and fixed-count-substitute manifests", () => {
    const base = packageRecord();
    expect(() =>
      validateNativeDesktopPackageRecord({
        ...base,
        catalogBuild: { ...base.catalogBuild, outputs: [] },
      }),
    ).toThrow("must not be empty");
    expect(() =>
      validateNativeDesktopPackageRecord({
        ...base,
        catalogBuild: {
          ...base.catalogBuild,
          outputs: [base.catalogBuild.outputs[0], base.catalogBuild.outputs[0]],
        },
      }),
    ).toThrow("Duplicate");
    expect(() =>
      validateNativeDesktopPackageRecord({
        ...base,
        catalogBuild: {
          ...base.catalogBuild,
          outputs: [base.catalogBuild.outputs[0], { path: "../escape.js", sha256: digest("x") }],
        },
      }),
    ).toThrow("escaped");
    expect(() =>
      validateNativeDesktopPackageRecord({
        ...base,
        catalogBuild: {
          ...base.catalogBuild,
          outputs: [base.catalogBuild.outputs[0], { path: "not-a-chunk.js", sha256: digest("x") }],
        },
      }),
    ).toThrow("Catalog chunks are absent");
  });

  test("rejects symlinks and any hash mismatch", async () => {
    const record = packageRecord();
    const evidence = Buffer.from(JSON.stringify(record));
    await expect(
      selectVerifiedNativeDesktopPackage({
        packageEvidencePath: "/private/tmp/package-catalog.json",
        fileRead: async (path) =>
          path === "/private/tmp/package-catalog.json" ? evidence : files.get(path),
        fileLstat: async (path) => ({
          isFile: () => true,
          isSymbolicLink: () => path.endsWith("YoreSDLHost"),
        }),
        fileReaddir: async () => ["app-one.js"],
      }),
    ).rejects.toThrow("must not be a symlink");

    const corrupted = new Map(files);
    corrupted.set(`${bundle}/Contents/Resources/runtime/chunks/app-one.js`, Buffer.from("bad"));
    await expect(
      selectVerifiedNativeDesktopPackage({
        packageEvidencePath: "/private/tmp/package-catalog.json",
        fileRead: async (path) =>
          path === "/private/tmp/package-catalog.json" ? evidence : corrupted.get(path),
        fileLstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }),
        fileReaddir: async () => ["app-one.js"],
      }),
    ).rejects.toThrow("app-one.js");
  });

  test("rejects unrecorded catalog chunks", async () => {
    const evidence = Buffer.from(JSON.stringify(packageRecord()));
    await expect(
      selectVerifiedNativeDesktopPackage({
        packageEvidencePath: "/private/tmp/package-catalog.json",
        fileRead: async (path) =>
          path === "/private/tmp/package-catalog.json" ? evidence : files.get(path),
        fileLstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }),
        fileReaddir: async () => ["app-one.js", "unrecorded.js"],
      }),
    ).rejects.toThrow("chunk manifest is not exact");
  });
});
