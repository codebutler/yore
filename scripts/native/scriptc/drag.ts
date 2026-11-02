// Compile real, unchanged toolkit logic and call a statically linked C function.
// This is a compiler/FFI probe, not a rendered desktop.
import { snapWithElastic } from "../../../sdk/gui/internal/drag-math.ts";

declare function checkDrag(snapped: number, offset: number, eased: number): number;

const result = snapWithElastic(23, 8);
if (checkDrag(result.snapped, result.offset, result.eased) !== 1) {
  throw new Error("Native drag probe failed");
}
console.log(JSON.stringify(result));
