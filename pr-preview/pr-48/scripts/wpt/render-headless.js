// render-headless — turn a box tree into a pixel buffer, running
// entirely in bun (no DOM, no browser).
//
// CanvasKit-wasm is loaded from the raw npm package (not from our
// vendored bundle: `vendor/build.sh` builds `--target=browser`, which
// strips the emscripten Node loader, so the bundle can't initialize
// in bun). We assign the loaded CanvasKit to `globalThis.__pcuiCanvasKit`
// before importing any pc-ui-canvas module so its `initSkia`/`getCanvasKit`
// pick it up instead of trying to dynamic-import the browser bundle.
//
// Inputs:
//   { tree, viewport: { w, h } }   — output of buildBoxTree
//   opts:
//     background?: [r,g,b,a]       — clear color (default white)
//     encodePng?: boolean          — also encode + return PNG bytes
//
// Output:
//   { pixels: Uint8Array, w, h, png?: Uint8Array }
//   `pixels` is RGBA8888, row-major, length === w * h * 4.

import CanvasKitInit from "canvaskit-wasm";

// Idempotent CK loader + global injection. Must run before the first
// pc-ui-canvas import so skia.js sees `globalThis.__pcuiCanvasKit`.
// Exported so callers that touch image-cache / svg-icon-cache (which
// transitively call initSkia) can prime CK before the first call.
let _ckPromise = null;
export async function ensureCK() {
  if (_ckPromise) return _ckPromise;
  _ckPromise = (async () => {
    const ck = await CanvasKitInit({});
    globalThis.__pcuiCanvasKit = ck;
    return ck;
  })();
  return _ckPromise;
}

// Lazy-import the pc-ui-canvas modules AFTER CK is injected. The
// loader-promise is captured in a singleton so concurrent first calls
// (e.g. a worker pool firing 6+ renders in parallel) all await the
// SAME pending load — without that, a `if (_modules) ... await
// Promise.all([...])` shape races to import both yoga's wasm and
// CanvasKit twice, and the second initialization can clobber the
// first's exports (`Yoga.Node` came back undefined in one of every two
// concurrent renders).
let _modulesPromise = null;
function loadRenderer() {
  if (!_modulesPromise) {
    _modulesPromise = (async () => {
      const ck = await ensureCK();
      const [layoutMod, paintMod, yogaMod, skiaMod] = await Promise.all([
        import("../../js/lib/pc-ui-canvas/layout.js"),
        import("../../js/lib/pc-ui-canvas/paint.js"),
        import("../../js/lib/pc-ui-canvas/yoga-bind.js"),
        import("../../js/lib/pc-ui-canvas/skia.js"),
      ]);
      // WPT's pixel-predictable test font. Many test+reference pairs use
      // it via `<link href="/fonts/ahem.css">` (we don't fetch that — we
      // register the family directly so any `font-family: Ahem` rule
      // resolves against this typeface). The Skia font registry is keyed
      // by family name, so this is idempotent.
      await skiaMod.loadFont("Ahem", new URL("../../vendor/canvaskit/fonts/Ahem.ttf", import.meta.url).href);
      return { ck, layout: layoutMod.layout, paintTree: paintMod.paintTree, yoga: yogaMod };
    })();
  }
  return _modulesPromise;
}

// Expose the prime-step so callers (the worker-pooled discover script)
// can drain the load on a single thread before spawning concurrent
// renders. Avoids the race above by making sure every worker sees the
// same already-resolved promise.
export async function ensureRenderer() {
  await loadRenderer();
}

// Convert { style, children, text? } → renderer node (with Yoga wired up).
function buildNode(spec, yoga) {
  const node = {
    type: "box",
    props: { style: spec.style || {} },
    children: [],
    _parent: null,
    yoga: yoga.createYogaNode("box"),
    x: 0,
    y: 0,
    w: 0,
    h: 0,
  };
  // Set text BEFORE applyYogaProp("style") so updateMeasure sees it
  // and installs the text measure-func on the yoga node.
  if (spec.text != null) node.props.text = spec.text;
  yoga.applyYogaProp(node, "style", node.props.style);
  for (const childSpec of spec.children || []) {
    const child = buildNode(childSpec, yoga);
    child._parent = node;
    node.children.push(child);
    yoga.attachYogaChild(node, child, node.children.length - 1);
  }
  yoga.inferGridRows(node);
  return node;
}

