#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { z } from "zod";
import { admitNativeHostAddon } from "./native-host-addon.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Engine } from "../../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../apps/calc/view.ts";
import { Window } from "../../sdk/gui/internal/widgets/window.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
  WINDOW_TYPOGRAPHY,
} from "../../sdk/platform/font-assets.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import { SingleWindowPolicy } from "../renderer/single-window-policy.ts";
import { semanticMouseButton } from "./input-values.mjs";

/** @import {CanvasKit, MallocObj, Surface} from "../../vendor/canvaskit/canvaskit.cjs" */
/** @import {SkiaTarget, SkiaTree} from "../../sdk/platform/renderer/skia-renderer.ts" */
/** @import {NativeHostViewport, NativeHostEvent} from "./native-host-addon.mjs" */
/** @typedef {{width:number,height:number,rowBytes:number,pixels:MallocObj,surface:Surface,scale:number}} Frame */

function currentHost() {
  if (!host) throw new Error("Native Calculator host is not initialized");
  return host;
}
function currentKit() {
  if (!kit) throw new Error("Native Calculator kit is not initialized");
  return kit;
}
function currentRoot() {
  if (!root) throw new Error("Native Calculator root is not initialized");
  return root;
}
function currentTree() {
  if (!tree) throw new Error("Native Calculator tree is not initialized");
  return tree;
}
function currentRenderer() {
  if (!renderer) throw new Error("Native Calculator renderer is not initialized");
  return renderer;
}
function currentScheduler() {
  if (!scheduler) throw new Error("Native Calculator scheduler is not initialized");
  return scheduler;
}
function currentKeyboard() {
  if (!keyboard) throw new Error("Native Calculator keyboard is not initialized");
  return keyboard;
}
function currentText() {
  if (!text) throw new Error("Native Calculator text is not initialized");
  return text;
}
function currentFrame() {
  if (!frame) throw new Error("Native Calculator frame is not initialized");
  return frame;
}
function currentLastViewport() {
  if (!lastViewport) throw new Error("Native Calculator lastViewport is not initialized");
  return lastViewport;
}
function currentEngine() {
  if (!engine) throw new Error("Native Calculator engine is not initialized");
  return engine;
}
function currentPolicy() {
  if (!policy) throw new Error("Native Calculator policy is not initialized");
  return policy;
}

function paintNeeded() {
  return paintPending;
}

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
let addonPath = "/private/tmp/yore-native-host/macos-host.node";
let durationMilliseconds = 3_000;
let output = "/private/tmp/yore-native-host/native-calc.json";
let exerciseProgrammaticResize = true;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--duration-ms" && args[index + 1])
    durationMilliseconds = Number(args[++index]);
  else if (args[index] === "--out" && args[index + 1]) output = resolve(args[++index]);
  else if (args[index] === "--no-programmatic-resize") exerciseProgrammaticResize = false;
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(Number.isFinite(durationMilliseconds) && durationMilliseconds >= 250);
assert.equal(typeof window, "undefined");
assert.equal(typeof document, "undefined");

const manifestPath = resolve(repository, "vendor/canvaskit/manifest.json");
const manifest = z
  .object({
    version: z.string(),
    sourceCommit: z.string(),
    sha256: z.record(z.string(), z.string()),
  })
  .parse(JSON.parse(await readFile(manifestPath, "utf8")));
assert.equal(manifest.version, "0.42.0", "M1 must use the repository's reviewed CanvasKit pin");
/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
for (const [name, expected] of Object.entries(manifest.sha256)) {
  const actual = sha256(await readFile(resolve(repository, "vendor/canvaskit", name)));
  assert.equal(actual, expected, `CanvasKit artifact hash mismatch: ${name}`);
}

