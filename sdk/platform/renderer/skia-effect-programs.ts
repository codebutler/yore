import { requiredValue as checkedInvariant } from "../required-value.ts";
import type { DissolveStyle } from "./window-effects-dissolve-model.ts";

// These slots are the private mesh ABI. The style shaders are shared with
// WebGL; only attribute, uniform and texture addressing differ on Skia.
const uniforms: Record<string, string> = {
  u_progress: "params[0].x",
  u_dpr: "params[0].y",
  u_viewport: "params[0].zw",
  u_rect: "params[1]",
  u_px: "params[1].zw",
  u_radial: "params[2].x",
  u_origin: "params[2].yz",
  u_range: "float2(params[2].w, params[3].x)",
  u_sweep: "params[3].yz",
  u_cellPx: "float2(params[3].w, params[4].x)",
  u_noiseScale: "params[4].yz",
};
const declarations = "uniform float4 params[8];\n";
function translate(source: string): string {
  return source
    .replace(/\/\/[^\n]*/g, "")
    .replace(/^\s*#.*$/gm, "")
    .replace(/precision\s+\w+\s+float\s*;/g, "")
    .replace(/(?:attribute|varying|uniform)\s+\w+\s+\w+\s*;/g, "")
    .replace(/\bvec([234])\b/g, "float$1")
    .replace(
      /\b(?:u_progress|u_dpr|u_viewport|u_rect|u_px|u_radial|u_origin|u_range|u_sweep|u_cellPx|u_noiseScale)\b/g,
      (name) => checkedInvariant(uniforms[name], "required uniforms[name]"),
    )
    .replace(/\bv_(uv|span|life)\b/g, "v.$1")
    .replace(/\ba_seed\b/g, "a.seed")
    .replace(/texture2D\(u_tex,/g, "sampleImage(")
    .replace(/texture2D\(u_noise,/g, "sampleNoise(");
}

function fragment(source: string): string {
  const image = source.includes("sampler2D u_tex");
  const noise = source.includes("sampler2D u_noise");
  const children =
    (image
      ? `uniform shader u_tex;
float4 sampleImage(float2 uv) { return float4(u_tex.eval(uv * params[5].xy)); }
`
      : "") +
    (noise
      ? `uniform shader u_noise;
float4 sampleNoise(float2 uv) { return float4(u_noise.eval(uv * 128)); }
`
      : "");
  return (
    declarations +
    children +
    translate(source)
      .replace("void main()", "float2 main(const Varyings meshVaryings, out half4 color)")
      .replace(
        /(out half4 color\)\s*\{)/,
        "$1\n Varyings v = meshVaryings; v.uv /= v.invW; float4 result = float4(0);",
      )
      .replace(/\bgl_PointCoord\b/g, "v.point")
      .replace(/\bgl_FragColor\b/g, "result")
      .replace(/\bdiscard\s*;/g, "{ color = half4(0); return v.position; }")
      .replace(/}\s*$/, "color = half4(result); return v.position; }")
  );
}

const defaults = `
  Varyings v;
  v.position = float2(0); v.uv = a.corner; v.span = float2(0);
  v.life = 0; v.point = a.corner; v.invW = 1;
`;
function particles(source: string): string {
  return (
    declarations +
    `
Varyings finishParticle(Varyings v, float4 clip, float size, float2 corner) {
  v.position = float2((clip.x + 1) * .5, (1 - clip.y) * .5) * params[0].zw
    + (corner - .5) * size / params[0].y;
  return v;
}
` +
    translate(source)
      .replace("void main()", "Varyings main(const Attributes a)")
      .replace(
        /(main\(const Attributes a\)\s*\{)/,
        "$1" + defaults + "float4 clip = float4(0); float pointSize = 0;\n",
      )
      .replace(/\bgl_Position\b/g, "clip")
      .replace(/\bgl_PointSize\b/g, "pointSize")
      .replace(/\breturn\s*;/g, "return finishParticle(v, clip, pointSize, a.corner);")
      .replace(/}\s*$/, "return finishParticle(v, clip, pointSize, a.corner); }")
  );
}

// Six vertices use corners in 0..1. Projecting UV/w and 1/w explicitly
// preserves perspective-correct interpolation through Skia's 2D mesh API.
const quad =
  declarations +
  `
Varyings main(const Attributes a) {
${defaults}
  float theta = radians(params[5].z * params[0].x);
  float dy = a.corner.y * params[1].w;
  float perspective = max(1, params[5].w);
  float invW = perspective / max(1, perspective + dy * sin(theta));
  v.position = params[1].xy + float2(params[1].z * .5 + (a.corner.x - .5) * params[1].z * invW,
    dy * cos(theta) * invW);
  v.uv *= invW; v.invW = invW;
  return v;
}`;

export function dissolveMeshPrograms(style: DissolveStyle): {
  quad: { vertex: string; fragment: string } | null;
  particles: { vertex: string; fragment: string } | null;
} {
  return {
    quad: style.quadFrag ? { vertex: quad, fragment: fragment(style.quadFrag) } : null,
    particles:
      style.partVert && style.partFrag
        ? { vertex: particles(style.partVert), fragment: fragment(style.partFrag) }
        : null,
  };
}

/** Expand immutable point seeds into GPU triangles; animation remains in the vertex program. */
export function effectParticleVertices(seeds: Float32Array): Float32Array {
  if (seeds.length % 4) throw new Error("Invalid effect seed span");
  const vertices = new Float32Array(seeds.length * 9);
  const corners = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
  for (let i = 0; i < seeds.length / 4; i++) {
    for (let j = 0; j < 6; j++) {
      const offset = (i * 6 + j) * 6;
      vertices.set(seeds.subarray(i * 4, i * 4 + 4), offset);
      vertices[offset + 4] = checkedInvariant(corners[j * 2], "required corners[j * 2]");
      vertices[offset + 5] = checkedInvariant(corners[j * 2 + 1], "required corners[j * 2 + 1]");
    }
  }
  return vertices;
}
