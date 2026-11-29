import { required as requiredFixtureValue } from "../../std/testing/required.ts";
const nativeScope = globalThis as {
  process?: { env: Readonly<Record<string, string | undefined>> };
};
const trace = (stage: string) => {
  if (nativeScope.process?.env.YORE_ENGINE_MODULE_DEBUG === "1")
    console.debug("[engine-modules]", stage);
};
trace("worker started");
// Use the production shared-module path. File-streaming compilation is
// covered by surface-host.test.ts; this probe isolates JS factory loading
// while the Function constructor is replaced.
const kitBytes = await (
  await fetch(new URL("../../../vendor/canvaskit/canvaskit.wasm", import.meta.url))
).arrayBuffer();
const kitModule = await WebAssembly.compile(kitBytes);
trace("shared CanvasKit module compiled");
const original = globalThis.Function;
Object.defineProperty(globalThis, "Function", {
  configurable: true,
  value: new Proxy(original, {
    construct() {
      throw new Error("Runtime JavaScript generation is disabled");
    },
    apply() {
      throw new Error("Runtime JavaScript generation is disabled");
    },
  }),
});

try {
  trace("importing factories");
  const engines = await Promise.all([
    import("../../../vendor/scummvm/scummvm.mjs"),
    import("../../../vendor/tic80/tic80.mjs"),
    import("../../../vendor/classicube/ClassiCube.mjs"),
    import("../../../vendor/doom/doom.mjs"),
    import("../../../vendor/dosbox/js-dos.mjs"),
    import("../../../vendor/emulatorjs/cores/fceumm/core.mjs"),
    import("../../../vendor/emulatorjs/cores/snes9x/core.mjs"),
    import("../../../vendor/emulatorjs/cores/gambatte/core.mjs"),
    import("../../../vendor/emulatorjs/cores/mgba/core.mjs"),
    import("../../../vendor/emulatorjs/cores/genesis_plus_gx/core.mjs"),
    import("../../../vendor/gecko/gecko-engine.mjs"),
  ]);
  const { default: createV86 } = await import("../../../vendor/v86/libv86.mjs");
  const { default: ruffle } = await import("../../../vendor/ruffle/core.mjs");
  const { loadDrawingKit } = await import("../drawing/canvaskit-surface.ts");
  trace("initializing CanvasKit");
  const kit = await loadDrawingKit({
    root: new URL("../../../", import.meta.url).href,
    kitModule,
    trace,
  });
  const surface = requiredFixtureValue(
    kit.MakeSurface(2, 2),
    "Expected fixture value in engine-modules.worker.fixture.ts",
  );
  surface.getCanvas().clear(kit.Color(12, 34, 56, 1));
  surface.flush();
  const pixels = surface.getCanvas().readPixels(0, 0, {
    width: 2,
    height: 2,
    colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul,
    colorSpace: kit.ColorSpace.SRGB,
  });
  surface.dispose();
  trace("CanvasKit pixels drawn; initializing v86");
  const { installV86WorkerHost } = await import("./v86-worker-host.ts");
  const host = installV86WorkerHost();
  const screen = host.createCanvas(720, 400);
  const assets = new URL("../../../vendor/v86/", import.meta.url);
  const emulator = host.createEmulator({
    wasm_path: new URL("v86.wasm", assets).href,
    bios: { url: new URL("bios/seabios.bin", assets).href },
    vga_bios: { url: new URL("bios/vgabios.bin", assets).href },
    screen: { container: host.createScreenContainer(screen), use_graphical_text: true },
    disable_keyboard: true,
    disable_mouse: true,
    disable_speaker: true,
    net_device: { type: "ne2k" },
    memory_size: 16 * 1024 * 1024,
    autostart: false,
  });
  await new Promise<void>((resolve, reject) => {
    emulator.add_listener("emulator-loaded", () => {
      resolve();
    });
    emulator.add_listener("download-error", (error) => {
      reject(new Error(JSON.stringify(error)));
    });
  });
  emulator.destroy?.();
  trace("v86 loaded; returning result");
  const ruffleEngine = ruffle[1];
  const ruffleExport = ruffleEngine?.[482];
  if (ruffleExport === undefined) throw new Error("Ruffle fixture export 482 is unavailable");
  self.postMessage({
    factories: engines.every((engine) => typeof engine.default === "function"),
    v86: typeof createV86,
    ruffle: typeof ruffleExport,
    pixel: Array.from(
      requiredFixtureValue(
        pixels,
        "Expected fixture value in engine-modules.worker.fixture.ts",
      ).slice(0, 4),
    ),
    v86Ready: true,
  });
} catch (error) {
  self.postMessage({ error: error instanceof Error ? error.stack : String(error) });
} finally {
  Object.defineProperty(globalThis, "Function", { configurable: true, value: original });
}
