import { required as requirePresent } from "../../sdk/std/testing/required.ts";
// Diagnostic cold-open capture. Use a fresh page and the same warm network
// state for both arms; enable yore.skia.iconCacheDebug before booting.
import { SkiaMasks } from "../../sdk/platform/renderer/skia-masks.ts";
import { skiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";
import { canvasPresentationInfo } from "../../sdk/platform/renderer/dom/canvas-presentation.ts";
let capturing = false;

export async function captureMaskPopulation(open: () => Promise<unknown>, settleMs = 4000) {
  if (capturing) throw new Error("Mask population capture already active");
  if (document.visibilityState !== "visible") throw new Error("Capture requires a visible page");
  if (!Number.isFinite(settleMs) || settleMs < 0 || settleMs > 10000)
    throw new Error("Invalid settle duration");
  const presentations = Array.from(document.querySelectorAll("canvas")).flatMap((canvas) => {
    const info = canvasPresentationInfo(canvas);
    return info ? [info] : [];
  });
  capturing = true;
  const wasEnabled = skiaFrameProfiler.enabled;
  // Originals retain call(this,...) receivers and are restored in finally.
  // oxlint-disable-next-line typescript/unbound-method
  const set = SkiaMasks.prototype.set;
  // oxlint-disable-next-line typescript/unbound-method
  const draw = SkiaMasks.prototype.draw;
  const requests: {
    id: number;
    source: string;
    start: number;
    ready?: number;
    state?: string;
    draws: number[];
    visible: boolean;
  }[] = [];
  const observations = { overflow: false };
  const owners = new WeakMap<object, Map<number, (typeof requests)[number]>>();
  let cache: SkiaMasks["cache"] | undefined;
  const samples: {
    at: number;
    ready: number;
    pending: number;
    atlasJobs: number;
    stats: SkiaMasks["cache"]["stats"];
  }[] = [];
  const tasks: { start: number; duration: number }[] = [];
  const start = performance.now();
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (e.startTime >= start && tasks.length < 1000)
        tasks.push({ start: e.startTime - start, duration: e.duration });
  });
  observer.observe({ type: "longtask" });
  SkiaMasks.prototype.set = async function (id, source) {
    if (typeof id !== "number") return set.call(this, id, source);
    cache = this.cache;
    if (requests.length >= 10000) {
      observations.overflow = true;
      return set.call(this, id, source);
    }
    const request: (typeof requests)[number] = {
      id,
      source,
      start: performance.now() - start,
      visible: false,
      draws: [],
    };
    requests.push(request);
    let map = owners.get(this);
    if (!map) owners.set(this, (map = new Map<number, (typeof requests)[number]>()));
    map.set(id, request);
    const result = await set.call(this, id, source);
    request.ready = performance.now() - start;
    request.state = result.state;
    return result;
  };
  const rect = new Float32Array(4);
  SkiaMasks.prototype.draw = function (id, canvas, box, color) {
    const request = typeof id === "number" ? owners.get(this)?.get(id) : undefined;
    if (!request) {
      draw.call(this, id, canvas, box, color);
      return;
    }
    rect.set([box.left, box.top, box.right, box.bottom]);
    const visible = !canvas.quickReject(rect);
    if (visible) request.visible = true;
    const hits = this.cache.stats.drawHits;
    draw.call(this, id, canvas, box, color);
    if (visible && this.cache.stats.drawHits > hits) {
      if (request.draws.length < 240) request.draws.push(performance.now() - start);
      else observations.overflow = true;
    }
  };
  const debug = globalThis as typeof globalThis & {
    yoreSkiaIconCache?: { dump: () => unknown; reset: () => void };
  };
  debug.yoreSkiaIconCache?.reset();
  skiaFrameProfiler.reset();
  skiaFrameProfiler.enabled = true;
  performance.clearMarks("yore-skia-capture-start");
  performance.clearMarks("yore-skia-capture-end");
  performance.mark("yore-skia-capture-start");
  const timer = setInterval(() => {
    if (cache && samples.length < 1000)
      samples.push({
        at: performance.now() - start,
        ready: cache.ready.size,
        pending: cache.entries.size - cache.ready.size,
        atlasJobs: cache.atlasJobs.size,
        stats: { ...cache.stats },
      });
  }, 50);
  try {
    await open();
    const openedAt = performance.now() - start;
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    const ended = performance.now() - start;
    performance.mark("yore-skia-capture-end");
    if (observations.overflow) throw new Error("Mask population observations exceeded their bound");
    const rendererFrames = skiaFrameProfiler.frames();
    if (rendererFrames.length === skiaFrameProfiler.capacity)
      throw new Error("Renderer ring may have wrapped during population");
    const visible = requests.filter((r) => r.visible);
    // Completion is a CPU draw observation, not display feedback. Map to the
    // enclosing presented frame; never treat readiness or a skipped draw as visible.
    const presented = (at: number) =>
      rendererFrames.find(
        (f) =>
          f.outcome === "presented" && f.start <= start + at && f.start + f.duration >= start + at,
      );
    const painted = visible.filter((r) => r.draws.some((at) => presented(at)));
    const frameEnd = (r: (typeof requests)[number]) => {
      const f = requirePresent(
        presented(
          requirePresent(
            r.draws.find((at) => presented(at)),
            "r.draws.find((at) => presented(at))",
          ),
        ),
        "presented(r.draws.find((at) => presented(at))!)",
      );
      return f.start + f.duration - start;
    };
    return {
      schema: "skia-mask-population-v1",
      start,
      openedAt,
      duration: ended,
      environment: {
        userAgent: navigator.userAgent,
        devicePixelRatio,
        viewport: { width: innerWidth, height: innerHeight },
        focused: document.hasFocus(),
        presentations,
      },
      metrics: {
        requested: requests.length,
        visible: visible.length,
        painted: painted.length,
        firstPainted: painted.length ? Math.min(...painted.map(frameEnd)) : null,
        viewportPainted:
          visible.length && painted.length === visible.length
            ? Math.max(...painted.map(frameEnd))
            : null,
        firstRequest: requests.length ? Math.min(...requests.map((r) => r.start)) : null,
        lastReady:
          requests.length && requests.every((r) => r.state === "ready")
            ? Math.max(...requests.map((r) => requirePresent(r.ready, "r.ready")))
            : null,
      },
      requests,
      samples,
      longTasks: tasks,
      rendererFrames,
      iconCache: debug.yoreSkiaIconCache?.dump() ?? null,
    };
  } finally {
    clearInterval(timer);
    observer.disconnect();
    SkiaMasks.prototype.set = set;
    SkiaMasks.prototype.draw = draw;
    skiaFrameProfiler.enabled = wasEnabled;
    capturing = false;
  }
}
