// Engine seam only. The worker-owned session in ../terminal owns policy.
import { Ghostty } from "../../../vendor/ghostty/ghostty.mjs";
export { Ghostty };
export type Vt = ReturnType<InstanceType<typeof Ghostty>["createTerminal"]>;

/** Native tracked references survive reflow and become invalid on history trim.
 * ABI from the pinned include/ghostty/vt/{point,grid_ref_tracked,terminal}.h.
 * All pointers stay in this engine adapter, never in a grid or app contract. */
export function trackPoint(term: Vt, row: number, column = 0) {
  const api = term.exports;
  const point = term.allocPoint(2, column, row);
  const out = api.ghostty_wasm_alloc_opaque();
  let ref: number;
  try {
    if (api.ghostty_terminal_grid_ref_track(term.handle, point, out) !== 0)
      throw new Error("Unable to track terminal position");
    ref = new DataView(term.memory.buffer).getUint32(out, true);
  } finally {
    api.ghostty_wasm_free(point, 24);
    api.ghostty_wasm_free_opaque(out);
  }
  return {
    read(): { row: number; column: number } | null {
      if (!api.ghostty_tracked_grid_ref_has_value(ref)) return null;
      const pos = api.ghostty_wasm_alloc(8);
      try {
        if (api.ghostty_tracked_grid_ref_point(ref, 2, pos) !== 0) return null;
        const view = new DataView(term.memory.buffer);
        return { row: view.getUint32(pos + 4, true), column: view.getUint16(pos, true) };
      } finally {
        api.ghostty_wasm_free(pos, 8);
      }
    },
    dispose() {
      api.ghostty_tracked_grid_ref_free(ref);
    },
  };
}
