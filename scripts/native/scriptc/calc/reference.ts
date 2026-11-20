import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import { wasmYogaEngine } from "../../../../sdk/platform/renderer/yoga-wasm-engine.ts";
import { runCalc } from "./app.ts";

export async function startReference(
  library: string,
  content: string,
  offsets: Readonly<Record<string, readonly number[]>>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "calc-renderer-"));
  const path = join(root, "libskia.dylib");
  async function loadBackend() {
    try {
      // Mach-O images need a filesystem path for dlopen. The OS retains the
      // mapped image after we remove this private copy.
      await Bun.write(path, Bun.file(library));
      return createNativeSkia(path);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const resources = Bun.file(content);
  async function readAsset(name: string) {
    const [start, length] = offsets[name] ?? [];
    if (start === undefined || length === undefined)
      throw new Error("Missing embedded asset " + name);
    return resources.slice(start, start + length).arrayBuffer();
  }
  const native = await loadBackend();
  try {
    await runCalc(native, { engine: wasmYogaEngine, threaded: false }, readAsset);
  } finally {
    native.dispose();
  }
}
