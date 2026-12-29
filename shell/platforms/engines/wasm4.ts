// WASM-4 as the browser runs WebAssembly, for every platform but Linux.
import { wasm4Engine } from "../../../sdk/lib/wasm4/internal/engine.ts";

const bindWasm4 = (): (() => void) =>
  wasm4Engine.bind(() =>
    import("../../../sdk/lib/wasm4/internal/web-session.ts").then((module) => module.webWasm4),
  );
export default bindWasm4;