/** @type {ReturnType<ReturnType<typeof admitNativeHostAddon>["createWindow"]> | undefined} */
let host;
/** @type {ReturnType<typeof setInterval> | undefined} */
let heartbeat;
/** @type {CanvasKit | undefined} */
let kit;
/** @type {SkiaText | undefined} */
let text;
/** @type {ManualUiScheduler | undefined} */
let scheduler;
/** @type {UiKeyboard | undefined} */
let keyboard;
/** @type {SkiaWidgetRenderer | undefined} */
let renderer;
/** @type {Window | undefined} */
let root;
/** @type {SkiaTree | undefined} */
let tree;
/** @type {Engine | undefined} */
let engine;
/** @type {UiEnvironment | undefined} */
let environment;
/** @type {SingleWindowPolicy | undefined} */
let policy;
/** @type {Frame | undefined} */
let frame;
let closed = false;
let closeRequested = false;
let heartbeats = 0;
let nativePointerEvents = 0;
let nativeKeyEvents = 0;
let viewportEvents = 0;
let presentations = 0;
let programmaticResizeRequested = false;
/** @type {NativeHostViewport | undefined} */
let lastViewport;
let paintPending = true;
/** @type {(frame:Frame|undefined)=>void} */
let releaseFrame = () => {};
/** @type {unknown} */
let nativeViewEvidence;
/** @type {unknown} */
let runFailure;
/** @type {Error[]} */
const cleanupFailures = [];

function pollUntilViewport() {
  const deadline = performance.now() + 2_000;
  return (async () => {
    while (performance.now() < deadline) {
      for (const event of currentHost().poll()) if (event.type === "viewport") return event;
      await Bun.sleep(8);
    }
    throw new Error("Timed out waiting for the native viewport");
  })();
}

function modifiers(flags = 0) {
  return {
    shift: (flags & (1 << 17)) !== 0,
    ctrl: (flags & (1 << 18)) !== 0,
    alt: (flags & (1 << 19)) !== 0,
    meta: (flags & (1 << 20)) !== 0,
  };
}

/** @param {Extract<NativeHostEvent,{type:"key"}>} event */
function keyValue(event) {
  const named = new Map([
    [36, "Enter"],
    [48, "Tab"],
    [51, "Backspace"],
    [53, "Escape"],
    [123, "ArrowLeft"],
    [124, "ArrowRight"],
    [125, "ArrowDown"],
    [126, "ArrowUp"],
  ]);
  return named.get(event.keyCode) ?? event.key;
}

