// Render an asymmetric moving pattern so orientation, corners and motion are visible.
const canvas = new OffscreenCanvas(320, 180);
const gl = canvas.getContext("webgl2", { alpha: false });
if (!gl) throw new Error("The GPU test client requires WebGL2");
self.onmessage = ({ data: frame }: MessageEvent<number>) => {
  gl.disable(gl.SCISSOR_TEST);
  gl.clearColor(0.04, 0.1, 0.22, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.SCISSOR_TEST);
  const rect = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) => {
    gl.scissor(x, y, w, h);
    gl.clearColor(r, g, b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };
  rect(0, 150, 60, 30, 1, 0.4, 0.1);
  rect(276, 0, 44, 44, 0.5, 0.35, 0.95);
  rect((frame * 2) % 286, 56, 34, 72, 0.1, 0.9, 0.7);
  const bitmap = canvas.transferToImageBitmap();
  self.postMessage(bitmap, { transfer: [bitmap] });
};
