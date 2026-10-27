// Scene layout in a worker (#1974): the worker's half.
//
// Per window: a replica RetainedScene fed by the main scene's patch
// batches, its SceneLayout and its widget motion. One SkiaText per worker,
// on this worker's own CanvasKit and the main thread's font bytes. Text is
// measured exactly here: a worker has no module worker factory, so SkiaText
// runs without the main thread's deferred-estimate path, and a long
// paragraph blocks this thread, not the desktop.
//
// Layout runs with every scroll offset at zero (layout-delta.ts), and each
// answer is the difference from the layout this window's previous answer
// carried, so a hover sends a handful of nodes.
import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";
import { offscreenSurfaces } from "../drawing/canvaskit-surface.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaPainter } from "./skia-painter.ts";
import { SkiaImages } from "./skia-images.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type LaidOutNode, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { SkiaWidgetMotion } from "./skia-widget-motion.ts";
import { diffLaidOut } from "./layout-delta.ts";
import type { WidgetPaintContext } from "./widget-defaults.ts";
import type {
  LayoutDeltaMessage,
  LayoutFonts,
  LayoutFromWorker,
  LayoutRequestValues,
  LayoutToWorker,
} from "./skia-layout-thread.ts";
import type { Rect, WidgetId } from "./types.ts";

interface WindowLayout {
  readonly scene: RetainedScene;
  readonly layout: SceneLayout;
  readonly motion: SkiaWidgetMotion;
  /** The output of the last answer, and its generation (its request's seq). */
  previous: Map<WidgetId, LaidOutNode>;
  previousViewports: Map<WidgetId, Rect>;
  previousGeneration: number;
  fontRevision: number;
  picture: WindowPicture | null;
  pictureSeq: number;
  lastValues: LayoutRequestValues | null;
}

interface WindowPicture {
  canvas: OffscreenCanvas;
  surface: NonNullable<ReturnType<ReturnType<typeof offscreenSurfaces>>>;
  painter: SkiaPainter;
  images: SkiaImages;
  masks: SkiaImages;
  imageSources: Map<WidgetId, string>;
  maskSources: Map<WidgetId, string>;
  width: number;
  height: number;
  palette: LayoutRequestValues["motion"]["palette"];
  mode: LayoutRequestValues["motion"]["mode"];
  reduced: boolean;
  scale: number;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LayoutToWorker>) => void) | null;
  postMessage(message: LayoutFromWorker, transfer?: Transferable[]): void;
};
const windows = new Map<WidgetId, WindowLayout>();
let text: SkiaText | null = null;
let ready: Promise<SkiaText> | null = null;
let fontRevision = 0;
let kit: Awaited<ReturnType<typeof loadDrawingKit>> | null = null;
/** Messages are handled one at a time, in order: a layout must not start
 *  before the fonts or patches posted ahead of it are in. */
let chain: Promise<void> = Promise.resolve();

const NO_INTERACTION: WidgetPaintContext = Object.freeze({
  hovered: false,
  parentHovered: false,
  pressed: false,
  focused: false,
  focusVisible: false,
  focusWithin: false,
});

