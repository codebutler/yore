import { expect, test } from "bun:test";
import { shellManifestSchema } from "./shell-manifest.mjs";

test("shell manifests retain capture metadata and validate compared geometry", () => {
  const manifest = {
    revision: "fixture",
    scenes: {
      desktop: {
        pixelCompare: false,
        screenshot: "desktop.png",
        surfaces: {
          taskbar: {
            count: 1,
            selector: "#taskbar",
            boxes: [{ x: 0, y: 10, width: 640, height: 30, styles: { display: "flex" } }],
          },
        },
      },
    },
    apps: { calc: { kind: "app", status: "captured", title: "Calculator" } },
  };
  expect(shellManifestSchema.parse(manifest)).toEqual(manifest);
});

test("shell manifests accept absent scenes and error-only capture records", () => {
  expect(shellManifestSchema.parse({})).toEqual({});
  const failed = { scenes: { desktop: { errors: ["capture failed"] } } };
  expect(shellManifestSchema.parse(failed)).toEqual(failed);
});

test("invalid comparison geometry and CSS values fail at the manifest boundary", () => {
  /** @param {unknown} width
   * @param {unknown} display */
  const scene = (width, display) => ({
    scenes: {
      desktop: {
        surfaces: {
          taskbar: { count: 1, boxes: [{ x: 0, y: 0, width, height: 30, styles: { display } }] },
        },
      },
    },
  });
  expect(() => shellManifestSchema.parse(scene("640", "flex"))).toThrow();
  expect(() => shellManifestSchema.parse(scene(640, 1))).toThrow();
  expect(() => shellManifestSchema.parse(scene(Infinity, "flex"))).toThrow();
});
