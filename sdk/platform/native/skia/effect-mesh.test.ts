import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const vertex = `
uniform float4 params[8];
Varyings main(const Attributes a) {
  Varyings v;
  v.position = a.corner * params[0].zw;
  v.uv = a.corner;
  v.span = float2(0);
  v.life = 0;
  v.point = a.corner;
  v.invW = 1;
  return v;
}`;
const fragment = `
uniform shader u_tex;
float2 main(const Varyings v, out half4 color) {
  color = u_tex.eval(v.uv * 8);
  return v.position;
}`;

gpuTest("GPU effect buffers and image children survive frame retirement", () => {
  const native = createNativeSkia(
    requireFixture(library, "effect-mesh.test.ts:26: expected library"),
  );
  try {
    const window = native.createWindow(80, 80);
    const geometry = window.poll().geometry;
    const first = window.acquireFrame(geometry);
    const program = native.effects.program(vertex, fragment);
    const points = [0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1];
    const vertices = new Float32Array(36);
    for (let i = 0; i < 6; i++) vertices.set(points.slice(i * 2, i * 2 + 2), i * 6 + 4);
    const buffer = native.effects.buffer(first.surface.getCanvas(), vertices);
    const info = {
      width: 8,
      height: 8,
      alphaType: native.kit.AlphaType.Premul,
      colorType: native.kit.ColorType.RGBA_8888,
      colorSpace: native.kit.ColorSpace.SRGB,
    };
    const texture = requireFixture(
      first.surface.getCanvas().makeSurface(info),
      "effect-mesh.test.ts:43: expected first.surface.getCanvas().makeSurface(info)",
    );
    texture.getCanvas().clear(native.kit.Color(255, 0, 0));
    const image = texture.makeImageSnapshot();
    const shader = image.makeShaderOptions(
      native.kit.TileMode.Clamp,
      native.kit.TileMode.Clamp,
      native.kit.FilterMode.Nearest,
      native.kit.MipmapMode.None,
    );
    image.delete();
    texture.dispose();
    first.release();
    const second = window.acquireFrame(window.poll().geometry);
    try {
      const canvas = second.surface.getCanvas();
      canvas.clear(native.kit.BLACK);
      const params = new Float32Array(32);
      params[2] = geometry.surfacePixels.width;
      params[3] = geometry.surfacePixels.height;
      native.effects.draw(canvas, program, buffer, params, shader, null, false);
      const pixel = canvas.readPixels(20, 20, {
        ...info,
        alphaType: native.kit.AlphaType.Unpremul,
        width: 1,
        height: 1,
      });
      expect(Array.from(requireFixture(pixel, "effect-mesh.test.ts:69: expected pixel"))).toEqual([
        255, 0, 0, 255,
      ]);
      expect(() => {
        native.effects.draw(canvas, program, buffer, params, null, null, false);
      }).toThrow("missing effect shader");
      second.present();
    } finally {
      second.release();
    }
    shader.delete();
    buffer.delete();
    program.delete();
    window.dispose();
    expect(native.resources).toBe(0);
  } finally {
    native.dispose();
  }
});

import { dissolveMeshPrograms } from "../../renderer/skia-effect-programs.ts";
import { BURN_STYLE } from "../../renderer/window-effects-burn-style.ts";
import { DUST_STYLE } from "../../renderer/window-effects-dust-style.ts";
import { FADE_STYLE } from "../../renderer/window-effects-fade-style.ts";
import { WIPE_STYLE } from "../../renderer/window-effects-wipe-style.ts";
import { INTERLACE_STYLE } from "../../renderer/window-effects-interlace-style.ts";