scope.onmessage = ({ data }) => {
  chain = chain
    .then(() => handle(data))
    .catch((error: unknown) => {
      const window = "window" in data ? data.window : undefined;
      if (window !== undefined) windows.get(window)?.layout.dispose();
      if (window !== undefined) windows.delete(window);
      scope.postMessage({
        type: "error",
        ...(window !== undefined ? { window } : {}),
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
    });
};
scope.postMessage({ type: "loaded" });

function makeText(fonts: LayoutFonts): SkiaText {
  // Missing glyphs are the main thread's to fetch: it paints the same text
  // with its own SkiaText, whose sink fires there.
  return new SkiaText(kit!, fonts, { missingGlyphs: () => {} });
}

async function handle(data: LayoutToWorker): Promise<void> {
  switch (data.type) {
    case "init": {
      const started = performance.now();
      fontRevision = data.fontRevision;
      ready = (async () => {
        kit = await loadDrawingKit({
          root: data.root,
          ...(data.kitModule ? { kitModule: data.kitModule } : {}),
        });
        const kitMs = performance.now() - started;
        text = makeText(data.fonts);
        scope.postMessage({ type: "ready", kitMs, fontsMs: performance.now() - started - kitMs });
        return text;
      })();
      await ready;
      return;
    }
    case "fonts": {
      await ready;
      text?.dispose();
      text = makeText(data.fonts);
      fontRevision = data.fontRevision;
      return;
    }
    case "mount": {
      disposeWindow(windows.get(data.window));
      windows.set(data.window, {
        scene: new RetainedScene(data.snapshot),
        layout: new SceneLayout(),
        motion: new SkiaWidgetMotion(),
        previous: new Map(),
        previousViewports: new Map(),
        previousGeneration: -1,
        fontRevision,
        picture: null,
        pictureSeq: 0,
        lastValues: null,
      });
      return;
    }
    case "patches": {
      const entry = windows.get(data.window);
      if (!entry) return;
      // The main scene keeps released nodes this replica never had; a
      // state patch to one of them is skipped. A node rejoins only through
      // a `children` snapshot, which carries its whole state.
      for (const patch of data.batch) {
        if (patch.type !== "children" && patch.type !== "dispose" && !entry.scene.has(patch.id))
          continue;
        entry.scene.apply([patch]);
      }
      if (entry.lastValues?.picture && entry.layout.has(entry.scene.rootId))
        await paintWindow(data.window, entry, text!, {
          seq: ++entry.pictureSeq,
          values: entry.lastValues,
        });
      return;
    }
    case "dispose": {
      disposeWindow(windows.get(data.window));
      windows.delete(data.window);
      return;
    }
    case "layout": {
      await ready;
      // The current measurer: a `fonts` message replaces (and disposes) the
      // one `init` made.
      const measure = text;
      const entry = windows.get(data.window);
      if (!entry || !measure) return;
      entry.lastValues = data.values;
      scope.postMessage(layOut(data.window, entry, measure, data));
      if (data.values.picture)
        await paintWindow(data.window, entry, measure, {
          seq: ++entry.pictureSeq,
          values: data.values,
        });
      return;
    }
  }
}

function disposeWindow(entry: WindowLayout | undefined): void {
  entry?.layout.dispose();
  const picture = entry?.picture;
  picture?.surface?.dispose();
  picture?.images.dispose();
  picture?.masks.dispose();
  picture?.painter.dispose();
}

async function readPictureAsset(source: string, signal: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(new URL(source, self.location.origin + "/"), { signal });
  if (!response.ok) throw new Error(`Worker picture asset ${response.status}: ${source}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function rasterizePictureSvg(bytes: Uint8Array): Promise<{
  width: number;
  height: number;
  data: Uint8ClampedArray;
}> {
  // Diagnostic Glyphs prototype: its icon catalog consists almost entirely
  // of simple filled SVG paths. CanvasKit's browser build lacks SkSVG, and
  // createImageBitmap(SVG) is unsupported in a Chrome worker.
  const source = new TextDecoder().decode(bytes);
  const width = Number(/\bwidth="(\d+)"/.exec(source)?.[1] ?? 24);
  const height = Number(/\bheight="(\d+)"/.exec(source)?.[1] ?? 24);
  if (width < 1 || height < 1 || width > 256 || height > 256)
    throw new Error("Unsupported worker picture SVG dimensions");
  const surface = kit!.MakeSurface(width, height);
  if (!surface) throw new Error("Worker SVG surface unavailable");
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit!.TRANSPARENT);
    const paint = new kit!.Paint();
    paint.setColor(kit!.Color(0, 0, 0, 1));
    try {
      for (const match of source.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*>/g)) {
        const path = kit!.Path.MakeFromSVGString(match[1]!);
        if (!path) throw new Error("Unsupported worker picture SVG path");
        try {
          canvas.drawPath(path, paint);
        } finally {
          path.delete();
        }
      }
    } finally {
      paint.delete();
    }
    const data = canvas.readPixels(0, 0, {
      width,
      height,
      alphaType: kit!.AlphaType.Unpremul,
      colorType: kit!.ColorType.RGBA_8888,
      colorSpace: kit!.ColorSpace.SRGB,
    });
    if (!data) throw new Error("Worker SVG pixels unavailable");
    return { width, height, data: new Uint8ClampedArray(data) };
  } finally {
    surface.dispose();
  }
}

async function paintWindow(
  window: WidgetId,
  entry: WindowLayout,
  measure: SkiaText,
  request: { readonly seq: number; readonly values: LayoutRequestValues },
): Promise<void> {
  const started = performance.now();
  const root = entry.layout.get(entry.scene.rootId).rect;
  const scale = request.values.picture!.scale;
  const width = Math.max(
    1,
    Math.ceil((root.right + 16) * scale) - Math.floor((root.left - 16) * scale),
  );
  const height = Math.max(
    1,
    Math.ceil((root.bottom + 16) * scale) - Math.floor((root.top - 16) * scale),
  );
  const origin = {
    left: Math.floor((root.left - 16) * scale) / scale,
    top: Math.floor((root.top - 16) * scale) / scale,
  };
  let picture = entry.picture;
  if (!picture || picture.width !== width || picture.height !== height) {
    if (picture) {
      picture.surface?.dispose();
      picture.images.dispose();
      picture.masks.dispose();
      picture.painter.dispose();
    }
    const canvas = new OffscreenCanvas(width, height);
    const surface = offscreenSurfaces(kit!, canvas)(width, height);
    if (!surface) throw new Error("Worker picture surface unavailable");
    const images = new SkiaImages(kit!, readPictureAsset, undefined, rasterizePictureSvg);
    const masks = new SkiaImages(kit!, readPictureAsset, undefined, rasterizePictureSvg);
    picture = {
      canvas,
      surface,
      images,
      masks,
      painter: null as unknown as SkiaPainter,
      imageSources: new Map(),
      maskSources: new Map(),
      width,
      height,
      palette: request.values.motion.palette,
      mode: request.values.motion.mode,
      reduced: request.values.motion.reduced,
      scale,
    };
    const state = picture;
    state.painter = new SkiaPainter(
      kit!,
      measure,
      () => state.palette,
      images,
      () => state.mode,
      () => performance.now(),
      () => state.reduced,
      () => state.scale,
      undefined,
      readPictureAsset,
    );
    state.painter.maskImage = (id) => masks.get(id);
    entry.picture = state;
  }
  picture.palette = request.values.motion.palette;
  picture.mode = request.values.motion.mode;
  picture.reduced = request.values.motion.reduced;
  const jobs: Promise<unknown>[] = [];
  const seenImages = new Set<WidgetId>();
  const seenMasks = new Set<WidgetId>();
  entry.scene.walk((node) => {
    const image = node.kind === "image" ? node.state.content.imageSource : undefined;
    if (image) {
      seenImages.add(node.id);
      if (picture!.imageSources.get(node.id) !== image) {
        picture!.imageSources.set(node.id, image);
        jobs.push(picture!.images.set(node.id, image));
      }
    }
    const mask = node.state.paint.maskImage;
    if (mask) {
      seenMasks.add(node.id);
      if (picture!.maskSources.get(node.id) !== mask) {
        picture!.maskSources.set(node.id, mask);
        jobs.push(picture!.masks.set(node.id, mask));
      }
    }
  });
  for (const id of picture.imageSources.keys())
    if (!seenImages.has(id)) {
      picture.imageSources.delete(id);
      picture.images.delete(id);
    }
  for (const id of picture.maskSources.keys())
    if (!seenMasks.has(id)) {
      picture.maskSources.delete(id);
      picture.masks.delete(id);
    }
  const results = await Promise.all(jobs);
  const assetsFailed = results.filter(
    (result) => (result as { state?: string }).state === "error",
  ).length;
  const firstAssetError = results.find(
    (result) => (result as { state?: string }).state === "error",
  ) as { error?: unknown } | undefined;
  const target = picture.surface.getCanvas();
  target.clear(kit!.TRANSPARENT);
  target.save();
  try {
    target.scale(scale, scale);
    target.translate(-origin.left, -origin.top);
    picture.painter.paint(target, entry.scene, entry.layout);
  } finally {
    target.restore();
  }
  picture.surface.flush();
  const bitmap = picture.canvas.transferToImageBitmap();
  scope.postMessage(
    {
      type: "picture",
      window,
      seq: request.seq,
      bitmap,
      origin,
      scale,
      paintMs: performance.now() - started,
      masks: picture.masks.nativeImages,
      assetsFailed,
      ...(firstAssetError ? { firstAssetError: String(firstAssetError.error) } : {}),
    },
    [bitmap],
  );
}

function layOut(
  window: WidgetId,
  entry: WindowLayout,
  measure: SkiaText,
  request: { readonly seq: number; readonly base: number; readonly values: LayoutRequestValues },
): LayoutDeltaMessage {
  const started = performance.now();
  const { values } = request;
  if (entry.fontRevision !== fontRevision) {
    entry.layout.invalidateTextMeasurements();
    entry.fontRevision = fontRevision;
  }
  const interaction = new Map(values.interaction);
  const extents = new Map(values.scrollExtents);
  const images = new Map(values.imageSizes);
  const motion = values.motion;
  const environment: SceneLayoutEnvironment = {
    metrics: values.metrics,
    typography: values.typography,
    ...values.frame,
    // The same presentation as SkiaTree's main-thread flush.
    present: (id, layout, paint) => {
      const hasMotion = !!paint.motion || entry.motion.active;
      const reduced = hasMotion ? motion.reduced : false;
      return entry.motion.present(
        id,
        layout,
        paint,
        hasMotion && !reduced ? motion.now : 0,
        reduced,
        () => motion.palette,
        () => motion.mode,
      );
    },
    motionActive: () => entry.motion.active,
    scrollExtent: (id) => extents.get(id),
    imageSize: (id) => images.get(id),
    interaction: (id) => interaction.get(id) ?? NO_INTERACTION,
    // Every other node is at rest and measures nothing from outside: a
    // flush visits only what changed (#2014).
    changes: {
      unrested: new Set(interaction.keys()),
      measuredOutside: new Set([...extents.keys(), ...images.keys()]),
      inputs: [values.scrollExtents, values.imageSizes],
    },
    measureText: (value, style, width, styled, wrap) =>
      measure.measure(value, style, width, styled ? { state: styled } : null, wrap),
    intrinsicText: (value, style, styled) =>
      measure.intrinsic(value, style, styled ? { state: styled } : null),
    inlineParagraph: (value, style, width, styled, requests) => {
      const paragraph = measure.editingLayout(value, style, width, undefined, styled);
      try {
        // As SkiaTree's main-thread flush: a run's boxes stop at each line's
        // last visible character.
        const lines = paragraph.getLineMetrics();
        return {
          height: paragraph.height,
          ranges: requests.map(({ start, end }) => {
            const visible = lines.flatMap((line) => {
              const from = Math.max(start, line.startIndex);
              const to = Math.min(end, line.endExcludingWhitespaces);
              return to > from ? paragraph.ranges(from, to) : [];
            });
            return visible.length ? visible : paragraph.ranges(start, end);
          }),
          placeholders: paragraph.placeholders(),
        };
      } finally {
        paragraph.dispose();
      }
    },
  };
  entry.layout.flush(entry.scene, environment);
  const layoutMs = performance.now() - started;
  const next = new Map<WidgetId, LaidOutNode>();
  const viewports = new Map<WidgetId, Rect>();
  entry.scene.walk((node) => {
    if (!entry.layout.has(node.id)) return;
    next.set(node.id, entry.layout.get(node.id));
    if (node.kind === "window-body") {
      try {
        viewports.set(node.id, entry.layout.windowBodyViewport(node.id));
      } catch {
        // A body that is not its window's frame body has no viewport.
      }
    }
  });
  // Diff against the previous answer only when main holds it; otherwise
  // (main laid out on its own, or dropped an answer) send every node.
  const full = request.base !== entry.previousGeneration;
  const delta = full
    ? diffLaidOut(new Map(), next, new Map(), viewports)
    : diffLaidOut(entry.previous, next, entry.previousViewports, viewports);
  entry.previous = next;
  entry.previousViewports = viewports;
  entry.previousGeneration = request.seq;
  return {
    type: "laid-out",
    window,
    seq: request.seq,
    base: request.base,
    full,
    passes: entry.layout.lastFlushPasses,
    motionActive: entry.motion.active,
    layoutMs,
    diffMs: performance.now() - started - layoutMs,
    ...delta,
  };
}
