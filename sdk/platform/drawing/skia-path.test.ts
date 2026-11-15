import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { buildKitPath } from "./skia-surface.ts";
import { PATH_VERBS as V, type PathSpec } from "./surfaces.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { createNativeSkia } from "../native/skia/ffi.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function isCallable(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === "function";
}

function svgString(path: ReturnType<typeof buildKitPath>): string {
  if (!("toSVGString" in path) || !isCallable(path.toSVGString)) {
    throw new Error("CanvasKit path does not provide its SVG serializer");
  }
  const svg: unknown = Reflect.apply(path.toSVGString, path, []);
  if (typeof svg !== "string") throw new Error("CanvasKit SVG serializer returned non-text");
  return svg;
}

/** The plain lowering: one builder call per verb. */
function reference(verbs: readonly number[]): string {
  const b = new kit.PathBuilder();
  for (let i = 0; i < verbs.length; ) {
    const op = requireFixture(verbs[i++], "reference fixture opcode");
    const a = (n: number) => verbs.slice((i += n) - n, i);
    const [p, q, r, s, t, u, w, x] = a([2, 2, 4, 6, 5, 0, 5, 4, 4, 3, 8, 6][op] ?? 0);
    if (op === V.moveTo) b.moveTo(p, q);
    else if (op === V.lineTo) b.lineTo(p, q);
    else if (op === V.quadTo) b.quadTo(p, q, r, s);
    else if (op === V.cubicTo) b.cubicTo(p, q, r, s, t, u);
    else if (op === V.conicTo) b.conicTo(p, q, r, s, t);
    else if (op === V.close) b.close();
    else if (op === V.arcTo) b.arcToTangent(p, q, r, s, t);
    else if (op === V.addRect) b.addRect(kit.XYWHRect(p, q, r, s));
    else if (op === V.addOval) b.addOval(kit.XYWHRect(p, q, r, s));
    else if (op === V.addCircle) b.addCircle(p, q, r);
    else if (op === V.addRRect) {
      const left = requireFixture(p, "rounded rectangle x");
      const top = requireFixture(q, "rounded rectangle y");
      const width = requireFixture(r, "rounded rectangle width");
      const height = requireFixture(s, "rounded rectangle height");
      const topLeft = requireFixture(t, "rounded rectangle top-left radius");
      const topRight = requireFixture(u, "rounded rectangle top-right radius");
      const bottomRight = requireFixture(w, "rounded rectangle bottom-right radius");
      const bottomLeft = requireFixture(x, "rounded rectangle bottom-left radius");
      b.addRRect(
        Float32Array.of(
          left,
          top,
          left + width,
          top + height,
          topLeft,
          topLeft,
          topRight,
          topRight,
          bottomRight,
          bottomRight,
          bottomLeft,
          bottomLeft,
        ),
      );
    } else if (op === V.arc) b.addArc(kit.XYWHRect(p, q, r, s), t, u);
  }
  const path = b.detachAndDelete();
  const svg = svgString(path);
  path.delete();
  return svg;
}

function built(verbs: readonly number[]): string {
  const path = buildKitPath(kit, { kind: "verbs", verbs } satisfies PathSpec);
  const svg = svgString(path);
  path.delete();
  return svg;
}

const wave = [V.moveTo, 0, 50];
for (let x = 1; x < 1024; x++) wave.push(V.lineTo, x, 50 + Math.sin(x / 9) * 40);

const cases: Record<string, readonly number[]> = {
  "a long polyline (a waveform)": wave,
  "a closed polygon": [V.moveTo, 0, 0, V.lineTo, 10, 0, V.lineTo, 10, 10, V.close],
  "curves of every kind": [
    V.moveTo,
    0,
    0,
    V.quadTo,
    5,
    10,
    10,
    0,
    V.cubicTo,
    12,
    5,
    15,
    5,
    20,
    0,
    V.conicTo,
    25,
    10,
    30,
    0,
    0.7,
    V.close,
  ],
  "a line after a close continues from the last move": [
    V.moveTo,
    5,
    5,
    V.lineTo,
    10,
    5,
    V.close,
    V.lineTo,
    20,
    20,
  ],
  "lines after an arc continue from where the arc ended": [
    V.moveTo,
    0,
    0,
    V.arcTo,
    20,
    0,
    20,
    20,
    8,
    V.lineTo,
    20,
    30,
    V.lineTo,
    0,
    30,
  ],
  "lines with no move start at the origin": [V.lineTo, 10, 10, V.lineTo, 20, 0],
  "shapes between runs": [
    V.moveTo,
    0,
    0,
    V.lineTo,
    5,
    5,
    V.addRect,
    10,
    10,
    5,
    5,
    V.lineTo,
    30,
    30,
    V.addOval,
    0,
    0,
    8,
    4,
    V.addCircle,
    4,
    4,
    2,
    V.moveTo,
    1,
    1,
    V.lineTo,
    2,
    2,
    V.addRRect,
    0,
    0,
    10,
    10,
    1,
    2,
    3,
    4,
    V.arc,
    0,
    0,
    10,
    10,
    0,
    90,
    V.lineTo,
    9,
    9,
  ],
  "nothing at all": [],
};

