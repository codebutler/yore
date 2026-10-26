import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { buildKitPath } from "./skia-surface.ts";
import { PATH_VERBS as V, type PathSpec } from "./surfaces.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

/** The plain lowering: one builder call per verb. */
function reference(verbs: readonly number[]): string {
  const b = new kit.PathBuilder();
  for (let i = 0; i < verbs.length; ) {
    const op = verbs[i++];
    const a = (n: number) => verbs.slice((i += n) - n, i);
    const [p, q, r, s, t, u, w, x] = a(
      [2, 2, 4, 6, 5, 0, 5, 4, 4, 3, 8, 6][op as number] ?? 0,
    ) as number[];
    if (op === V.moveTo) b.moveTo(p!, q!);
    else if (op === V.lineTo) b.lineTo(p!, q!);
    else if (op === V.quadTo) b.quadTo(p!, q!, r!, s!);
    else if (op === V.cubicTo) b.cubicTo(p!, q!, r!, s!, t!, u!);
    else if (op === V.conicTo) b.conicTo(p!, q!, r!, s!, t!);
    else if (op === V.close) b.close();
    else if (op === V.arcTo) b.arcToTangent(p!, q!, r!, s!, t!);
    else if (op === V.addRect) b.addRect(kit.XYWHRect(p!, q!, r!, s!));
    else if (op === V.addOval) b.addOval(kit.XYWHRect(p!, q!, r!, s!));
    else if (op === V.addCircle) b.addCircle(p!, q!, r!);
    else if (op === V.addRRect)
      b.addRRect(Float32Array.of(p!, q!, p! + r!, q! + s!, t!, t!, u!, u!, w!, w!, x!, x!));
    else if (op === V.arc) b.addArc(kit.XYWHRect(p!, q!, r!, s!), t!, u!);
  }
  const path = b.detachAndDelete();
  const svg = path.toSVGString();
  path.delete();
  return svg;
}

function built(verbs: readonly number[]): string {
  const path = buildKitPath(kit, { kind: "verbs", verbs } satisfies PathSpec);
  const svg = path.toSVGString();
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
