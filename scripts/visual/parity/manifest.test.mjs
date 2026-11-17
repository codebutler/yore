import { expect, test } from "bun:test";
import { parityManifestSchema } from "./manifest.mjs";

const fixture = () => ({
  schemaVersion: 1,
  renderer: "web-dom",
  backend: "chromium",
  viewport: { width: 1280, height: 800 },
  scale: 2,
  scenes: {
    calc: {
      name: "calc",
      mode: "window",
      status: "ok",
      windows: [
        {
          key: "calc__calc",
          title: "Calc",
          app: "calc",
          frame: { left: 0, top: 0, width: 200, height: 300 },
          occluded: false,
          file: "calc.png",
        },
      ],
      customEvidence: { complete: true },
    },
  },
});
test("parity manifests retain evidence and model absent scenes", () => {
  const input = fixture();
  expect(parityManifestSchema.parse(input)).toEqual(input);
  expect(parityManifestSchema.parse(input).scenes.absent).toBeUndefined();
});
test("parity manifests reject invalid geometry and successful scenes without a mode", () => {
  const badGeometry = fixture();
  badGeometry.scenes.calc.windows[0].frame.width = NaN;
  expect(() => parityManifestSchema.parse(badGeometry)).toThrow();
  const { mode: _mode, ...withoutMode } = fixture().scenes.calc;
  expect(() =>
    parityManifestSchema.parse({ ...fixture(), scenes: { calc: withoutMode } }),
  ).toThrow();
});
test("failed scene records can omit a mode after a desktop crash", () => {
  expect(
    parityManifestSchema.parse({
      ...fixture(),
      scenes: { calc: { name: "calc", status: "error", error: "crashed", windows: [] } },
    }).scenes.calc?.error,
  ).toBe("crashed");
});