for (const [name, verbs] of Object.entries(cases))
  test(`a path's verbs build the same path in bulk: ${name}`, () => {
    expect(built(verbs)).toBe(reference(verbs));
  });

// The native host's kit builds the same paths through its own bulk call
// (ys_path_add_verbs): drawn both ways, the pixels match. Needs the built
// library, as the other native tests do.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

function pixels(api: SkiaApi, build: (api: SkiaApi) => ReturnType<typeof buildKitPath>): number[] {
  const surface = requireFixture(
    api.MakeSurface(128, 128),
    "skia-path.test.ts:175: expected api.MakeSurface(128, 128)",
  );
  const paint = new api.Paint();
  paint.setColor(api.Color(0, 0, 0, 1));
  paint.setAntiAlias(true);
  const path = build(api);
  try {
    surface.getCanvas().clear(api.Color(255, 255, 255, 1));
    surface.getCanvas().drawPath(path, paint);
    paint.setStyle(api.PaintStyle.Stroke);
    paint.setStrokeWidth(1.5);
    surface.getCanvas().drawPath(path, paint);
    return Array.from(
      requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width: 128,
          height: 128,
          colorType: api.ColorType.RGBA_8888,
          alphaType: api.AlphaType.Unpremul,
          colorSpace: api.ColorSpace.SRGB,
        }),
        "skia-path.test.ts:187: expected surface.getCanvas().readPixels(0, 0, { width: 128, height: 128, colorType: api.ColorType.RGBA_8888, alphaType: api.AlphaType.Unpremul, colorSpace: api",
      ),
    );
  } finally {
    path.delete();
    paint.delete();
    surface.dispose();
  }
}

/** The plain lowering on any kit: one builder call per point verb. */
function perVerb(api: SkiaApi, verbs: readonly number[]) {
  const b = new api.PathBuilder();
  for (let i = 0; i < verbs.length; ) {
    const op = requireFixture(verbs[i++], "reference fixture opcode");
    if (op === V.moveTo) b.moveTo(verbs[i++], verbs[i++]);
    else if (op === V.lineTo) b.lineTo(verbs[i++], verbs[i++]);
    else if (op === V.quadTo) b.quadTo(verbs[i++], verbs[i++], verbs[i++], verbs[i++]);
    else if (op === V.cubicTo)
      b.cubicTo(verbs[i++], verbs[i++], verbs[i++], verbs[i++], verbs[i++], verbs[i++]);
    else if (op === V.conicTo)
      b.conicTo(verbs[i++], verbs[i++], verbs[i++], verbs[i++], verbs[i++]);
    else if (op === V.close) b.close();
    else throw new Error(`perVerb: ${String(op)} is not a point verb`);
  }
  const path = b.detach();
  b.delete();
  return path;
}

const small = [V.moveTo, 0, 64];
for (let x = 1; x < 1024; x++) small.push(V.lineTo, x / 8, 64 + Math.sin(x / 9) * 40);
const pointCases: Record<string, readonly number[]> = {
  "a long polyline": small,
  "curves of every kind": cases["curves of every kind"],
  "a line after a close": cases["a line after a close continues from the last move"],
};
for (const [name, verbs] of Object.entries(pointCases))
  nativeTest(`the native kit's bulk path draws as its per-verb path: ${name}`, () => {
    const owner = createNativeSkia(
      requireFixture(library, "skia-path.test.ts:231: expected library"),
    );
    try {
      const native = owner.kit as unknown as SkiaApi;
      const bulk = pixels(native, (api) => buildKitPath(api, { kind: "verbs", verbs }));
      expect(bulk.filter((value, i) => i % 4 === 0 && value < 128).length).toBeGreaterThan(20);
      expect(bulk).toEqual(pixels(native, (api) => perVerb(api, verbs)));
    } finally {
      owner.dispose();
    }
  });
