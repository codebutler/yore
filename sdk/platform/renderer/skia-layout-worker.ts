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
import { SkiaText } from "./skia-text.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type LaidOutNode, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { SkiaWidgetMotion } from "./skia-widget-motion.ts";
import { diffLaidOut } from "./layout-delta.ts";
import { layoutVerifyCounts, setLayoutVerify } from "./skia-layout-verify.ts";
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
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LayoutToWorker>) => void) | null;
  postMessage(message: LayoutFromWorker): void;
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
  focusWithinVisible: false,
  focusMarkVisible: false,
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
  if (!kit) throw new Error("Layout worker drawing kit is not initialized");
  return new SkiaText(kit, fonts, { missingGlyphs: () => {} });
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
      windows.get(data.window)?.layout.dispose();
      windows.set(data.window, {
        scene: new RetainedScene(data.snapshot),
        layout: new SceneLayout(),
        motion: new SkiaWidgetMotion(),
        previous: new Map(),
        previousViewports: new Map(),
        previousGeneration: -1,
        fontRevision,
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
      return;
    }
    case "dispose": {
      windows.get(data.window)?.layout.dispose();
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
      scope.postMessage(layOut(data.window, entry, measure, data));
      return;
    }
  }
}

function layOut(
  window: WidgetId,
  entry: WindowLayout,
  measure: SkiaText,
  request: {
    readonly seq: number;
    readonly base: number;
    readonly values: LayoutRequestValues;
    readonly verify: boolean;
  },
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
  // The page's oracle switch, for this flush: its differences go back with
  // the answer and join the page's counts.
  setLayoutVerify(request.verify ? "count" : "off");
  const seen = layoutVerifyCounts();
  entry.layout.flush(entry.scene, environment);
  const verified = request.verify ? layoutVerifyCounts().first.slice(seen.first.length) : null;
  const differed = layoutVerifyCounts().mismatches - seen.mismatches;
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
    ...(verified
      ? {
          verified:
            differed > 0 && verified.length === 0
              ? [`${String(differed)} difference(s) in a layout worker`]
              : verified,
        }
      : {}),
    ...delta,
  };
}
