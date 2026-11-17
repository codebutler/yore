/** @import * as SkiaTypes from "../../sdk/platform/renderer/skia-renderer.ts" */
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
  // Each wrapper forwards its original receiver and finally restores identity.
  // oxlint-disable-next-line typescript/unbound-method
  const paint = SkiaTree.prototype.prepare;
  const fetchOriginal = globalThis.fetch;
  // oxlint-disable-next-line typescript/unbound-method
  const post = Worker.prototype.postMessage;
  // oxlint-disable-next-line typescript/unbound-method
  const keys = TileGrid.prototype.keys;
  const start = performance.now();
  /** @type {{at:number,ms:number,nodes:number,cached:boolean,threaded:boolean,current:boolean,settles:number,settledNow:number}[]} */
  const samples = [];
  /** @type {{at:number,ms:number}[]} */
  const tasks = [];
  /** @type {{at:number,window:number,nodes:number,delay:number}[]} */
  const posts = [];
  /** @type {{tree:SkiaTypes.SkiaTree|null,seed:{at:number,nodes:number}|null,delayed:boolean,overflow:boolean}} */
  const observed = { tree: null, seed: null, delayed: false, overflow: false };
  let frame = 0,
    disposed = false;
  /** @type {number|null} */
  let manifestReleased = null;
  /** @type {Set<ReturnType<typeof setTimeout>>} */
  const timers = new Set();
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (e.startTime >= start) {
        if (tasks.length < 1000) tasks.push({ at: e.startTime - start, ms: e.duration });
        else observed.overflow = true;
      }
  });
  observer.observe({ type: "longtask" });
  TileGrid.prototype.keys = function (ids) {
    this.overscan(1e9);
    return keys.call(this, ids);
  };
  SkiaTree.prototype.prepare = function (...args) {
    if (this.scene.get(this.scene.rootId).kind !== "application-window")
      return paint.apply(this, args);
    observed.tree = this;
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
      else observed.overflow = true;
    }
  };
  globalThis.fetch = async function (input, ...args) {
    const url = String(input instanceof Request ? input.url : input);
    const response = await fetchOriginal.call(this, input, ...args);
    if (url.endsWith("/img/icons/manifest.json")) {
      for (let i = 0; i < 200 && !observed.tree?.cachedPicture; i++)
        await new Promise((r) => setTimeout(r, 10));
      if (!observed.tree?.cachedPicture) throw new Error("No cached seed picture before manifest");
      observed.seed = { at: performance.now() - start, nodes: observed.tree.scene.size };
      await new Promise((r) => setTimeout(r, 100));
      manifestReleased = performance.now() - start;
    }
    return response;
  };
  Worker.prototype.postMessage = function (...args) {
    const message = /** @type {unknown} */ (args[0]);
    if (
      message !== null &&
      typeof message === "object" &&
      "type" in message &&
      message.type === "layout" &&
      "window" in message &&
      typeof message.window === "number" &&
      observed.tree !== null &&
      message.window === observed.tree.scene.rootId &&
      observed.tree.scene.size >= ESCALATE_NODES &&
      !observed.delayed
    ) {
      observed.delayed = true;
      posts.push({
        at: performance.now() - start,
        window: message.window,
        nodes: observed.tree.scene.size,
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
    post.apply(this, args);
  };
  const tick = () => {
    if (disposed) return;
    if (observed.tree && !observed.tree.stopped) observed.tree.invalidate();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  try {
    await agentOpen({ app: "glyphs" });
    await new Promise((r) => setTimeout(r, 2000));
    if (!observed.seed || !observed.delayed)
      throw new Error("Repro did not exercise seed and delayed worker");
    if (
      !(observed.tree.layout instanceof ThreadedSceneLayout) ||
      observed.tree.scene.size < ESCALATE_NODES
    )
      throw new Error("Bulk hold reproduction did not establish a large threaded scene");
    if (observed.overflow) throw new Error("Bulk hold capture exceeded its sample cap");
    if (!observed.tree.layout.current)
      throw new Error("Bulk hold did not converge within the capture");
    const s = observed.tree.layout.stats;
    return {
      workload: {
        realization: "all tiles",
        layoutThreadMode: "auto",
        escalationNodes: ESCALATE_NODES,
        finalNodes: observed.tree.scene.size,
      },
      seed: observed.seed,
      manifestReleased,
      posts,
      samples,
      tasks,
      environment: { presentations, dpr: devicePixelRatio, width: innerWidth, height: innerHeight },
      stats: { ...s, settleReasons: Object.fromEntries(s.settleReasons) },
      current: observed.tree.layout.current,
    };
  } finally {
    disposed = true;
    cancelAnimationFrame(frame);
    for (const t of timers) clearTimeout(t);
    observer.disconnect();
    SkiaTree.prototype.prepare = paint;
    globalThis.fetch = fetchOriginal;
    Worker.prototype.postMessage = post;
    TileGrid.prototype.keys = keys;
  }
}
