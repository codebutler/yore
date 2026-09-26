#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Engine } from "../../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../apps/calc/view.ts";
import { Window } from "../../sdk/gui/internal/widgets/window.ts";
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
  else throw new Error(`Unknown or incomplete option: ${args[index]}`);
}
assert.ok(Number.isFinite(durationMilliseconds) && durationMilliseconds >= 250);
assert.equal(typeof window, "undefined");
assert.equal(typeof document, "undefined");

const manifestPath = resolve(repository, "vendor/canvaskit/manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
assert.equal(manifest.version, "0.42.0", "M1 must use the repository's reviewed CanvasKit pin");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
for (const [name, expected] of Object.entries(manifest.sha256)) {
  const actual = sha256(await readFile(resolve(repository, "vendor/canvaskit", name)));
  assert.equal(actual, expected, `CanvasKit artifact hash mismatch: ${name}`);
}

let host;
let heartbeat;
let kit;
let text;
let scheduler;
let keyboard;
let renderer;
let root;
let tree;
let engine;
let environment;
let policy;
let frame;
let closed = false;
let closeRequested = false;
let heartbeats = 0;
let nativePointerEvents = 0;
let nativeKeyEvents = 0;
let viewportEvents = 0;
let presentations = 0;
let programmaticResizeRequested = false;
let lastViewport;
let paintPending = true;
let releaseFrame = () => {};
let nativeViewEvidence;
let runFailure;
const cleanupFailures = [];

function pollUntilViewport() {
  const deadline = performance.now() + 2_000;
  return (async () => {
    while (performance.now() < deadline) {
      for (const event of host.poll()) if (event.type === "viewport") return event;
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
  const addon = require(addonPath);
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
      Object.values(CORE_FONT_FACES).map(async (asset) => [
        asset.id,
        new Uint8Array(await readFile(resolve(repository, asset.path))).buffer,
      ]),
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

  function allocateFrame(viewport) {
    const width = Math.round(viewport.pixelWidth);
    const height = Math.round(viewport.pixelHeight);
    assert.ok(Number.isSafeInteger(width) && width > 0);
    assert.ok(Number.isSafeInteger(height) && height > 0);
    const rowBytes = width * 4;
    assert.ok(Number.isSafeInteger(rowBytes) && Number.isSafeInteger(rowBytes * height));
    const pixels = kit.Malloc(Uint8Array, rowBytes * height);
    const surface = kit.MakeRasterDirectSurface(
      {
        width,
        height,
        colorType: kit.ColorType.BGRA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      pixels,
      rowBytes,
    );
    if (!surface) {
      kit.Free(pixels);
      throw new Error("CanvasKit BGRA raster-direct surface allocation failed");
    }
    return { width, height, rowBytes, pixels, surface, scale: viewport.scale };
  }

  releaseFrame = (value) => {
    if (!value) return;
    value.surface.dispose();
    kit.Free(value.pixels);
  };

  frame = allocateFrame(initialViewport);
  lastViewport = initialViewport;
  scheduler = new ManualUiScheduler();
  keyboard = new UiKeyboard();
  renderer = new SkiaWidgetRenderer();
  root = new Window({ frame: CALC_FRAME_OPTIONS });
  const palette = themePalette("light", "blue");
  const metrics = (viewport) => ({
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    containingWidth: viewport.width,
    containingHeight: viewport.height,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  });
  const target = {
    kit,
    surface: frame.surface,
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
          width: lastViewport.width,
          height: lastViewport.height,
          scale: lastViewport.scale,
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
      fonts: { ready: async (roles) => requireNativeFontRoles(fonts, roles) },
    },
    (widget, owner) => widget.mount(renderer, target, owner),
    () => {
      scheduler.dispose();
      keyboard.dispose();
      text.dispose();
    },
  );
  await environment.services.fonts.ready(["ui", "mono", "display"]);
  environment.mount(root);
  policy = new SingleWindowPolicy(root);
  policy.restore();
  engine = new Engine();
  mountCalc(root, engine);
  root.selectInputLead(true);
  root.flush();
  tree = renderer.tree(root.frameId());
  let buttonCount = 0;
  tree.scene.walk((node) => {
    if (node.kind === "button") buttonCount++;
  });
  assert.equal(buttonCount, 19, "The unchanged production Calculator tree must contain 19 buttons");

  function drawAndPresent() {
    root.flush();
    tree.flush();
    renderer.draw(tree);
    // CanvasKit may grow its WASM memory during draw. Never retain this view;
    // reacquire it only after flush and pass it to a synchronous-copy operation.
    const pixels = frame.pixels.toTypedArray();
    host.presentBgra(pixels, frame.width, frame.height, frame.rowBytes);
    presentations++;
    paintPending = false;
  }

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
      host.resize(384, 544);
    }
    const schedulerTime = performance.now();
    scheduler.advance(Math.min(250, Math.max(0, schedulerTime - lastSchedulerTime)));
    lastSchedulerTime = schedulerTime;
    let frameDue = false;
    for (const event of host.poll()) {
      observed.push(event.type);
      if (event.type === "viewport") {
        viewportEvents++;
        if (
          event.pixelWidth !== frame.width ||
          event.pixelHeight !== frame.height ||
          event.scale !== frame.scale
        )
          replaceFrame(event);
      } else if (event.type === "focus") {
        if (!event.focused) {
          renderer.pointer(tree, {
            type: "cancel",
            x: 0,
            y: 0,
            pointerId: 1,
            pointerType: "mouse",
            primary: true,
          });
          renderer.observeHostBlur(tree);
        }
        policy.setActive(event.focused);
        paintPending = true;
      } else if (event.type === "pointer") {
        nativePointerEvents++;
        renderer.pointer(tree, {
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
        renderer.keySample(tree, {
          kind: event.phase,
          key: keyValue(event),
          code: `mac-key-${event.keyCode}`,
          keyCode: event.keyCode,
          repeat: event.repeat,
          composing: false,
          modifiers: modifiers(event.modifiers),
        });
        paintPending = true;
      } else if (event.type === "input-loss") {
        renderer.pointer(tree, {
          type: "cancel",
          x: 0,
          y: 0,
          pointerId: 1,
          pointerType: "mouse",
          primary: true,
        });
        renderer.observeHostBlur(tree);
        paintPending = true;
      } else if (event.type === "close-request") {
        closeRequested = true;
        host.acceptClose();
      } else if (event.type === "closed") {
        closed = true;
      } else if (event.type === "frame-due") frameDue = true;
    }
    if (frameDue && paintPending && !closed) drawAndPresent();
    await Bun.sleep(8);
  }
  if (!closed) {
    const nativeViewPngPath = output.endsWith(".json")
      ? `${output.slice(0, -5)}.native-view.png`
      : `${output}.native-view.png`;
    const nativeViewPng = host.captureViewPng();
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
  if (!closed) host.requestClose();
  const closeDeadline = performance.now() + 2_000;
  while (!closed && performance.now() < closeDeadline) {
    for (const event of host.poll()) {
      observed.push(event.type);
      if (event.type === "close-request") {
        closeRequested = true;
        host.acceptClose();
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
      display: engine.display.get(),
    },
    native: {
      scale: lastViewport.scale,
      logicalSize: [lastViewport.width, lastViewport.height],
      pixelSize: [frame.width, frame.height],
      presentations,
      viewportEvents,
      programmaticResizeRequested,
      pointerEvents: nativePointerEvents,
      keyEvents: nativeKeyEvents,
      heartbeats,
      closeRequested,
      closed,
      statusBeforeDispose: host.status(),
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
  const environmentDisposed = environment
    ? cleanup("UI environment", () => environment.dispose())
    : false;
  if (!environmentDisposed) {
    cleanup("UI scheduler", () => scheduler?.dispose());
    cleanup("UI keyboard", () => keyboard?.dispose());
    cleanup("Skia text", () => text?.dispose());
  }
  cleanup("CanvasKit frame", () => releaseFrame(frame));
  frame = undefined;
  if (host) {
    cleanup("native host first dispose", () => host.dispose());
    cleanup("native host repeated dispose", () => host.dispose());
    cleanup("native host disposed-state check", () => assert.equal(host.status().disposed, true));
  }
}
if (runFailure && cleanupFailures.length)
  throw new AggregateError(
    [runFailure, ...cleanupFailures],
    "Native Calc failed and cleanup also reported errors",
  );
if (runFailure) throw runFailure;
if (cleanupFailures.length) throw new AggregateError(cleanupFailures, "Native Calc cleanup failed");
