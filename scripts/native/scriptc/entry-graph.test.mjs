import { expect, test } from "bun:test";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");

test("the slice reaches the real shell and Wren without full app/engine tables or Bun hosts", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "scripts/native/scriptc/slice-session.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.logs).toEqual([]);
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs).toContain("shell/desktop-runtime-composition.ts");
  expect(inputs).toContain("shell/run-desktop.ts");
  expect(inputs).toContain("sdk/wren/runtime/runtime.ts");
  for (const forbidden of [
    "shell/app-table.ts",
    "shell/bundled-wap-catalog.ts",
    "shell/engines.ts",
    "shell/boot-services-full.ts",
    "scripts/native/desktop.ts",
    "sdk/system/kernel/futex.ts",
    "sdk/platform/media/browser.ts",
    "sdk/platform/web-audio.ts",
    "sdk/platform/vendors/fluid-synth.ts",
    "sdk/platform/vendors/browser-runtime-bundle.ts",
    "sdk/platform/vendors/pdf-export.ts",
    "sdk/platform/stream-compression.ts",
    "sdk/platform/fetch-audio-assets.ts",
    "sdk/system/files/internal/user-fs.ts",
    "sdk/platform/web-worker.ts",
    "sdk/platform/renderer/mesh-host.ts",
    "sdk/platform/fetch-file-content.ts",
    "sdk/system/files/internal/magic-core.ts",
    "sdk/system/files/internal/magic-worker-runtime.ts",
    "sdk/system/speech/internal/synthesis-worker-runtime.ts",
    "scripts/native/worker-factories.ts",
    "shell/browser-worker-factories.ts",
    "sdk/wren/full-generated-bindings.ts",
    "sdk/wren/generated/host.ts",
    "sdk/system/nostr.ts",
    "sdk/system/packages.ts",
    "sdk/system/mail/internal/net.ts",
    "sdk/system/yorenet/internal/fabric.ts",
    "sdk/system/yorenet/internal/relay-observer.ts",
    "sdk/system/yorenet/internal/relay-probe.ts",
    "vendor/trystero/trystero.mjs",
  ])
    expect(inputs).not.toContain(forbidden);
  // Scan source imports too: Bun replaces node:v8 with a builtin and emits
  // synthetic bun:wrap edges for vendor CJS. A metafile edge alone cannot
  // distinguish either from the actual source this entry asks scriptc to read.
  const scanner = new Bun.Transpiler({ loader: "ts" });
  const forbiddenImports = [];
  for (const path of inputs) {
    if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
    for (const edge of scanner.scanImports(await Bun.file(resolve(root, path)).text()))
      if (/^(bun:|node:v8$)/.test(edge.path)) forbiddenImports.push({ path, import: edge.path });
  }
  expect(forbiddenImports).toEqual([]);
}, 30000);

test("Bun still composes the full app, engine and background service tables", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "scripts/native/desktop.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  for (const included of [
    "shell/app-table.ts",
    "shell/bundled-wap-catalog.ts",
    "shell/engines.ts",
    "shell/background-services.ts",
    "sdk/platform/renderer/mesh-host.ts",
    "sdk/platform/fetch-file-content.ts",
    "shell/boot-services-full.ts",
    "scripts/native/desktop-composition.ts",
    "sdk/wren/full-generated-bindings.ts",
    "sdk/wren/generated/host.ts",
    "sdk/system/mail/internal/net.ts",
    "sdk/system/yorenet/internal/fabric.ts",
  ])
    expect(inputs).toContain(included);
}, 30000);

test("the Program API does not import the package installer just to offer disc()", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "sdk/system/program.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs).toContain("sdk/system/program/internal/disc-installer.ts");
  expect(inputs).toContain("sdk/system/packages/cancel.ts");
  expect(inputs).not.toContain("sdk/system/packages/internal/install.ts");
  expect(inputs).not.toContain("sdk/system/packages.ts");
}, 30000);

test("plugin icon encoding reaches portable PNG compression without the canvas graph", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "sdk/system/files/internal/plugins/icon-encode.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs).toContain("sdk/platform/pixels-png.ts");
  expect(inputs).toContain("sdk/platform/compression.ts");
  for (const forbidden of [
    "sdk/platform/canvas.ts",
    "sdk/platform/web-worker.ts",
    "sdk/platform/stream-compression.ts",
    "sdk/platform/fetch-audio-assets.ts",
    "sdk/platform/browser-pixel-encoding.ts",
  ])
    expect(inputs).not.toContain(forbidden);
}, 30000);

