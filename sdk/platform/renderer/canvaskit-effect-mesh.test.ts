import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { canvasKitEffectMeshBackend } from "./canvaskit-effect-mesh.ts";
import { dissolveMeshPrograms, effectParticleVertices } from "./skia-effect-programs.ts";
import { BURN_STYLE } from "./window-effects-burn-style.ts";
import { DUST_STYLE } from "./window-effects-dust-style.ts";
import { FADE_STYLE } from "./window-effects-fade-style.ts";
import { WIPE_STYLE } from "./window-effects-wipe-style.ts";
import { INTERLACE_STYLE } from "./window-effects-interlace-style.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

// Headless CanvasKit has no WebGL, so these cover compilation and the checks
// native shares; drawing is verified in a browser (vendor/canvaskit/SOURCE.md).

test("every window-effect program compiles through CanvasKit's mesh binding", () => {
  const backend = canvasKitEffectMeshBackend(kit, () => true);
  for (const style of [BURN_STYLE, DUST_STYLE, FADE_STYLE, WIPE_STYLE, INTERLACE_STYLE]) {
    const programs = dissolveMeshPrograms(style);
    for (const program of [programs.quad, programs.particles])
      if (program) backend.program(program.vertex, program.fragment).delete();
  }
});

test("programs are held to native's children and uniform budget", () => {
  const backend = canvasKitEffectMeshBackend(kit, () => true);
  const vertex = `Varyings main(const Attributes a) {
  Varyings v; v.position = a.seed.xy; v.uv = float2(0); v.span = float2(0);
  v.life = 0; v.point = float2(0); v.invW = 1; return v;
}`;
  expect(() =>
    backend.program(
      vertex,
      `uniform shader u_other;
float2 main(const Varyings v, out half4 color) { color = u_other.eval(v.uv); return v.position; }`,
    ),
  ).toThrow("unknown effect child");
  expect(() =>
    backend.program(
      vertex,
      `uniform float4 params[9];
float2 main(const Varyings v, out half4 color) { color = half4(params[8]); return v.position; }`,
    ),
  ).toThrow("effect uniform budget exceeded");
  expect(() => backend.program(vertex, "not sksl")).toThrow();
});

test("buffers need a GPU target, and draws refuse foreign resources", () => {
  let gpu = false;
  const backend = canvasKitEffectMeshBackend(kit, () => gpu);
  expect(backend.available?.()).toBe(false);
  const surface = requireFixture(
    kit.MakeSurface(8, 8),
    "canvaskit-effect-mesh.test.ts:56: expected kit.MakeSurface(8, 8)",
  );
  try {
    const canvas = surface.getCanvas();
    const vertices = effectParticleVertices(new Float32Array(4));
    expect(() => backend.buffer(canvas, vertices)).toThrow("effect meshes require a GPU surface");
    gpu = true;
    expect(() => backend.buffer(canvas, new Float32Array(5))).toThrow("invalid effect vertex span");
    const buffer = backend.buffer(canvas, vertices);
    const foreign = { delete() {} };
    expect(() => {
      backend.draw(canvas, foreign, buffer, new Float32Array(32), null, null, false);
    }).toThrow("foreign effect program");
    buffer.delete();
  } finally {
    surface.dispose();
  }
});
