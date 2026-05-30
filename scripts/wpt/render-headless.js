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

// Lazy-import the pc-ui-canvas modules AFTER CK is injected. Captured
// in a singleton so repeated renders don't re-import.
let _modules = null;
async function loadRenderer() {
  if (_modules) return _modules;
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
  _modules = { ck, layout: layoutMod.layout, paintTree: paintMod.paintTree, yoga: yogaMod };
  return _modules;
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
  // Layout direction: when EVERY top-level child of <body> is an
  // inline-level box (display: inline / inline-block / inline-flex /
  // etc.), the body lays them out as an inline formatting context —
  // i.e. row, with wrap, left-to-right. We approximate that with a
  // row+wrap flex container at the viewport level. Tests with
  // block-level children keep the default column flow.
  const allInline = (tree.children || []).length > 0 &&
    (tree.children || []).every(isInlineDisplay);
  const viewportStyle = allInline
    ? { display: "flex", flexDirection: "row", flexWrap: "wrap", alignContent: "flex-start" }
    : { display: "flex", flexDirection: "column" };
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

// True when a box-tree node's `display` resolves to an inline-level
// kind (inline, inline-block, inline-flex, inline-grid). lightningcss
// types it as either { type: "keyword", value: "inline-..." } or
// { type: "pair", outside: "inline", inside: { type: ... } }.
// Synthetic <br>-as-wrap nodes participate in inline contexts too — we
// flag them so the all-inline check still sees them as inline-y.
function isInlineDisplay(node) {
  if (node?._forceWrap) return true;
  const d = node?.style?.display;
  if (!d) return false;
  if (typeof d === "string") return d.startsWith("inline");
  if (typeof d === "object") {
    if (d.type === "keyword") return typeof d.value === "string" && d.value.startsWith("inline");
    if (d.type === "pair") return d.outside === "inline";
  }
  return false;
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