try {
  const addon = admitNativeHostAddon(createRequire(import.meta.url)(addonPath));
  host = addon.createWindow({
    title: "Yore Native Calculator — M1",
    width: 352,
    height: 512,
  });
  heartbeat = setInterval(() => heartbeats++, 20);
  kit = await initCanvasKit({
    locateFile: (name) => resolve(repository, "vendor/canvaskit", name),
  });
  const fontFaces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(
        /** @returns {Promise<[string,ArrayBuffer]>} */ async (asset) => [
          asset.id,
          new Uint8Array(await readFile(resolve(repository, asset.path))).buffer,
        ],
      ),
    ),
  );
  const fonts = {
    faces: fontFaces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  requireNativeFontRoles(fonts, ["ui", "mono", "display"]);
  text = new SkiaText(kit, fonts);
  const initialViewport = await pollUntilViewport();

  /** @param {NativeHostViewport} viewport
   * @returns {Frame} */
  function allocateFrame(viewport) {
    const width = Math.round(viewport.pixelWidth);
    const height = Math.round(viewport.pixelHeight);
    assert.ok(Number.isSafeInteger(width) && width > 0);
    assert.ok(Number.isSafeInteger(height) && height > 0);
    const rowBytes = width * 4;
    assert.ok(Number.isSafeInteger(rowBytes) && Number.isSafeInteger(rowBytes * height));
    const pixels = currentKit().Malloc(Uint8Array, rowBytes * height);
    const surface = currentKit().MakeRasterDirectSurface(
      {
        width,
        height,
        colorType: currentKit().ColorType.BGRA_8888,
        alphaType: currentKit().AlphaType.Premul,
        colorSpace: currentKit().ColorSpace.SRGB,
      },
      pixels,
      rowBytes,
    );
    if (!surface) {
      currentKit().Free(pixels);
      throw new Error("CanvasKit BGRA raster-direct surface allocation failed");
    }
    return { width, height, rowBytes, pixels, surface, scale: viewport.scale };
  }

  releaseFrame = (value) => {
    if (!value) return;
    value.surface.dispose();
    currentKit().Free(value.pixels);
  };

  frame = allocateFrame(initialViewport);
  lastViewport = initialViewport;
  scheduler = new ManualUiScheduler();
  keyboard = new UiKeyboard();
  renderer = new SkiaWidgetRenderer();
  root = new Window({ frame: CALC_FRAME_OPTIONS });
  const palette = themePalette("light", "blue");
  /** @param {NativeHostViewport} viewport */
  const metrics = (viewport) => ({
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    containingWidth: viewport.width,
    containingHeight: viewport.height,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  });
  /** @type {Omit<SkiaTarget,"surface"|"scale"|"environment"> & {surface:Surface,scale:number,environment:{metrics:ReturnType<typeof metrics>,typography:typeof WINDOW_TYPOGRAPHY}}} */
  const target = {
    kit,
    surface: currentFrame().surface,
    text,
    palette,
    colorScheme: "light",
    clock: scheduler,
    reducedMotion: true,
    scale: initialViewport.scale,
    left: 16,
    top: 16,
    invalidate: () => {
      paintPending = true;
    },
    environment: { metrics: metrics(initialViewport), typography: WINDOW_TYPOGRAPHY },
  };
  environment = new UiEnvironment(
    {
      geometry: {
        read: () => ({
          width: currentLastViewport().width,
          height: currentLastViewport().height,
          scale: currentLastViewport().scale,
        }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: async (path, signal) => {
          const absolute = resolve(repository, path);
          const local = relative(repository, absolute);
          if (isAbsolute(local) || local === ".." || local.startsWith("../"))
            throw new Error("Asset is outside the repository host root");
          return new Uint8Array(await readFile(absolute, { signal }));
        },
      },
      fonts: {
        // oxlint-disable-next-line typescript/require-await -- Already-loaded font validation preserves the required Promise rejection contract.
        ready: async (roles) => {
          requireNativeFontRoles(fonts, roles);
        },
      },
      links: {
        open() {
          throw new Error("Native Calculator link opening is unavailable");
        },
      },
    },
    (widget, owner) => widgetKernel(widget).mount(currentRenderer(), target, owner),
    () => {
      currentScheduler().dispose();
      currentKeyboard().dispose();
      currentText().dispose();
    },
  );
  await environment.services.fonts.ready(["ui", "mono", "display"]);
  environment.mount(root);
  policy = new SingleWindowPolicy(root);
  currentPolicy().restore();
  engine = new Engine();
  mountCalc(root, engine);
  windowSystem(currentRoot()).selectInputLead(true);
  currentRoot().flush();
  tree = currentRenderer().tree(windowSystem(currentRoot()).frameId());
  let buttonCount = 0;
  currentTree().scene.walk((node) => {
    if (node.kind === "button") buttonCount++;
  });
  assert.equal(buttonCount, 19, "The unchanged production Calculator tree must contain 19 buttons");

  function drawAndPresent() {
    currentRoot().flush();
    currentTree().flush();
    currentRenderer().draw(currentTree());
    // CanvasKit may grow its WASM memory during draw. Never retain this view;
    // reacquire it only after flush and pass it to a synchronous-copy operation.
    const pixels = currentFrame().pixels.toTypedArray();
    currentHost().presentBgra(
      pixels,
      currentFrame().width,
      currentFrame().height,
      currentFrame().rowBytes,
    );
    presentations++;
    paintPending = false;
  }

  /** @param {NativeHostViewport} viewport */
  function replaceFrame(viewport) {
    const next = allocateFrame(viewport);
    const previous = frame;
    const previousTarget = {
      surface: target.surface,
      scale: target.scale,
      metrics: target.environment.metrics,
    };
    const previousViewport = lastViewport;
    frame = next;
    target.surface = next.surface;
    target.scale = viewport.scale;
    target.environment.metrics = metrics(viewport);
    lastViewport = viewport;
    try {
      drawAndPresent();
    } catch (error) {
      frame = previous;
      target.surface = previousTarget.surface;
      target.scale = previousTarget.scale;
      target.environment.metrics = previousTarget.metrics;
      lastViewport = previousViewport;
      releaseFrame(next);
      throw error;
    }
    // presentBgra has synchronously copied `next`; no presentation still refers
    // to the old WASM allocation when it is released here.
    releaseFrame(previous);
  }

  drawAndPresent();
  const startedAt = performance.now();
  let lastSchedulerTime = startedAt;
  const observed = [];
  while (!closed && performance.now() - startedAt < durationMilliseconds) {
    if (
      exerciseProgrammaticResize &&
      !programmaticResizeRequested &&
      performance.now() - startedAt >= Math.min(350, durationMilliseconds / 3)
    ) {
      programmaticResizeRequested = true;
      currentHost().resize(384, 544);
    }
    const schedulerTime = performance.now();
    currentScheduler().advance(Math.min(250, Math.max(0, schedulerTime - lastSchedulerTime)));
    lastSchedulerTime = schedulerTime;
    let frameDue = false;
    for (const event of currentHost().poll()) {
      observed.push(event.type);
      if (event.type === "viewport") {
        viewportEvents++;
        if (
          event.pixelWidth !== currentFrame().width ||
          event.pixelHeight !== currentFrame().height ||
          event.scale !== currentFrame().scale
        )
          replaceFrame(event);
      } else if (event.type === "focus") {
        if (!event.focused) {
          currentRenderer().pointer(tree, {
            type: "cancel",
            x: 0,
            y: 0,
            pointerId: 1,
            pointerType: "mouse",
            primary: true,
          });
          currentRenderer().observeHostBlur(tree);
        }
        currentPolicy().setActive(event.focused);
        paintPending = true;
      } else if (event.type === "pointer") {
        nativePointerEvents++;
        currentRenderer().pointer(tree, {
          type: event.phase,
          x: event.x,
          y: event.y,
          pointerId: 1,
          button: semanticMouseButton(event.button),
          pointerType: "mouse",
          primary: true,
          modifiers: modifiers(event.modifiers),
          ...(event.phase === "down" ? { streamCapture: "refused" } : {}),
        });
        paintPending = true;
      } else if (event.type === "key") {
        nativeKeyEvents++;
        currentRenderer().keySample(tree, {
          kind: event.phase,
          key: keyValue(event),
          code: `mac-key-${String(event.keyCode)}`,
          keyCode: event.keyCode,
          repeat: event.repeat,
          composing: false,
          modifiers: modifiers(event.modifiers),
        });
        paintPending = true;
      } else if (event.type === "input-loss") {
        currentRenderer().pointer(tree, {
          type: "cancel",
          x: 0,
          y: 0,
          pointerId: 1,
          pointerType: "mouse",
          primary: true,
        });
        currentRenderer().observeHostBlur(tree);
        paintPending = true;
      } else if (event.type === "close-request") {
        closeRequested = true;
        currentHost().acceptClose();
      } else if (event.type === "closed") {
        closed = true;
      } else frameDue = true;
    }
    if (frameDue && paintNeeded() && !closed) drawAndPresent();
    await Bun.sleep(8);
  }
  if (!closed) {
    const nativeViewPngPath = output.endsWith(".json")
      ? `${output.slice(0, -5)}.native-view.png`
      : `${output}.native-view.png`;
    const nativeViewPng = currentHost().captureViewPng();
    assert.ok(nativeViewPng.byteLength > 100, "Native view capture returned an empty PNG");
    const header = new DataView(
      nativeViewPng.buffer,
      nativeViewPng.byteOffset,
      nativeViewPng.byteLength,
    );
    assert.equal(header.getUint32(12), 0x49484452, "Native view capture lacks a PNG IHDR");
    await mkdir(resolve(nativeViewPngPath, ".."), { recursive: true });
    await writeFile(nativeViewPngPath, nativeViewPng);
    nativeViewEvidence = {
      path: nativeViewPngPath,
      byteLength: nativeViewPng.byteLength,
      sha256: sha256(nativeViewPng),
      pixelWidth: header.getUint32(16),
      pixelHeight: header.getUint32(20),
    };
  }
  if (!closed) currentHost().requestClose();
  const closeDeadline = performance.now() + 2_000;
  while (!closed && performance.now() < closeDeadline) {
    for (const event of currentHost().poll()) {
      observed.push(event.type);
      if (event.type === "close-request") {
        closeRequested = true;
        currentHost().acceptClose();
      } else if (event.type === "closed") closed = true;
    }
    await Bun.sleep(8);
  }
  assert.ok(closeRequested && closed, "Native Calculator did not complete close negotiation");
  assert.ok(heartbeats >= 5, "Bun timers did not advance during native Calculator presentation");
  assert.ok(presentations >= 1);
  const evidence = {
    schema: 1,
    classification: {
      appKitWindowAndCanvasKitPresentation: "native-real",
      pointerAndKeyRoute:
        nativePointerEvents || nativeKeyEvents
          ? "native-real-observed"
          : "unavailable-not-exercised",
      liveUserResizeResponsiveness: "unavailable-not-exercised",
      programmaticResizeAndBufferReallocation:
        exerciseProgrammaticResize && viewportEvents > 0 ? "native-real" : "not-exercised",
      pointerStreamCapture: "refused-pending-real-out-of-bounds-drag-proof",
      nativeViewBitmap: "native-view-cache-not-window-server-screenshot",
      windowServerScreenshot: "unavailable-screencapture-could-not-create-image-from-display",
    },
    canvasKit: {
      version: manifest.version,
      sourceCommit: manifest.sourceCommit,
      artifactHashes: manifest.sha256,
      surface: "BGRA_8888/Premul/SRGB raster-direct",
    },
    calculator: {
      mount: "apps/calc/view.ts mountCalc (unchanged production tree)",
      buttonCount,
      display: currentEngine().display.get(),
    },
    native: {
      scale: currentLastViewport().scale,
      logicalSize: [currentLastViewport().width, currentLastViewport().height],
      pixelSize: [currentFrame().width, currentFrame().height],
      presentations,
      viewportEvents,
      programmaticResizeRequested,
      pointerEvents: nativePointerEvents,
      keyEvents: nativeKeyEvents,
      heartbeats,
      closeRequested,
      closed,
      statusBeforeDispose: currentHost().status(),
      observedEventTypes: [...new Set(observed)],
      nativeViewPng: nativeViewEvidence,
    },
  };
  await mkdir(resolve(output, ".."), { recursive: true });
  await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence, null, 2));
} catch (error) {
  runFailure = error;
} finally {
  /** @param {string} owner
   * @param {()=>unknown} operation */
  const cleanup = (owner, operation) => {
    try {
      operation();
      return true;
    } catch (error) {
      cleanupFailures.push(new Error(`${owner} cleanup failed`, { cause: error }));
      return false;
    }
  };
  if (heartbeat) clearInterval(heartbeat);
  cleanup("window policy", () => policy?.dispose());
  const initializedEnvironment = environment;
  const environmentDisposed = initializedEnvironment
    ? cleanup("UI environment", () => {
        initializedEnvironment.dispose();
      })
    : false;
  if (!environmentDisposed) {
    cleanup("UI scheduler", () => scheduler?.dispose());
    cleanup("UI keyboard", () => keyboard?.dispose());
    cleanup("Skia text", () => text?.dispose());
  }
  cleanup("CanvasKit frame", () => {
    releaseFrame(frame);
  });
  frame = undefined;
  if (host) {
    cleanup("native host first dispose", () => {
      currentHost().dispose();
    });
    cleanup("native host repeated dispose", () => {
      currentHost().dispose();
    });
    cleanup("native host disposed-state check", () => {
      assert.equal(currentHost().status().disposed, true);
    });
  }
}
if (runFailure && cleanupFailures.length)
  throw new AggregateError(
    [runFailure, ...cleanupFailures],
    "Native Calc failed and cleanup also reported errors",
  );
if (runFailure) {
  // oxlint-disable-next-line typescript/only-throw-error -- Preserve the exact originally caught native failure value.
  throw runFailure;
}
if (cleanupFailures.length) throw new AggregateError(cleanupFailures, "Native Calc cleanup failed");
