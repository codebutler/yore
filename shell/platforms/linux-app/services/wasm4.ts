// WASM-4 runs on Wasmtime, in a program of its own beside the shared Bun.
import { dirname, join } from "node:path";
import { wasm4Engine } from "../../../../sdk/lib/wasm4/internal/engine.ts";
import { startEngine } from "../../../../sdk/platform/native/linux/engine/process.ts";

const bindWasm4 = (): (() => void) =>
  wasm4Engine.bind(async () => {
    const { linuxWasm4 } = await import("../../../../sdk/lib/wasm4/internal/linux-session.ts");
    return linuxWasm4({ start: startEngine, engines: join(dirname(process.execPath), "engines") });
  });
export default bindWasm4;
