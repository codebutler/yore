// The whole Wren library, for a TypeScript app that runs or edits scripts
// (Scribe, Slide's button scripts, Buzz's bots, Help's examples): every
// generated module, as the desktop has, since which of them a script imports
// is known only when it runs. Its VMs run in a worker with the debugger
// (scripts/native/scriptc/standalone/bun-desktop-wren-worker.ts). A Wrench
// package never has this: its program's modules are closed over at build
// time (scripts/native/scriptc/standalone/wren-modules.ts).
import { Worker } from "node:worker_threads";
import { bindPackagedWren } from "../../../../scripts/native/scriptc/standalone/wren.ts";
import { fullGeneratedBindings } from "../../../../sdk/wren/full-generated-bindings.ts";
import { hasGeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindWasmHost, hasWasmHost } from "../../../../sdk/platform/wasm.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindWren: SingleAppBinding = () => {
  // A preloaded test host owns the realm's source (scripts/test-preload.js).
  if (hasGeneratedBindingsSource()) return () => {};
  // A short script may run on the app's own thread (Buzz's bots).
  const unbindWasm = hasWasmHost()
    ? () => {}
    : bindSeam("bindWasmHost", () => bindWasmHost(engineWasmHost));
  const releaseWren = bindPackagedWren(
    () =>
      new Worker(
        new URL(
          "../../../../scripts/native/scriptc/standalone/bun-desktop-wren-worker.ts",
          import.meta.url,
        ),
      ),
    fullGeneratedBindings,
  );
  return async () => {
    try {
      await releaseWren();
    } finally {
      unbindWasm();
    }
  };
};
export default bindWren;
