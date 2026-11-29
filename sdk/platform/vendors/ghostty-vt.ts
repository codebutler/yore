// Engine seam only. The worker-owned session in ../terminal owns policy.
import { Ghostty } from "../../../vendor/ghostty/ghostty.mjs";
export { Ghostty };
type EngineTerminal = ReturnType<InstanceType<typeof Ghostty>["createTerminal"]>;
type EngineCell = ReturnType<EngineTerminal["makeEmptyCell"]>;
interface CellReaders {
  getViewport(): EngineCell[];
  getScrollbackLine(offset: number): EngineCell[] | null;
  readGridLine(tag: number, row: number): EngineCell[] | null;
  isRowWrapped(row: number): boolean;
  isScrollbackRowWrapped(offset: number): boolean;
}
export type Vt = Omit<EngineTerminal, keyof CellReaders> & CellReaders;

/** The pinned JS wrapper builds these pools from makeEmptyCell; its untyped
 * Array allocations otherwise erase the cell shape and boolean row caches.
 * Keep the original instance, methods, pooled cells and live wasm memory.
 * The real-wasm terminal model tests exercise viewport/history and wrapping. */
export function typedTerminal(terminal: EngineTerminal): Vt {
  return terminal as Vt;
}

interface TrackingExports {
  ghostty_wasm_alloc_opaque(): number;
  ghostty_wasm_free_opaque(pointer: number): void;
  ghostty_wasm_alloc(size: number): number;
  ghostty_wasm_free(pointer: number, size: number): void;
  ghostty_terminal_grid_ref_track(terminal: number, point: number, out: number): number;
  ghostty_tracked_grid_ref_has_value(reference: number): number;
  ghostty_tracked_grid_ref_point(reference: number, tag: number, out: number): number;
  ghostty_tracked_grid_ref_free(reference: number): void;
}

interface TrackingTerminal {
  readonly exports: TrackingExports;
  readonly memory: WebAssembly.Memory;
  readonly handle: number;
  allocPoint(tag: number, column: number, row: number): number;
}

function trackingTerminal(value: unknown): TrackingTerminal {
  if (
    !value ||
    typeof value !== "object" ||
    !("memory" in value) ||
    !(value.memory instanceof WebAssembly.Memory) ||
    !("handle" in value) ||
    typeof value.handle !== "number" ||
    !("allocPoint" in value) ||
    typeof value.allocPoint !== "function" ||
    !("exports" in value) ||
    !value.exports ||
    typeof value.exports !== "object"
  )
    throw new TypeError("Ghostty terminal is missing its tracked-reference ABI");
  for (const name of [
    "ghostty_wasm_alloc_opaque",
    "ghostty_wasm_free_opaque",
    "ghostty_wasm_alloc",
    "ghostty_wasm_free",
    "ghostty_terminal_grid_ref_track",
    "ghostty_tracked_grid_ref_has_value",
    "ghostty_tracked_grid_ref_point",
    "ghostty_tracked_grid_ref_free",
  ]) {
    if (!(name in value.exports) || typeof Reflect.get(value.exports, name) !== "function")
      throw new TypeError(`Ghostty module is missing ${name}`);
  }
  // These signatures are the pinned C ABI, checked against the real wasm in
  // terminal tests. Return the same terminal so receivers and live memory stay intact.
  return value as TrackingTerminal;
}

/** Native tracked references survive reflow and become invalid on history trim.
 * ABI from the pinned include/ghostty/vt/{point,grid_ref_tracked,terminal}.h.
 * All pointers stay in this engine adapter, never in a grid or app contract. */
export function trackPoint(term: Vt, row: number, column = 0) {
  const terminal = trackingTerminal(term);
  const api = terminal.exports;
  const point = terminal.allocPoint(2, column, row);
  const out = api.ghostty_wasm_alloc_opaque();
  let ref: number;
  try {
    if (api.ghostty_terminal_grid_ref_track(terminal.handle, point, out) !== 0)
      throw new Error("Unable to track terminal position");
    ref = new DataView(terminal.memory.buffer).getUint32(out, true);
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
        const view = new DataView(terminal.memory.buffer);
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
