export const BASE_DURATION = 820;
export function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Project a face quad (at base angle phi, cube rotated by A) into clip space.
export function faceClip(phi: number, A: number, vw: number, vh: number) {
  const W = vw;
  const H = vh;
  const d = W / 2;
  const focal = W; // moderate perspective
  const camZ = focal + d;
  const beta = A + phi;
  const cb = Math.cos(beta);
  const sb = Math.sin(beta);
  // quad corners (lx, ly) top-left, top-right, bottom-right, bottom-left
  const corners: readonly (readonly [number, number])[] = [
    [-W / 2, H / 2],
    [W / 2, H / 2],
    [W / 2, -H / 2],
    [-W / 2, -H / 2],
  ];
  // Each corner → (ndcX*w, ndcY*w, w) so the GPU does the perspective divide
  // and interpolates the texture perspective-correctly across the quad.
  const proj: [number, number, number][] = corners.map(([lx, ly]) => {
    const x = lx * cb + d * sb;
    const z = -lx * sb + d * cb;
    const w = camZ - z;
    const sx = vw / 2 + (x * focal) / w;
    const sy = vh / 2 - (ly * focal) / w;
    const ndcX = (sx / vw) * 2 - 1;
    const ndcY = 1 - (sy / vh) * 2;
    return [ndcX * w, ndcY * w, w];
  });
  // two triangles: 0,1,2  0,2,3
  const p0 = proj[0];
  const p1 = proj[1];
  const p2 = proj[2];
  const p3 = proj[3];
  if (!p0 || !p1 || !p2 || !p3) throw new Error("Cube face projection requires four corners");
  return new Float32Array([...p0, ...p1, ...p2, ...p0, ...p2, ...p3]);
}
