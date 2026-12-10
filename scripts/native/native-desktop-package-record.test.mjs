import { promiseFrom } from "../../sdk/std/promise.ts";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import {
  selectVerifiedNativeDesktopPackage,
  validateNativeDesktopPackageRecord,
} from "./native-desktop-package-record.mjs";

/** @param {string|Uint8Array} value */
const digest = (value) => createHash("sha256").update(value).digest("hex");
const bundle = "/private/tmp/native-package-record-fixture/Yore.app";
const fontNames = [
  "DepartureMono-Regular.woff2",
  "DottoEmoji.ttf",
  "IosevkaTermSlab-Regular.woff2",
  "MonaspaceKryptonVar.woff2",
  "NotoSansSymbols-Regular.ttf",
  "NotoSansSymbols2-Regular.ttf",
  "Spleen-8x16.woff2",
  "gf-02.woff2",
  "gf-03.woff2",
  "gf-04.woff2",
  "gf-05.woff2",
  "gf-06.woff2",
  "gf-07.woff2",
  "gf-14.woff2",
  "gf-15.woff2",
  "gf-19.woff2",
  "gf-22.woff2",
  "gf-25.woff2",
];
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
  ...fontNames.map(
    /** @returns {[string,Buffer]} */ (name) => [
      `${bundle}/Contents/Resources/assets/fonts/${name}`,
      Buffer.from(name),
    ],
  ),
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
      fonts: Object.fromEntries(
        fontNames.map((name) => [
          name,
          digest(files.get(`${bundle}/Contents/Resources/assets/fonts/${name}`)),
        ]),
      ),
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

  test("rejects a bundle missing a font style cut", () => {
    const value = packageRecord();
    delete value.hashes.fonts["gf-07.woff2"];
    expect(() => validateNativeDesktopPackageRecord(value)).toThrow(
      "font hash inventory is incomplete",
    );
  });

  test("selects only the record bundle and verifies every recorded artifact", async () => {
    const record = packageRecord();
    const evidence = Buffer.from(JSON.stringify(record));
    const selected = await selectVerifiedNativeDesktopPackage({
      packageEvidencePath: "/private/tmp/package-catalog.json",
      fileRead: (path) =>
        promiseFrom(() =>
          path === "/private/tmp/package-catalog.json" ? evidence : files.get(path),
        ),
      fileLstat: () => promiseFrom(() => ({ isFile: () => true, isSymbolicLink: () => false })),
      fileReaddir: () => promiseFrom(() => ["app-one.js"]),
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
    {
      expect(
        selectVerifiedNativeDesktopPackage({
          packageEvidencePath: "/private/tmp/package-catalog.json",
          fileRead: (path) =>
            promiseFrom(() =>
              path === "/private/tmp/package-catalog.json" ? evidence : files.get(path),
            ),
          fileLstat: (path) =>
            promiseFrom(() => ({
              isFile: () => true,
              isSymbolicLink: () => path.endsWith("YoreSDLHost"),
            })),
          fileReaddir: () => promiseFrom(() => ["app-one.js"]),
        }),
      ).rejects.toThrow("must not be a symlink");
      await Promise.resolve();
    }

    const corrupted = new Map(files);
    corrupted.set(`${bundle}/Contents/Resources/runtime/chunks/app-one.js`, Buffer.from("bad"));
    {
      expect(
        selectVerifiedNativeDesktopPackage({
          packageEvidencePath: "/private/tmp/package-catalog.json",
          fileRead: (path) =>
            promiseFrom(() =>
              path === "/private/tmp/package-catalog.json" ? evidence : corrupted.get(path),
            ),
          fileLstat: () => promiseFrom(() => ({ isFile: () => true, isSymbolicLink: () => false })),
          fileReaddir: () => promiseFrom(() => ["app-one.js"]),
        }),
      ).rejects.toThrow("app-one.js");
      await Promise.resolve();
    }
  });

  test("rejects unrecorded catalog chunks", async () => {
    const evidence = Buffer.from(JSON.stringify(packageRecord()));
    {
      expect(
        selectVerifiedNativeDesktopPackage({
          packageEvidencePath: "/private/tmp/package-catalog.json",
          fileRead: (path) =>
            promiseFrom(() =>
              path === "/private/tmp/package-catalog.json" ? evidence : files.get(path),
            ),
          fileLstat: () => promiseFrom(() => ({ isFile: () => true, isSymbolicLink: () => false })),
          fileReaddir: () => promiseFrom(() => ["app-one.js", "unrecorded.js"]),
        }),
      ).rejects.toThrow("chunk manifest is not exact");
      await Promise.resolve();
    }
  });
});