test("transfer ZIP client and encoder keep transport and encoding graphs separate", async () => {
  for (const entry of ["transfer-zip.ts", "transfer-zip-encode.ts"]) {
    const result = await Bun.build({
      entrypoints: [resolve(root, `sdk/system/files/internal/${entry}`)],
      target: "bun",
      write: false,
      metafile: true,
    });
    expect(result.success).toBe(true);
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs).not.toContain("sdk/platform/make-worker.ts");
    expect(inputs).not.toContain("sdk/platform/web-worker.ts");
    if (entry === "transfer-zip.ts") {
      expect(inputs).toContain("sdk/system/files/internal/transfer-zip-worker-factory.ts");
      expect(inputs).not.toContain("sdk/system/files/internal/transfer-zip-encode.ts");
    } else {
      expect(inputs).not.toContain("sdk/system/files/internal/transfer-zip.ts");
      expect(inputs).not.toContain("sdk/system/files/internal/transfer-zip-worker-factory.ts");
    }
  }
}, 30000);

test("app worker client uses a value protocol and leaves thread creation at host roots", async () => {
  const path = "sdk/system/apps/internal/worker/app-worker-client.ts";
  const scanner = new Bun.Transpiler({ loader: "ts" });
  const imports = scanner.scanImports(await Bun.file(resolve(root, path)).text());
  expect(imports.some((edge) => edge.path.endsWith("/make-worker.ts"))).toBe(false);
  expect(imports.some((edge) => edge.path === "./app-worker-factory.ts")).toBe(true);
  const result = await Bun.build({
    entrypoints: [resolve(root, "sdk/system/apps/internal/worker/app-worker-factory.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(Object.keys(result.metafile.inputs).sort()).toEqual([
    "sdk/platform/host-worker.ts",
    "sdk/system/apps/internal/worker/app-worker-factory.ts",
  ]);
});

test("shared audio asset reads require a selected reader without importing fetch realization", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "sdk/platform/audio-assets.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(Object.keys(result.metafile.inputs)).toEqual(["sdk/platform/audio-assets.ts"]);
});

test("closed image operations do not import native worker transfer objects", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "sdk/platform/canvas.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(Object.keys(result.metafile.inputs)).not.toContain("sdk/platform/canvas-worker-bridge.ts");
});

test("Wren and painter clients leave surface realization at concrete factories", async () => {
  const result = await Bun.build({
    entrypoints: [
      resolve(root, "sdk/wren/worker-client.ts"),
      resolve(root, "sdk/platform/drawing/painter-worker-host.ts"),
    ],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  for (const path of [
    "sdk/platform/canvas-worker-bridge.ts",
    "sdk/platform/drawing/post-surface-wire.ts",
    "sdk/platform/drawing/painter-worker-adapter.ts",
    "sdk/wren/drawing-worker-adapter.ts",
    "sdk/platform/web-worker.ts",
  ])
    expect(inputs).not.toContain(path);
});

test("scriptc preferences reach the real policy without Bun storage or desktop composition", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "scripts/native/scriptc/preferences.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs).toContain("sdk/platform/native/storage.ts");
  expect(inputs).not.toContain("scripts/native/record-store.ts");
  expect(inputs).not.toContain("scripts/native/desktop.ts");
  const scanner = new Bun.Transpiler({ loader: "ts" });
  for (const path of inputs) {
    if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
    for (const edge of scanner.scanImports(await Bun.file(resolve(root, path)).text()))
      expect(edge.path).not.toMatch(/^(bun:|node:v8$|node:sqlite$)/);
  }
});

test("explicit Skia renderer core has no Wasm Yoga loader in its runtime graph", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "sdk/platform/renderer/skia-renderer-core.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs).toContain("sdk/platform/renderer/scene-layout-core.ts");
  expect(inputs).not.toContain("sdk/platform/renderer/scene-layout.ts");
  expect(inputs).not.toContain("sdk/platform/renderer/yoga-wasm-engine.ts");
  expect(inputs).not.toContain("vendor/yoga/yoga.mjs");
});
