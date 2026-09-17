// Teapot — the Utah teapot, the standard OpenGL demo, spinning on a lit
// turntable in a window. Rendering runs in a worker (teapot-worker.ts) on a
// transferred canvas; the mesh comes from Newell's 32 Bézier patches
// (teapot-geometry.ts, bun-tested).
export const manifest = {
  label: "Teapot",
  kind: "app",
  category: "accessories",
  icon: "px-tea",
  description: "The Utah teapot, spinning.",
  keywords: ["teapot", "utah", "opengl", "3d", "demo", "gl", "newell", "bezier"],
  help: "js/apps/teapot/help.md",
  module: () => import("./index.ts"),
};