export async function renderBoxTree(input, opts = {}) {
  const { tree, viewport, viewportBackground } = input;
  const { ck, layout, paintTree, yoga } = await loadRenderer();
  const w = viewport.w;
  const h = viewport.h;
  const surface = ck.MakeSurface(w, h);
  if (!surface) throw new Error("MakeSurface returned null");
  const skCanvas = surface.getCanvas();

  // Clear to caller-provided background (default white).
  const bg = opts.background || [1, 1, 1, 1];
  const bgPaint = new ck.Paint();
  bgPaint.setColor(ck.Color4f(bg[0], bg[1], bg[2], bg[3]));
  bgPaint.setStyle(ck.PaintStyle.Fill);
  skCanvas.drawRect(ck.LTRBRect(0, 0, w, h), bgPaint);
  bgPaint.delete();

  // Synthetic root mirrors what defineApp builds at runtime:
  //   root  (type=root, no yoga)
  //    └── viewport box (flex column, fills w×h)
  //         └── … the test's boxes
  // (Chrome's UA-default `body { margin: 8px }` is zeroed out by the
  // NORMALIZE_CSS the discovery harness injects before screenshot, so
  // the baselines have content starting at (0, 0). We don't pad here.)
  // CSS root-element background propagation (CSS-backgrounds-3 §2.11.2):
  // the <html> background (or <body>'s if html has none) paints the
  // canvas. The adapter extracts it onto input.viewportBackground.
  //
  // Layout: only `display: flex` / `display: grid` are supported. Plain
  // `<div>` (default block) renders as flex-column via the synthetic
  // viewport. `display: inline*` is rejected by the adapter, so no
  // inline-formatting emulation here.
  const viewportStyle = { display: "flex", flexDirection: "column" };
  if (viewportBackground) {
    if (viewportBackground.color != null) viewportStyle.backgroundColor = viewportBackground.color;
    if (viewportBackground.image != null) viewportStyle.backgroundImage = viewportBackground.image;
  }
  const rootNode = { type: "root", props: {}, children: [], _parent: null, yoga: null };
  const viewportBox = buildNode(
    { style: viewportStyle, children: tree.children || [] },
    yoga,
  );
  viewportBox._parent = rootNode;
  rootNode.children.push(viewportBox);

  layout(viewportBox, { x: 0, y: 0, w, h });
  // `baseUrl` resolves CSS url(...) refs (background-image, etc.)
  // — paint.js loads the image, caches it, and re-renders on arrival.
  // Synchronously-rendered tests need the image already in cache; the
  // WPT runner pre-warms via `loadImage` before calling renderBoxTree.
  paintTree(skCanvas, rootNode, w, h, opts.baseUrl || null);
  surface.flush();

  const img = surface.makeImageSnapshot();
  // Read raw pixels: RGBA8888 row-major, w*h*4 bytes.
  const imageInfo = {
    width: w,
    height: h,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  const pixels = img.readPixels(0, 0, imageInfo);
  const out = { pixels: new Uint8Array(pixels), w, h };
  if (opts.encodePng) out.png = img.encodeToBytes();
  img.delete();

  yoga.freeYogaTree(viewportBox);
  surface.delete();
  return out;
}

// Strict pixel-equal check. Returns:
//   { equal: bool, diffPixels: number, totalPixels: number, maxDelta: number }
// A pixel "differs" when any channel differs by more than `tolerance`
// (default 0 — exact match). For our use case we render both sides
// through the same pipeline, so identical pixels are expected when
// the test+reference describe the same visual.
export function diffPixels(a, b, tolerance = 0) {
  if (a.w !== b.w || a.h !== b.h) {
    return { equal: false, diffPixels: -1, totalPixels: -1, maxDelta: -1, reason: "dim mismatch" };
  }
  const len = a.pixels.length;
  let diff = 0;
  let maxDelta = 0;
  for (let i = 0; i < len; i += 4) {
    const dr = Math.abs(a.pixels[i] - b.pixels[i]);
    const dg = Math.abs(a.pixels[i + 1] - b.pixels[i + 1]);
    const db = Math.abs(a.pixels[i + 2] - b.pixels[i + 2]);
    const da = Math.abs(a.pixels[i + 3] - b.pixels[i + 3]);
    const d = Math.max(dr, dg, db, da);
    if (d > maxDelta) maxDelta = d;
    if (d > tolerance) diff++;
  }
  const total = (a.w * a.h);
  return {
    equal: diff === 0,
    diffPixels: diff,
    totalPixels: total,
    maxDelta,
  };
}
