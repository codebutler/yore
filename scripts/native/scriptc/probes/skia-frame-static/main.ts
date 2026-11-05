// scriptc entry: the frame over the statically linked ABI (ffi.json).
// Usage: skia-frame [output-dir]   (default: $TMPDIR/skia-frame-static/out)
import { abi } from "./abi.ts";
import { runFrame } from "./frame.ts";

runFrame(abi, "native").catch((error: unknown) => {
  console.error(String(error));
  process.exitCode = 1;
});
