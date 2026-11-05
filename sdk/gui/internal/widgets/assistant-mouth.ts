import type { VectorCanvasPathPoint } from "./vector-canvas.ts";

/** Mirrored, tapered speech envelope from unsigned byte waveform samples. Pure. */
export function mouthEnvelope(data: readonly number[] | null): readonly VectorCanvasPathPoint[] {
  const width = 23,
    height = 13,
    cy = height / 2,
    minHalf = 0.8,
    columns = 28;
  const top: VectorCanvasPathPoint[] = [],
    bottom: VectorCanvasPathPoint[] = [];
  const count = data?.length ?? 0;
  for (let column = 0; column <= columns; column++) {
    const t = column / columns;
    let envelope = 0;
    if (data && count) {
      const start = Math.floor(t * (count - 1));
      const end = Math.min(count - 1, Math.floor((t + 1 / columns) * (count - 1)));
      for (let index = start; index <= end; index++)
        envelope = Math.max(envelope, Math.abs((data[index] ?? 128) - 128) / 128);
    }
    const open = 1 - Math.exp(-envelope / 0.26);
    const taper = Math.min(1, Math.min(t, 1 - t) / 0.12);
    const half = minHalf + (height / 2 - minHalf) * open * taper;
    const x = Number((t * width).toFixed(2));
    top.push({ x, y: Number((cy - half).toFixed(2)) });
    bottom.push({ x, y: Number((cy + half).toFixed(2)) });
  }
  return [...top, ...bottom.reverse()];
}
