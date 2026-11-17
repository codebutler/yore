import { requiredValue as checkedInvariant } from "../required-value.ts";
// The browser's window-effect meshes: the same programs native Skia draws
// (`sdk/platform/native/skia/bindings.cc`, `ys_effect_*`), through CanvasKit's
// mesh binding (`vendor/canvaskit/patches/mesh.patch`). Checks mirror native's
// so a program that misbehaves fails the same way on both hosts.

import type {
  Canvas,
  CanvasKit,
  MeshSpecification,
  MeshVertexBuffer,
  Shader,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import type { EffectMeshResource, SkiaEffectMeshBackend } from "./skia-effect-mesh.ts";

/** Six floats per vertex: seed.xyzw, corner.xy. */
const VERTEX_FLOATS = 6;
const PARAMETER_FLOATS = 32;
const MAX_VERTICES = 6 * 100000;

class EffectProgram implements EffectMeshResource {
  constructor(readonly specification: MeshSpecification) {}
  delete(): void {
    this.specification.delete();
  }
}

class EffectBuffer implements EffectMeshResource {
  constructor(
    readonly buffer: MeshVertexBuffer,
    readonly count: number,
  ) {}
  delete(): void {
    this.buffer.delete();
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** `gpu` says whether the canvases this host draws into are WebGL-backed:
 * Skia's CPU backend does not draw meshes. */
export function canvasKitEffectMeshBackend(
  kit: CanvasKit,
  gpu: () => boolean,
): SkiaEffectMeshBackend {
  return {
    available: gpu,
    program(vertex: string, fragment: string): EffectProgram {
      let failure = "";
      const specification = kit.MeshSpecification.Make(
        [
          { type: kit.MeshAttributeType.Float4, offset: 0, name: "seed" },
          { type: kit.MeshAttributeType.Float2, offset: 16, name: "corner" },
        ],
        VERTEX_FLOATS * 4,
        [
          { type: kit.MeshVaryingType.Float2, name: "uv" },
          { type: kit.MeshVaryingType.Float2, name: "span" },
          { type: kit.MeshVaryingType.Float, name: "life" },
          { type: kit.MeshVaryingType.Float2, name: "point" },
          { type: kit.MeshVaryingType.Float, name: "invW" },
        ],
        vertex,
        fragment,
        (error) => {
          failure = error;
        },
      );
      check(specification, failure || "effect mesh program failed to compile");
      const program = new EffectProgram(specification);
      try {
        check(
          specification.getUniformFloatCount() <= PARAMETER_FLOATS,
          "effect uniform budget exceeded",
        );
        for (let i = 0; i < specification.getChildCount(); i++) {
          const name = specification.getChildName(i);
          check(name === "u_tex" || name === "u_noise", "unknown effect child");
        }
      } catch (error) {
        program.delete();
        throw error;
      }
      return program;
    },
    buffer(_canvas: Canvas, vertices: Float32Array): EffectBuffer {
      check(gpu(), "effect meshes require a GPU surface");
      const count = vertices.length / VERTEX_FLOATS;
      check(
        Number.isInteger(count) && count >= 3 && count % 3 === 0 && count <= MAX_VERTICES,
        "invalid effect vertex span",
      );
      for (const value of vertices) check(Number.isFinite(value), "nonfinite effect vertex");
      return new EffectBuffer(kit.MakeMeshVertexBuffer(vertices), count);
    },
    draw(
      canvas: Canvas,
      program: EffectMeshResource,
      buffer: EffectMeshResource,
      parameters: Float32Array,
      image: Shader | null,
      noise: Shader | null,
      additive: boolean,
    ): void {
      check(program instanceof EffectProgram, "foreign effect program");
      check(buffer instanceof EffectBuffer, "foreign effect buffer");
      check(parameters.length === PARAMETER_FLOATS, "invalid effect uniform span");
      for (const value of parameters) check(Number.isFinite(value), "nonfinite effect uniform");
      const width = checkedInvariant(parameters[2], "required parameters[2]"),
        height = checkedInvariant(parameters[3], "required parameters[3]");
      check(width > 0 && height > 0, "invalid effect viewport");
      const { specification } = program;
      const children: Shader[] = [];
      for (let i = 0; i < specification.getChildCount(); i++) {
        const child = specification.getChildName(i) === "u_tex" ? image : noise;
        check(child, "missing effect shader child");
        children.push(child);
      }
      const paint = new kit.Paint();
      let failure = "";
      let drawn: boolean;
      try {
        if (additive) paint.setBlendMode(kit.BlendMode.Plus);
        drawn = canvas.drawMesh(
          specification,
          kit.MeshMode.Triangles,
          buffer.buffer,
          buffer.count,
          parameters.subarray(0, specification.getUniformFloatCount()),
          children,
          kit.LTRBRect(0, 0, width, height),
          kit.BlendMode.Dst,
          paint,
          (error) => {
            failure = error;
          },
        );
      } finally {
        paint.delete();
      }
      check(drawn, failure || "effect mesh is invalid");
    },
  };
}
