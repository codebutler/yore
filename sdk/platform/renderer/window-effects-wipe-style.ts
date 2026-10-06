import { type DissolveStyle } from "./window-effects-dissolve-model.ts";

export const BASE_DURATION = 280;

const QUAD_FRAG = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_progress;
  uniform vec2 u_px;
  void main() {
    float collapse = clamp(u_progress / 0.6, 0.0, 1.0);
    float shrink = clamp((u_progress - 0.6) / 0.4, 0.0, 1.0);
    float halfH = max(1.0 - collapse, 2.0 / max(u_px.y, 1.0));
    float halfW = 1.0 - shrink;
    vec2 d = abs(v_uv - 0.5) * 2.0;
    if (d.y > halfH || d.x > halfW) discard;
    vec2 uv = vec2(v_uv.x, clamp(0.5 + (v_uv.y - 0.5) / halfH, 0.0, 1.0));
    vec4 c = texture2D(u_tex, uv);
    // Premultiplied: brighten toward white at the texel's own alpha, so the
    // transparent shadow margin glows faintly instead of turning into a
    // white slab.
    gl_FragColor = vec4(mix(c.rgb, vec3(c.a), collapse), c.a) * (1.0 - shrink);
  }
`;

export const WIPE_STYLE: DissolveStyle = {
  name: "wipe",
  quadFrag: QUAD_FRAG,
  particles: 0,
  particleBlend: "normal",
  baseDuration: BASE_DURATION,
  sweep: [0, -1], // unused: no front
};
