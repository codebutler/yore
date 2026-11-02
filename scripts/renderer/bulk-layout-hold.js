// Controlled regression reproduction, not a startup benchmark. Release the
// Glyphs manifest only after its empty window has a cached raster, delay one
// valid worker request by 300 ms, and keep presenting while it is pending.
// Realize all tiles explicitly: normal Glyphs is now below the worker threshold.
// Run in a fresh session via capture-glyphs-startup.py --bulk-hold.
export async function captureBulkLayoutHold() {
  const { SkiaTree } = await import("../../sdk/platform/renderer/skia-renderer.ts");
  const { ThreadedSceneLayout, ESCALATE_NODES, layoutThreadMode } =
    await import("../../sdk/platform/renderer/threaded-scene-layout.ts");
  const { TileGrid } = await import("../../sdk/gui/lists.ts");
  if (layoutThreadMode() !== "auto")
    throw new Error("Bulk hold reproduction requires automatic layout threads");
  const { agentOpen } = await import("../e2e/agent-open.ts");
  const { canvasPresentationInfo } =
    await import("../../sdk/platform/renderer/dom/canvas-presentation.ts");
  // Read driver metadata before the capture; these queries can drain GPU work.
  const presentations = [...document.querySelectorAll("canvas")]
    .map(canvasPresentationInfo)
    .filter(Boolean);
  const paint = SkiaTree.prototype.paintCached,
    fetchOriginal = globalThis.fetch,
    post = Worker.prototype.postMessage,
    keys = TileGrid.prototype.keys;
  const start = performance.now(),
    samples = [],
    tasks = [],
    posts = [];
  let tree = null,
    frame = 0,
    disposed = false,
    delayed = false,
    manifestReleased = null,
    seed = null,
    overflow = false;
  const timers = new Set();
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (e.startTime >= start) {
        if (tasks.length < 1000) tasks.push({ at: e.startTime - start, ms: e.duration });
        else overflow = true;
      }
  });
  observer.observe({ type: "longtask" });
  TileGrid.prototype.keys = function (ids) {
    this.overscan(1e9);
    return keys.call(this, ids);
  };
  SkiaTree.prototype.paintCached = function (...args) {
    if (this.scene.get(this.scene.rootId).kind !== "application-window")
      return paint.apply(this, args);
    tree = this;
    const at = performance.now(),
      settles = this.layout instanceof ThreadedSceneLayout ? this.layout.stats.settles : 0;
    try {
      return paint.apply(this, args);
    } finally {
      if (samples.length < 1000)
        samples.push({
          at: at - start,
          ms: performance.now() - at,
          nodes: this.scene.size,
          cached: !!this.cachedPicture,
          threaded: this.layout instanceof ThreadedSceneLayout,
          current: this.layout instanceof ThreadedSceneLayout ? this.layout.current : true,
          settles: this.layout instanceof ThreadedSceneLayout ? this.layout.stats.settles : 0,
          settledNow:
            this.layout instanceof ThreadedSceneLayout ? this.layout.stats.settles - settles : 0,
        });
      else overflow = true;
    }
  };
  globalThis.fetch = async function (input, ...args) {
    const url = String(input instanceof Request ? input.url : input);
    const response = await fetchOriginal.call(this, input, ...args);
    if (url.endsWith("/img/icons/manifest.json")) {
      for (let i = 0; i < 200 && !tree?.cachedPicture; i++)
        await new Promise((r) => setTimeout(r, 10));
      if (!tree?.cachedPicture) throw new Error("No cached seed picture before manifest");
      seed = { at: performance.now() - start, nodes: tree.scene.size };
      await new Promise((r) => setTimeout(r, 100));
      manifestReleased = performance.now() - start;
    }
    return response;
  };
  Worker.prototype.postMessage = function (...args) {
    const message = args[0];
    if (
      message?.type === "layout" &&
      message.window === tree?.scene.rootId &&
      tree.scene.size >= ESCALATE_NODES &&
      !delayed
    ) {
      delayed = true;
      posts.push({
        at: performance.now() - start,
        window: message.window,
        nodes: tree.scene.size,
        delay: 300,
      });
      const worker = this;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!disposed) post.apply(worker, args);
      }, 300);
      timers.add(timer);
      return;
    }
    return post.apply(this, args);
  };
  const tick = () => {
    if (disposed) return;
    if (tree && !tree.stopped) tree.invalidate();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  try {
    await agentOpen({ app: "glyphs" });
    await new Promise((r) => setTimeout(r, 2000));
    if (!seed || !delayed) throw new Error("Repro did not exercise seed and delayed worker");
    if (!(tree.layout instanceof ThreadedSceneLayout) || tree.scene.size < ESCALATE_NODES)
      throw new Error("Bulk hold reproduction did not establish a large threaded scene");
    if (overflow) throw new Error("Bulk hold capture exceeded its sample cap");
    if (!tree.layout.current) throw new Error("Bulk hold did not converge within the capture");
    const s = tree.layout.stats;
    return {
      workload: {
        realization: "all tiles",
        layoutThreadMode: "auto",
        escalationNodes: ESCALATE_NODES,
        finalNodes: tree.scene.size,
      },
      seed,
      manifestReleased,
      posts,
      samples,
      tasks,
      environment: { presentations, dpr: devicePixelRatio, width: innerWidth, height: innerHeight },
      stats: { ...s, settleReasons: Object.fromEntries(s.settleReasons) },
      current: tree.layout.current,
    };
  } finally {
    disposed = true;
    cancelAnimationFrame(frame);
    for (const t of timers) clearTimeout(t);
    observer.disconnect();
    SkiaTree.prototype.paintCached = paint;
    globalThis.fetch = fetchOriginal;
    Worker.prototype.postMessage = post;
    TileGrid.prototype.keys = keys;
  }
}