for (const style of [BURN_STYLE, DUST_STYLE, FADE_STYLE, WIPE_STYLE, INTERLACE_STYLE]) {
  gpuTest(`shared ${style.name} shaders compile as native GPU meshes`, () => {
    const native = createNativeSkia(
      requireFixture(library, "effect-mesh.test.ts:96: expected library"),
    );
    try {
      for (const program of Object.values(dissolveMeshPrograms(style))) {
        if (program) native.effects.program(program.vertex, program.fragment).delete();
      }
      expect(native.resources).toBe(0);
    } finally {
      native.dispose();
    }
  });
}

import { SkiaDissolve } from "../../renderer/skia-dissolve.ts";

for (const style of [BURN_STYLE, DUST_STYLE, FADE_STYLE, WIPE_STYLE, INTERLACE_STYLE]) {
  gpuTest(`native ${style.name} draws start, intermediate and terminal frames`, () => {
    const native = createNativeSkia(
      requireFixture(library, "effect-mesh.test.ts:112: expected library"),
    );
    try {
      const window = native.createWindow(160, 160);
      const frame = window.acquireFrame(window.poll().geometry);
      try {
        const canvas = frame.surface.getCanvas();
        const info = {
          width: 64,
          height: 64,
          alphaType: native.kit.AlphaType.Premul,
          colorType: native.kit.ColorType.RGBA_8888,
          colorSpace: native.kit.ColorSpace.SRGB,
        };
        const surface = requireFixture(
          canvas.makeSurface(info),
          "effect-mesh.test.ts:125: expected canvas.makeSurface(info)",
        );
        surface.getCanvas().clear(native.kit.WHITE);
        const image = surface.makeImageSnapshot();
        surface.dispose();
        const rect = { left: 20, top: 20, width: 64, height: 64 };
        const effect = new SkiaDissolve(native.effects, style, native.kit, canvas, image, rect);
        image.delete();
        try {
          const sums: number[] = [];
          for (const p of [0, 0.5, 1]) {
            canvas.clear(native.kit.TRANSPARENT);
            effect.draw(canvas, rect, p, 320, 320, 1);
            const pixels = canvas.readPixels(0, 0, {
              ...info,
              width: 320,
              height: 320,
              alphaType: native.kit.AlphaType.Unpremul,
            });
            let alpha = 0;
            for (
              let i = 3;
              i < requireFixture(pixels, "effect-mesh.test.ts:144: expected pixels").length;
              i += 4
            )
              alpha += requireFixture(
                requireFixture(pixels, "effect-mesh.test.ts:144: expected pixels")[i],
                `Missing alpha channel at ${String(i)}`,
              );
            sums.push(alpha);
          }
          expect(requireFixture(sums[0], "Missing first effect sum")).toBeGreaterThan(0);
          expect(requireFixture(sums[1], "Missing second effect sum")).toBeGreaterThan(0);
          expect(requireFixture(sums[1], "Missing second effect sum")).not.toBe(
            requireFixture(sums[0], "Missing first effect sum"),
          );
          expect(requireFixture(sums[2], "Missing third effect sum")).toBe(0);
        } finally {
          effect.dispose();
        }
      } finally {
        frame.release();
      }
      window.dispose();
      expect(native.resources).toBe(0);
    } finally {
      native.dispose();
    }
  });
}

gpuTest("sustained Metal presentation retires reported dropped-frame timings", async () => {
  const native = createNativeSkia(
    requireFixture(library, "effect-mesh.test.ts:166: expected library"),
  );
  try {
    const window = native.createWindow(80, 80);
    for (let i = 0; i < 320; i++) {
      let status = window.poll();
      while (status.inFlight >= 2) {
        await Bun.sleep(2);
        status = window.poll();
      }
      const frame = window.acquireFrame(status.geometry);
      try {
        frame.surface.getCanvas().clear(native.kit.WHITE);
        frame.present();
      } finally {
        frame.release();
      }
      await Bun.sleep(2);
    }
    expect(window.poll().submitted).toBe(320);
    window.dispose();
    expect(native.resources).toBe(0);
  } finally {
    native.dispose();
  }
});
