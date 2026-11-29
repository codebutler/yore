// Test helper: every line of `layers` whose stored points' bounding box meets
// `box`, in the cells `cellsIn` finds, as one batch per layer in `layers` order
// (empty ones left out) — the worker's read, `cellsIn` then `cellLines`.
import type { HistoryLayer, HistoryLines, HistoryReader } from "./format.ts";

export async function readBox(
  reader: HistoryReader,
  box: [number, number, number, number],
  level: 0 | 1 | 2,
  layers: readonly HistoryLayer[],
): Promise<HistoryLines[]> {
  const [w, s, e, n] = box;
  const per: HistoryLines[][] = [];
  for (const ci of reader.cellsIn(box, layers)) per.push(await reader.cellLines(ci, level, layers));
  const out: HistoryLines[] = [];
  const done = new Set<HistoryLayer>();
  for (const layer of layers) {
    if (done.has(layer)) continue;
    done.add(layer);
    const coords: number[] = [];
    const starts: number[] = [];
    const from: number[] = [];
    const until: number[] = [];
    const building: number[] = [];
    for (const b of per.flatMap((p) => p.filter((x) => x.layer === layer)))
      for (let i = 0; i < b.starts.length - 1; i++) {
        const a = b.starts[i] ?? 0;
        const z = b.starts[i + 1] ?? 0;
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        for (let k = a; k < z; k++) {
          const x = b.coords[2 * k] ?? 0;
          const y = b.coords[2 * k + 1] ?? 0;
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
        if (x0 > e || x1 < w || y0 > n || y1 < s) continue;
        starts.push(coords.length / 2);
        for (let k = 2 * a; k < 2 * z; k++) coords.push(b.coords[k] ?? 0);
        from.push(b.from[i] ?? 0);
        until.push(b.until[i] ?? 0);
        building.push(b.building[i] ?? 0);
      }
    if (from.length === 0) continue;
    starts.push(coords.length / 2);
    out.push({
      layer,
      coords: Int32Array.from(coords),
      starts: Uint32Array.from(starts),
      from: Int16Array.from(from),
      until: Int16Array.from(until),
      building: Int16Array.from(building),
    });
  }
  return out;
}
