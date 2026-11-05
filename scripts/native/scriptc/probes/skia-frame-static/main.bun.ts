// Bun entry: the same frame over libyore-skia.dylib (bun:ffi).
// Usage: bun main.bun.ts [output-dir]
import { abi } from "./abi.bun.ts";
import { runFrame } from "./frame.ts";

runFrame(abi, "bun").catch((error: unknown) => {
  console.error(String(error));
  process.exitCode = 1;
});
