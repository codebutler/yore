// Preloaded into every `bun test` realm (bunfig.toml [test] preload).
//
// Replaces FinalizationRegistry with one that never runs a cleanup callback,
// to stay off a Bun 1.4.2 crash: oven-sh/bun#39994 (closed unmerged). Bun's deferred-work
// scheduler keeps FinalizationRegistry cleanup tickets in its own sets, so
// JSC's end-of-collection pass cannot cancel a ticket whose realm died. Under
// `--parallel` (which implies `--isolate`) every test file is a realm that
// dies when the next file starts. If a file's registry has a cleanup job
// queued when that happens, a later collection sweeps the registry and the job
// runs on the destroyed cell: SIGSEGV in
// JSFinalizationRegistry::takeDeadHoldingsValue, charged to whichever file is
// running then (in CI, the canvaskit files, whose `init()` allocates fresh
// registries). The worker dies and every file queued behind it is aborted.
// oven-sh/bun#42110 (in 1.4.3 and later) narrows this for --isolate.
//
// Nothing in the tree depends on a finalizer. The vendored wasm libraries
// (CanvasKit's embind, Yoga) use them only to free wasm-heap memory for
// wrappers nobody disposed, and that heap belongs to a realm that lives for
// one test file. The registry keeps its methods, so feature checks and
// `unregister` calls behave; callbacks never fire.
//
// Delete this file and bunfig.toml's preload once the pinned Bun (ci.yml
// `bun-version`) ships a fix for the crash itself.
class InertFinalizationRegistry {
  register() {}
  unregister() {
    return false;
  }
}

globalThis.FinalizationRegistry = InertFinalizationRegistry;

// Every `bun test` realm is a Bun host: wasm compiles with Bun's own
// WebAssembly (sdk/platform/wasm.ts is the seam each realm binds).
import { bindWasmHost } from "../sdk/platform/wasm.ts";
import { engineWasmHost } from "../sdk/platform/engine-wasm.ts";

bindWasmHost(engineWasmHost);

// Compression, like wasm, is supplied by the host of each test realm.
import { bindCompressionHost } from "../sdk/platform/compression.ts";
import { streamCompressionHost } from "../sdk/platform/stream-compression.ts";
bindCompressionHost(streamCompressionHost);

import { bindPdfExportHost } from "../sdk/platform/pdf-export.ts";
import { jsPdfExportHost } from "../sdk/platform/vendors/jspdf-export-host.ts";
bindPdfExportHost(jsPdfExportHost);

import { bindProgramDiscInstaller } from "../sdk/system/program/internal/disc-installer.ts";
import { packageDiscInstaller } from "../sdk/system/packages/internal/program-disc-installer.ts";
bindProgramDiscInstaller(packageDiscInstaller);

// Worker-backed services receive the Bun host explicitly in each test realm.
import { bindDesktopWorkerFactories } from "../shell/desktop-worker-factories.ts";
import { nativeWorkerFactories } from "./native/worker-factories.ts";
bindDesktopWorkerFactories(nativeWorkerFactories);

import { bindGeneratedBindingsSource } from "../sdk/wren/generated-bindings-source.ts";
import { fullGeneratedBindings } from "../sdk/wren/full-generated-bindings.ts";
bindGeneratedBindingsSource(fullGeneratedBindings);
